"""Modelo 2 · MRP Multinivel en espacio Log-Odds (CIS individual o postestratificación censal INE).

Combina el desplazamiento log-odds censal con la señal sociodemográfica postestratificada
sobre las celdas del INE (edad × renta × estudios × hábitat × vivienda + interacciones urbanas/rurales)
y efectos aleatorios provinciales. Genera los perfiles de votante por partido.
"""

from __future__ import annotations

from typing import Dict, List, Optional

import numpy as np
import pandas as pd
from sklearn.linear_model import RidgeCV

from ..connectors.cis_mrp import build_census_poststrat_cells
from ..lineage import PartyLineage
from .baseline import _renormalize_party_shares
from .features import compute_logit_baseline_matrix
from .structural import _logit_residual_target

MRP_CELL_COLS = [
    "w_age_young",
    "w_age_mid",
    "w_age_senior",
    "w_edu_high",
    "inc_z",
    "w_rural",
    "w_urban",
    "w_rented",
    "w_foreign",
    "w_unemp",
]


def _mrp_design_matrix(df: pd.DataFrame) -> np.ndarray:
    cells = build_census_poststrat_cells(df)
    base = cells[MRP_CELL_COLS].to_numpy(dtype=np.float64)
    # Interacciones sociológicas clave en España: renta×ciudad, edad×rural, estudios×ciudad, alquiler×jóvenes
    inc_urban = (cells["inc_z"] * cells["w_urban"]).to_numpy(dtype=np.float64)[:, None]
    sen_rural = (cells["w_age_senior"] * cells["w_rural"]).to_numpy(dtype=np.float64)[:, None]
    edu_urban = (cells["w_edu_high"] * cells["w_urban"]).to_numpy(dtype=np.float64)[:, None]
    rent_yng = (cells["w_rented"] * cells["w_age_young"]).to_numpy(dtype=np.float64)[:, None]
    return np.hstack([base, inc_urban, sen_rural, edu_urban, rent_yng])


