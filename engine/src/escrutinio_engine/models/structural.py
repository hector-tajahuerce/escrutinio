"""Modelo 1 · Modelo Estructural Log-Odds + Flujos de Voto Huérfano (RidgeCV jerárquico).

Predice el residuo espacial neto respecto al desplazamiento uniforme en espacio log-odds (logit):
    r_{s,p}^{(t)} = y_{s,p}^{(t)} - y_hat_logit_{s,p}^{(t)}
usando:
  - 21 variables socioeconómicas del INE + posición relativa dentro de la provincia
  - Polarización intramunicipal (sección vs. media de su municipio)
  - Interacciones de voto huérfano (p. ej. votantes de Cs disponibles en cada sección)
  - Momentum longitudinal de dos elecciones (t-1 menos t-2)
  - Efectos aleatorios provinciales con shrinkage empírico de Bayes
"""

from __future__ import annotations

from typing import Dict, List

import numpy as np
import pandas as pd
from sklearn.linear_model import RidgeCV
from sklearn.preprocessing import StandardScaler

from ..lineage import PartyLineage
from .baseline import _renormalize_party_shares
from .features import build_engineered_features, compute_logit_baseline_matrix, solve_logit_shift


def _logit_residual_target(
    df: pd.DataFrame,
    sh_col: str,
    pr_col: str,
    mask: np.ndarray,
) -> np.ndarray:
    """Calcula el residuo exacto sobre el desplazamiento log-odds dentro de cada elección de entrenamiento."""
    y = df[sh_col].fillna(0.0).to_numpy(dtype=np.float64)
    pr = df[pr_col].fillna(0.0).to_numpy(dtype=np.float64)
    w = np.maximum(df["censo"].to_numpy(dtype=np.float64), 1.0)
    resid = np.zeros(len(df), dtype=np.float64)

    elec_col = df["election_id"].astype(str).to_numpy() if "election_id" in df.columns else np.full(len(df), "E0")
    for eid in np.unique(elec_col):
        em = mask & (elec_col == eid)
        if em.sum() < 20:
            continue
        we = w[em]
        nat_y = float(np.dot(y[em], we) / we.sum())
        logit_hat = solve_logit_shift(pr[em], we, nat_y, np.ones(em.sum(), dtype=bool))
        resid[em] = y[em] - logit_hat
    return resid


