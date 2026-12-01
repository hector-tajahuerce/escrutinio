"""Modelo 2 · Multilevel Regression & Poststratification (MRP) con microdatos del CIS o postestratificación censal INE.

Aprende propensiones de voto por estrato social (edad, renta, estudios, hábitat, vivienda, origen)
+ efectos aleatorios provinciales, y postestratifica sobre la estructura demográfica real de las
~36.000 secciones censales del INE. Genera además los perfiles sociodemográficos de votante por partido.
"""

from __future__ import annotations

from typing import Dict, List, Optional

import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge

from ..connectors.cis_mrp import build_census_poststrat_cells
from ..lineage import PartyLineage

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


class MRPPoststratModel:
    """Modelo MRP multinivel con actualización automática cuando existen microdatos del CIS."""

    def __init__(self, lineage: PartyLineage, cis_microdata: Optional[pd.DataFrame] = None):
        self.lineage = lineage
        self.cis_microdata = cis_microdata
        self.mode = "cis_individual_mrp" if (cis_microdata is not None and len(cis_microdata) >= 200) else "ecological_poststratification"
        self.cell_models: Dict[str, Ridge] = {}
        self.prov_effects: Dict[str, Dict[str, float]] = {}
        self.space_cell_models: Dict[str, Ridge] = {}

    def fit(self, train_df: pd.DataFrame, parties: List[str]) -> "MRPPoststratModel":
        cells = build_census_poststrat_cells(train_df)
        X_cells = cells[MRP_CELL_COLS].to_numpy(dtype=np.float64)
        w = np.sqrt(np.maximum(train_df["censo"].to_numpy(dtype=np.float64), 10.0))

        # 1. Modelos MRP por espacio político estable (respaldo para siglas nuevas como Podemos/SALF)
        for sp_id in self.lineage.spaces.keys():
            col = f"space_{sp_id}"
            if col in train_df.columns:
                mdl = Ridge(alpha=45.0)
                mdl.fit(X_cells, train_df[col].to_numpy(dtype=np.float64), sample_weight=w)
                self.space_cell_models[sp_id] = mdl

        # 2. Modelos multinivel por partido (efectos fijos de estrato + efectos aleatorios provinciales)
        for p in parties:
            sh_col = f"sh_{p}"
            if sh_col not in train_df.columns:
                continue
            allowed = self.lineage.allowed_provinces(p)
            mask = train_df["prov_code"].isin(set(allowed)).to_numpy() if allowed else np.ones(len(train_df), dtype=bool)
            y = train_df.loc[mask, sh_col].to_numpy(dtype=np.float64)
            if (y > 0.1).sum() < 80:
                continue

            mdl = Ridge(alpha=40.0)
            mdl.fit(X_cells[mask], y, sample_weight=w[mask])
            self.cell_models[p] = mdl

            # Efectos aleatorios provinciales (intercepto multinivel con shrinkage empírico)
            resid = y - mdl.predict(X_cells[mask])
            tmp = pd.DataFrame({"prov_code": train_df.loc[mask, "prov_code"].values, "resid": resid})
            pmap: Dict[str, float] = {}
            for prov, grp in tmp.groupby("prov_code"):
                k = len(grp)
                pmap[str(prov)] = float(grp["resid"].mean() * (k / (k + 18.0)))
            self.prov_effects[p] = pmap

        # Si hay microdatos individuales del CIS, incorporar la señal individual de edad/estudios/hábitat
        if self.mode == "cis_individual_mrp" and self.cis_microdata is not None:
            self._blend_cis_individual_priors(parties)

        return self

    def _blend_cis_individual_priors(self, parties: List[str]) -> None:
        """Ajusta los coeficientes de edad/hábitat con el gradiente empírico de entrevistas CIS reales."""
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
            # Desplazamiento suave de los coeficientes de edad (índices 0, 1, 2 en MRP_CELL_COLS)
            if "18_29" in by_age.index and "65_plus" in by_age.index:
                grad_young = float(by_age["18_29"] - overall)
                grad_senior = float(by_age["65_plus"] - overall)
                self.cell_models[p].coef_[0] = 0.7 * self.cell_models[p].coef_[0] + 0.3 * grad_young
                self.cell_models[p].coef_[2] = 0.7 * self.cell_models[p].coef_[2] + 0.3 * grad_senior

    def predict(
        self,
        df: pd.DataFrame,
        parties: List[str],
        poll_means: Dict[str, float],
        turnout_pred: np.ndarray,
    ) -> pd.DataFrame:
        cells = build_census_poststrat_cells(df)
        X_cells = cells[MRP_CELL_COLS].to_numpy(dtype=np.float64)
        provs = df["prov_code"].astype(str).str.zfill(2)
        voters_w = np.maximum(
            df["censo"].to_numpy(dtype=np.float64) * (np.clip(turnout_pred, 20.0, 96.0) / 100.0),
            1.0,
        )
        tot_w = float(voters_w.sum())

        out = pd.DataFrame(index=df.index)
        for p in parties:
            allowed = self.lineage.allowed_provinces(p)
            mask = provs.isin(set(allowed)).to_numpy() if allowed else np.ones(len(df), dtype=bool)
            pr_col = f"prior_{p}"
            prior = df[pr_col].to_numpy(dtype=np.float64) if pr_col in df.columns else np.zeros(len(df))

            if p in self.cell_models:
                raw_mrp = self.cell_models[p].predict(X_cells) + provs.map(self.prov_effects.get(p, {})).fillna(0.0).to_numpy()
                raw_mrp = np.clip(raw_mrp, 0.2, 92.0)
                # Mezcla equilibrada: señal sociodemográfica postestratificada (22%) + ancla censal local (78%)
                # Preserva la memoria territorial de cada barrio/municipio incorporando el cambio demográfico INE
                pred = 0.22 * raw_mrp + 0.78 * prior
            else:
                sp_id = self.lineage.party_space(p)
                if sp_id in self.space_cell_models:
                    sp_raw = np.clip(self.space_cell_models[sp_id].predict(X_cells), 0.2, 92.0)
                    pred = 0.22 * sp_raw + 0.78 * prior
                else:
                    pred = prior.copy()

            pred = np.where(mask, np.clip(pred, 0.0, 92.0), 0.0)

            # Post-calibración a la media nacional de encuestas (raking de primer orden)
            target_nat = float(poll_means.get(p, 0.0))
            nat_cur = float(np.dot(pred, voters_w) / tot_w)
            if target_nat <= 0.01:
                pred = np.zeros(len(df), dtype=np.float64)
            elif nat_cur > 0.05:
                ratio = np.clip(target_nat / nat_cur, 0.15, 4.5)
                pred = np.clip(pred * ratio, 0.0, 92.0)
            else:
                w_m = float(voters_w[mask].sum())
                val = target_nat * (tot_w / max(1.0, w_m))
                pred = np.where(mask, val, 0.0)

            out[p] = pred

        arr = np.clip(out.to_numpy(dtype=np.float64), 0.0, 95.0)
        s = arr.sum(axis=1, keepdims=True)
        arr = arr * np.where(s > 97.5, 97.5 / np.maximum(s, 1e-9), 1.0)
        return pd.DataFrame(arr, index=out.index, columns=out.columns)

    def compute_voter_profiles(
        self,
        df: pd.DataFrame,
        pred_shares: pd.DataFrame,
        turnout_pred: np.ndarray,
        parties: List[str],
    ) -> Dict[str, dict]:
        """Calcula el perfil sociodemográfico estimado del votante de cada partido (edad, renta, estudios, hábitat)
        ponderando las ~36.000 secciones censales por los votos previstos de cada candidatura.
        """
        cells = build_census_poststrat_cells(df)
        voters = np.maximum(df["censo"].to_numpy(dtype=np.float64) * (np.clip(turnout_pred, 20.0, 96.0) / 100.0), 1.0)

        inc = df["log_income_hh"].to_numpy(dtype=np.float64)
        q33, q66 = np.nanpercentile(inc, [33.3, 66.7])
        inc_low = (inc <= q33).astype(np.float64)
        inc_mid = ((inc > q33) & (inc <= q66)).astype(np.float64)
        inc_high = (inc > q66).astype(np.float64)

        profiles: Dict[str, dict] = {}
        # Referencia del electorado total para calcular índices de sobrerrepresentación
        tot_v = float(voters.sum())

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

        profiles["_ELECTORADO"] = summarize(voters)
        for p in parties:
            if p not in pred_shares.columns:
                continue
            pv = voters * (pred_shares[p].to_numpy(dtype=np.float64) / 100.0)
            if pv.sum() < 5000:
                continue
            profiles[p] = summarize(pv)

        return profiles