class MRPPoststratModel:
    """Modelo MRP multinivel sobre residuo log-odds con soporte nativo para microdatos del CIS."""

    def __init__(self, lineage: PartyLineage, cis_microdata: Optional[pd.DataFrame] = None):
        self.lineage = lineage
        self.cis_microdata = cis_microdata
        self.mode = "cis_individual_mrp" if (cis_microdata is not None and len(cis_microdata) >= 200) else "ecological_poststratification"
        self.cell_models: Dict[str, RidgeCV] = {}
        self.prov_effects: Dict[str, Dict[str, float]] = {}
        self.space_cell_models: Dict[str, RidgeCV] = {}

    def fit(self, train_df: pd.DataFrame, parties: List[str]) -> "MRPPoststratModel":
        X_cells = _mrp_design_matrix(train_df)
        w = np.sqrt(np.maximum(train_df["censo"].to_numpy(dtype=np.float64), 10.0))
        alphas = (30.0, 120.0, 500.0, 1500.0)
        all_mask = np.ones(len(train_df), dtype=bool)

        for sp_id in self.lineage.spaces.keys():
            cur_col = f"space_{sp_id}"
            prev_col = f"prev_space_{sp_id}"
            if cur_col in train_df.columns and prev_col in train_df.columns:
                y_res = _logit_residual_target(train_df, cur_col, prev_col, all_mask)
                mdl = RidgeCV(alphas=alphas)
                mdl.fit(X_cells, y_res, sample_weight=w)
                self.space_cell_models[sp_id] = mdl

        for p in parties:
            sh_col = f"sh_{p}"
            pr_col = f"prior_{p}"
            if sh_col not in train_df.columns or pr_col not in train_df.columns:
                continue
            allowed = self.lineage.allowed_provinces(p)
            mask = train_df["prov_code"].isin(set(allowed)).to_numpy() if allowed else np.ones(len(train_df), dtype=bool)
            mask = mask & ((train_df[sh_col].fillna(0.0).to_numpy() > 0) | (train_df[pr_col].fillna(0.0).to_numpy() > 0))
            if mask.sum() < 120:
                continue

            y_res = _logit_residual_target(train_df, sh_col, pr_col, mask)
            mdl = RidgeCV(alphas=alphas)
            mdl.fit(X_cells[mask], y_res[mask], sample_weight=w[mask])
            self.cell_models[p] = mdl

            resid2 = y_res[mask] - mdl.predict(X_cells[mask])
            tmp = pd.DataFrame({"prov_code": train_df.loc[mask, "prov_code"].values, "resid": resid2})
            pmap: Dict[str, float] = {}
            for prov, grp in tmp.groupby("prov_code"):
                k = len(grp)
                pmap[str(prov)] = float(np.clip(grp["resid"].mean() * (k / (k + 100.0)), -3.0, 3.0))
            self.prov_effects[p] = pmap

        if self.mode == "cis_individual_mrp" and self.cis_microdata is not None:
            self._blend_cis_individual_priors(parties)

        return self

    def _blend_cis_individual_priors(self, parties: List[str]) -> None:
        df = self.cis_microdata
        if df is None or df.empty:
            return
        for p in parties:
            if p not in self.cell_models:
                continue
            sub_y = (df["party"] == p).astype(float)
            if sub_y.sum() < 15:
                continue
            by_age = df.assign(_y=sub_y).groupby("age_band")["_y"].mean() * 100.0
            overall = float(sub_y.mean() * 100.0)
            if "18_29" in by_age.index and "65_plus" in by_age.index:
                grad_young = float(by_age["18_29"] - overall) * 0.25
                grad_senior = float(by_age["65_plus"] - overall) * 0.25
                self.cell_models[p].coef_[0] = 0.75 * self.cell_models[p].coef_[0] + 0.25 * grad_young
                self.cell_models[p].coef_[2] = 0.75 * self.cell_models[p].coef_[2] + 0.25 * grad_senior

    def predict(
        self,
        df: pd.DataFrame,
        parties: List[str],
        poll_means: Dict[str, float],
        turnout_pred: np.ndarray,
    ) -> pd.DataFrame:
        logit_df = compute_logit_baseline_matrix(df, poll_means, parties, self.lineage)
        X_cells = _mrp_design_matrix(df)
        provs = df["prov_code"].astype(str).str.zfill(2)
        voters_w = np.maximum(df["censo"].to_numpy(dtype=np.float64) * (np.clip(turnout_pred, 20.0, 96.0) / 100.0), 1.0)
        tot_w = float(voters_w.sum())

        out = pd.DataFrame(index=df.index)
        for p in parties:
            allowed = self.lineage.allowed_provinces(p)
            mask = provs.isin(set(allowed)).to_numpy() if allowed else np.ones(len(df), dtype=bool)
            base_p = logit_df[p].to_numpy(dtype=np.float64)

            if p in self.cell_models:
                d_mrp = self.cell_models[p].predict(X_cells) + 0.4 * provs.map(self.prov_effects.get(p, {})).fillna(0.0).to_numpy()
                d_mrp = np.clip(d_mrp, -7.0, 7.0)
                d_mrp = d_mrp - float(np.average(d_mrp[mask], weights=voters_w[mask]))
                pred = np.clip(base_p + 0.72 * d_mrp, 0.0, 92.0)
            else:
                sp_id = self.lineage.party_space(p)
                if sp_id in self.space_cell_models:
                    sp_d = np.clip(self.space_cell_models[sp_id].predict(X_cells), -5.0, 5.0)
                    sp_d = sp_d - float(np.average(sp_d[mask], weights=voters_w[mask]))
                    pred = np.clip(base_p + 0.40 * sp_d, 0.0, 92.0)
                else:
                    pred = base_p

            pred = np.where(mask, pred, 0.0)
            target_nat = float(poll_means.get(p, 0.0))
            nat_cur = float(np.dot(pred, voters_w) / tot_w)
            if target_nat > 0.05 and nat_cur > 0.05:
                pred = np.clip(pred * (target_nat / nat_cur), 0.0, 92.0)
            out[p] = pred

        return _renormalize_party_shares(out, max_total=97.5)

    def compute_voter_profiles(
        self,
        df: pd.DataFrame,
        pred_shares: pd.DataFrame,
        turnout_pred: np.ndarray,
        parties: List[str],
    ) -> Dict[str, dict]:
        cells = build_census_poststrat_cells(df)
        voters = np.maximum(df["censo"].to_numpy(dtype=np.float64) * (np.clip(turnout_pred, 20.0, 96.0) / 100.0), 1.0)

        inc = df["log_income_hh"].to_numpy(dtype=np.float64)
        q33, q66 = np.nanpercentile(inc, [33.3, 66.7])
        inc_low = (inc <= q33).astype(np.float64)
        inc_mid = ((inc > q33) & (inc <= q66)).astype(np.float64)
        inc_high = (inc > q66).astype(np.float64)

        def summarize(w: np.ndarray) -> dict:
            sw = max(1.0, float(w.sum()))
            return {
                "edad": {
                    "jovenes_18_34": round(float(np.dot(w, cells["w_age_young"]) / sw * 100.0), 1),
                    "adultos_35_64": round(float(np.dot(w, cells["w_age_mid"]) / sw * 100.0), 1),
                    "mayores_65": round(float(np.dot(w, cells["w_age_senior"]) / sw * 100.0), 1),
                },
                "renta": {
                    "baja": round(float(np.dot(w, inc_low) / sw * 100.0), 1),
                    "media": round(float(np.dot(w, inc_mid) / sw * 100.0), 1),
                    "alta": round(float(np.dot(w, inc_high) / sw * 100.0), 1),
                },
                "estudios": {
                    "superiores": round(float(np.dot(w, cells["w_edu_high"]) / sw * 100.0), 1),
                    "sin_superiores": round(float(np.dot(w, cells["w_edu_base"]) / sw * 100.0), 1),
                },
                "habitat": {
                    "rural": round(float(np.dot(w, cells["w_rural"]) / sw * 100.0), 1),
                    "intermedio": round(float(np.dot(w, cells["w_midtown"]) / sw * 100.0), 1),
                    "gran_ciudad": round(float(np.dot(w, cells["w_urban"]) / sw * 100.0), 1),
                },
                "renta_media_hogar": round(float(np.dot(w, df["net_income_hh"].fillna(35000)) / sw), 0),
                "edad_media": round(float(np.dot(w, df["mean_age"]) / sw), 1),
            }

        profiles: Dict[str, dict] = {"_ELECTORADO": summarize(voters)}
        for p in parties:
            if p not in pred_shares.columns:
                continue
            pv = voters * (pred_shares[p].to_numpy(dtype=np.float64) / 100.0)
            if pv.sum() < 5000:
                continue
            profiles[p] = summarize(pv)
        return profiles