class StructuralBayesianModel:
    """Modelo estructural territorial en espacio log-odds con RidgeCV y efectos provinciales."""

    def __init__(self, lineage: PartyLineage):
        self.lineage = lineage
        self.scaler = StandardScaler()
        self.feature_cols: List[str] = []
        self.party_models: Dict[str, RidgeCV] = {}
        self.prov_random_effects: Dict[str, Dict[str, float]] = {}
        self.space_models: Dict[str, RidgeCV] = {}

    def _select_bounded_cols(self, X_df: pd.DataFrame) -> pd.DataFrame:
        # Excluir productos no acotados (swing_pot_*, orphan_pool_*) del regresor lineal Ridge
        # para evitar extrapolación lineal en ciclos de colapso partidista (estos quedan en ML GBDT).
        keep = [c for c in X_df.columns if not c.startswith(("swing_pot_", "orphan_pool_"))]
        return X_df[keep]

    def fit(
        self,
        train_df: pd.DataFrame,
        parties: List[str],
        train_expected_by_elec: Dict[str, Dict[str, float]],
    ) -> "StructuralBayesianModel":
        feat_frames = []
        for eid, grp in train_df.groupby("election_id", sort=False):
            exp_nat = train_expected_by_elec.get(str(eid), {})
            feat_frames.append(self._select_bounded_cols(build_engineered_features(grp, exp_nat, self.lineage)))
        X_df = pd.concat(feat_frames).loc[train_df.index]
        self.feature_cols = list(X_df.columns)
        X = np.clip(self.scaler.fit_transform(X_df.fillna(0.0).to_numpy(dtype=np.float64)), -3.5, 3.5)
        w = np.sqrt(np.maximum(train_df["censo"].to_numpy(dtype=np.float64), 10.0))

        alphas = (600.0, 2500.0, 10000.0, 35000.0)
        all_mask = np.ones(len(train_df), dtype=bool)

        for sp_id in self.lineage.spaces.keys():
            cur_col = f"space_{sp_id}"
            prev_col = f"prev_space_{sp_id}"
            if cur_col in train_df.columns and prev_col in train_df.columns:
                y_res = _logit_residual_target(train_df, cur_col, prev_col, all_mask)
                mdl = RidgeCV(alphas=alphas)
                mdl.fit(X, y_res, sample_weight=w)
                self.space_models[sp_id] = mdl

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
            mdl.fit(X[mask], y_res[mask], sample_weight=w[mask])
            self.party_models[p] = mdl

            resid2 = y_res[mask] - mdl.predict(X[mask])
            tmp = pd.DataFrame({"prov_code": train_df.loc[mask, "prov_code"].values, "resid": resid2})
            re_map: Dict[str, float] = {}
            for prov, grp in tmp.groupby("prov_code"):
                k = len(grp)
                re_map[str(prov)] = float(np.clip(grp["resid"].mean() * (k / (k + 150.0)), -3.5, 3.5))
            self.prov_random_effects[p] = re_map

        return self

    def predict(
        self,
        df: pd.DataFrame,
        parties: List[str],
        poll_means: Dict[str, float],
        poll_stds: Dict[str, float],
        turnout_pred: np.ndarray,
        digital_signals: Dict[str, float] | None = None,
    ) -> pd.DataFrame:
        adj_polls = dict(poll_means)
        if digital_signals:
            for p, z in digital_signals.items():
                if p in adj_polls and adj_polls[p] > 0.5:
                    adj_polls[p] = max(0.1, adj_polls[p] + float(np.clip(z * 0.18, -0.35, 0.35)))

        # Proyección base en espacio Log-Odds (logit)
        logit_df = compute_logit_baseline_matrix(df, adj_polls, parties, self.lineage)

        X_df = self._select_bounded_cols(build_engineered_features(df, adj_polls, self.lineage))
        X = np.clip(
            self.scaler.transform(X_df.reindex(columns=self.feature_cols, fill_value=0.0).to_numpy(dtype=np.float64)),
            -3.5,
            3.5,
        )

        provs = df["prov_code"].astype(str).str.zfill(2)
        voters_w = np.maximum(df["censo"].to_numpy(dtype=np.float64) * (np.clip(turnout_pred, 20.0, 96.0) / 100.0), 1.0)
        tot_w = float(voters_w.sum())

        out = pd.DataFrame(index=df.index)
        for p in parties:
            allowed = self.lineage.allowed_provinces(p)
            mask = provs.isin(set(allowed)).to_numpy() if allowed else np.ones(len(df), dtype=bool)
            base_p = logit_df[p].to_numpy(dtype=np.float64)

            if p in self.party_models:
                delta = self.party_models[p].predict(X)
                re = provs.map(self.prov_random_effects.get(p, {})).fillna(0.0).to_numpy(dtype=np.float64)
                adj = np.clip(delta + 0.30 * re, -6.5, 6.5)
                adj = adj - float(np.average(adj[mask], weights=voters_w[mask]))
                pred = np.clip(base_p + 0.62 * adj, 0.0, 92.0)
            else:
                sp_id = self.lineage.party_space(p)
                if sp_id in self.space_models:
                    sp_d = np.clip(self.space_models[sp_id].predict(X), -6.0, 6.0)
                    sp_d = sp_d - float(np.average(sp_d[mask], weights=voters_w[mask]))
                    pred = np.clip(base_p + 0.45 * sp_d, 0.0, 92.0)
                else:
                    pred = base_p

            pred = np.where(mask, pred, 0.0)
            target_nat = float(adj_polls.get(p, 0.0))
            cur_nat = float(np.dot(pred, voters_w) / tot_w)
            if target_nat > 0.05 and cur_nat > 0.05:
                pred = np.clip(pred * (target_nat / cur_nat), 0.0, 92.0)
            out[p] = pred

        return _renormalize_party_shares(out, max_total=97.5)
