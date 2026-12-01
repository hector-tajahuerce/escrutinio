"""Modelo 1 · Modelo Estructural Territorial Jerárquico + Actualización Bayesiana.

Entrena sobre el residuo espacial neto respecto al swing proporcional:
    r_{s,p}^{(t)} = y_{s,p}^{(t)} - y_hat_prop_{s,p}^{(t)}
Esto desacopla completamente los vaivenes nacionales de cada ciclo (p. ej. PP -16 pp en 2019-A vs. +12 pp en 2023-J)
de la estructura socioeconómica y territorial que explica dónde sobre-rinde o infra-rinde cada candidatura.
"""

from __future__ import annotations

from typing import Dict, List

import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge
from sklearn.preprocessing import StandardScaler

from ..connectors.ine_strata import STRATA_FEATURE_COLS
from ..lineage import PartyLineage
from .baseline import _renormalize_party_shares, predict_baseline_uniform_swing


def _proportional_swing_target(df: pd.DataFrame, sh_col: str, pr_col: str, mask: np.ndarray) -> np.ndarray:
    """Calcula el residuo espacial puro sobre el swing proporcional dentro de cada elección de entrenamiento."""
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
        nat_p = float(np.dot(pr[em], we) / we.sum())
        if nat_p > 0.05:
            prop = np.clip(pr[em] * np.clip(nat_y / nat_p, 0.15, 4.5), 0.0, 92.0)
        else:
            prop = np.full(em.sum(), nat_y, dtype=np.float64)
        resid[em] = y[em] - prop
    return resid


class StructuralBayesianModel:
    """Modelo estructural territorial (Ridge jerárquico sobre residuo proporcional + efectos provinciales)."""

    def __init__(self, lineage: PartyLineage, alpha: float = 350.0, damping: float = 0.45):
        self.lineage = lineage
        self.alpha = alpha
        self.damping = damping
        self.scaler = StandardScaler()
        self.feature_cols: List[str] = []
        self.party_models: Dict[str, Ridge] = {}
        self.prov_random_effects: Dict[str, Dict[str, float]] = {}
        self.space_models: Dict[str, Ridge] = {}

    def _select_features(self, df: pd.DataFrame) -> List[str]:
        strata_cols = [c for c in STRATA_FEATURE_COLS if c in df.columns]
        space_cols = [c for c in df.columns if c.startswith("prev_space_")]
        return strata_cols + space_cols

    def fit(self, train_df: pd.DataFrame, parties: List[str]) -> "StructuralBayesianModel":
        self.feature_cols = self._select_features(train_df)
        X_raw = train_df[self.feature_cols].fillna(0.0).to_numpy(dtype=np.float64)
        X = self.scaler.fit_transform(X_raw)
        w = np.sqrt(np.maximum(train_df["censo"].to_numpy(dtype=np.float64), 10.0))

        # 1. Modelos por espacio político estable (residuo espacial puro)
        all_mask = np.ones(len(train_df), dtype=bool)
        for sp_id in self.lineage.spaces.keys():
            cur_col = f"space_{sp_id}"
            prev_col = f"prev_space_{sp_id}"
            if cur_col in train_df.columns and prev_col in train_df.columns:
                y_res = _proportional_swing_target(train_df, cur_col, prev_col, all_mask)
                mdl = Ridge(alpha=self.alpha)
                mdl.fit(X, y_res, sample_weight=w)
                self.space_models[sp_id] = mdl

        # 2. Modelos específicos por partido + interceptos provinciales con shrinkage Empirical Bayes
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

            y_res = _proportional_swing_target(train_df, sh_col, pr_col, mask)
            mdl = Ridge(alpha=self.alpha)
            mdl.fit(X[mask], y_res[mask], sample_weight=w[mask])
            self.party_models[p] = mdl

            resid2 = y_res[mask] - mdl.predict(X[mask])
            tmp = pd.DataFrame({"prov_code": train_df.loc[mask, "prov_code"].values, "resid": resid2})
            re_map: Dict[str, float] = {}
            for prov, grp in tmp.groupby("prov_code"):
                k = len(grp)
                # Shrinkage moderado hacia 0 para evitar sobreajustar choques de una sola elección
                re_map[str(prov)] = float(np.clip(grp["resid"].mean() * (k / (k + 120.0)), -3.0, 3.0))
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
        # Ajuste conservador opcional con señales digitales adelantadas
        adj_polls = dict(poll_means)
        if digital_signals:
            for p, z in digital_signals.items():
                if p in adj_polls and adj_polls[p] > 0.5:
                    adj_polls[p] = max(0.1, adj_polls[p] + float(np.clip(z * 0.18, -0.35, 0.35)))

        # Ancla de nivel nacional sobre el consenso bayesiano de encuestas
        base_df = predict_baseline_uniform_swing(df, adj_polls, parties, self.lineage)

        X_raw = df[self.feature_cols].fillna(0.0).to_numpy(dtype=np.float64)
        X = self.scaler.transform(X_raw)
        provs = df["prov_code"].astype(str).str.zfill(2)
        voters_w = np.maximum(df["censo"].to_numpy(dtype=np.float64) * (np.clip(turnout_pred, 20.0, 96.0) / 100.0), 1.0)
        tot_w = float(voters_w.sum())

        out = pd.DataFrame(index=df.index)
        for p in parties:
            allowed = self.lineage.allowed_provinces(p)
            mask = provs.isin(set(allowed)).to_numpy() if allowed else np.ones(len(df), dtype=bool)
            base_p = base_df[p].to_numpy(dtype=np.float64)

            if p in self.party_models:
                delta = self.party_models[p].predict(X)
                re = provs.map(self.prov_random_effects.get(p, {})).fillna(0.0).to_numpy(dtype=np.float64)
                adj = np.clip(delta + 0.35 * re, -6.5, 6.5)
                # Centrar exactamente a 0 ponderado para que el modelo estructural corrija la geografía sin sesgar el nivel
                adj = adj - float(np.average(adj[mask], weights=voters_w[mask]))
                pred = np.clip(base_p + self.damping * adj, 0.0, 92.0)
            else:
                sp_id = self.lineage.party_space(p)
                if sp_id in self.space_models:
                    sp_d = np.clip(self.space_models[sp_id].predict(X), -5.0, 5.0)
                    sp_d = sp_d - float(np.average(sp_d[mask], weights=voters_w[mask]))
                    pred = np.clip(base_p + 0.25 * sp_d, 0.0, 92.0)
                else:
                    pred = base_p

            pred = np.where(mask, pred, 0.0)
            # Re-calibrar media nacional exactamente al consenso de encuestas
            target_nat = float(adj_polls.get(p, 0.0))
            cur_nat = float(np.dot(pred, voters_w) / tot_w)
            if target_nat > 0.05 and cur_nat > 0.05:
                pred = np.clip(pred * (target_nat / cur_nat), 0.0, 92.0)
            out[p] = pred

        return _renormalize_party_shares(out, max_total=97.5)
