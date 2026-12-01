"""Modelo 3 · Gradient Boosting ML ajustado (residuo Log-Odds + interacciones de voto huérfano) + SHAP."""

from __future__ import annotations

from typing import Dict, List

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

from ..connectors.ine_strata import FEATURE_LABELS_ES, STRATA_FEATURE_COLS
from ..lineage import PartyLineage
from .baseline import _renormalize_party_shares
from .features import build_engineered_features, compute_logit_baseline_matrix
from .structural import _logit_residual_target


class MLGradientBoostModel:
    """HistGradientBoostingRegressor optimizado con early stopping sobre residuo log-odds."""

    def __init__(
        self,
        lineage: PartyLineage,
        max_iter: int = 220,
        max_depth: int = 6,
        learning_rate: float = 0.045,
        random_seed: int = 42,
    ):
        self.lineage = lineage
        self.max_iter = max_iter
        self.max_depth = max_depth
        self.learning_rate = learning_rate
        self.random_seed = random_seed

        self.feature_cols: List[str] = []
        self.party_models: Dict[str, HistGradientBoostingRegressor] = {}
        self.space_models: Dict[str, HistGradientBoostingRegressor] = {}
        self.prov_code_map: Dict[str, int] = {}

    def _make_estimator(self) -> HistGradientBoostingRegressor:
        return HistGradientBoostingRegressor(
            max_iter=self.max_iter,
            max_depth=self.max_depth,
            learning_rate=self.learning_rate,
            l2_regularization=7.0,
            min_samples_leaf=60,
            max_bins=128,
            early_stopping=True,
            validation_fraction=0.12,
            n_iter_no_change=12,
            random_state=self.random_seed,
        )

    def _build_X(self, df: pd.DataFrame, expected_by_elec: Dict[str, Dict[str, float]], fit_map: bool = False) -> pd.DataFrame:
        if "election_id" in df.columns and len(expected_by_elec) > 1:
            frames = [build_engineered_features(grp, expected_by_elec.get(str(eid), {}), self.lineage) for eid, grp in df.groupby("election_id", sort=False)]
            X_df = pd.concat(frames).loc[df.index]
        else:
            exp = next(iter(expected_by_elec.values()), {}) if expected_by_elec else {}
            X_df = build_engineered_features(df, exp, self.lineage)

        provs = df["prov_code"].astype(str).str.zfill(2)
        if fit_map:
            self.prov_code_map = {code: i for i, code in enumerate(sorted(provs.unique()))}
        X_df["prov_idx"] = provs.map(self.prov_code_map).fillna(-1).astype(np.float64)
        return X_df

    def fit(
        self,
        train_df: pd.DataFrame,
        parties: List[str],
        train_expected_by_elec: Dict[str, Dict[str, float]],
    ) -> "MLGradientBoostModel":
        X_df = self._build_X(train_df, train_expected_by_elec, fit_map=True)
        self.feature_cols = list(X_df.columns)
        X = X_df.fillna(0.0).to_numpy(dtype=np.float64)
        w = np.sqrt(np.maximum(train_df["censo"].to_numpy(dtype=np.float64), 10.0))
        all_mask = np.ones(len(train_df), dtype=bool)

        for sp_id in self.lineage.spaces.keys():
            cur_c = f"space_{sp_id}"
            pre_c = f"prev_space_{sp_id}"
            if cur_c in train_df.columns and pre_c in train_df.columns:
                y_res = _logit_residual_target(train_df, cur_c, pre_c, all_mask)
                mdl = self._make_estimator()
                mdl.fit(X, y_res, sample_weight=w)
                self.space_models[sp_id] = mdl

        for p in parties:
            sh_c = f"sh_{p}"
            pr_c = f"prior_{p}"
            if sh_c not in train_df.columns or pr_c not in train_df.columns:
                continue
            allowed = self.lineage.allowed_provinces(p)
            mask = train_df["prov_code"].isin(set(allowed)).to_numpy() if allowed else np.ones(len(train_df), dtype=bool)
            mask = mask & ((train_df[sh_c].fillna(0.0).to_numpy() > 0) | (train_df[pr_c].fillna(0.0).to_numpy() > 0))
            if mask.sum() < 120:
                continue
            y_res = _logit_residual_target(train_df, sh_c, pr_c, mask)
            mdl = self._make_estimator()
            mdl.fit(X[mask], y_res[mask], sample_weight=w[mask])
            self.party_models[p] = mdl

        return self

    def predict(
        self,
        df_in: pd.DataFrame,
        parties: List[str],
        poll_means: Dict[str, float],
        turnout_pred: np.ndarray,
    ) -> pd.DataFrame:
        logit_df = compute_logit_baseline_matrix(df_in, poll_means, parties, self.lineage)
        X_df = self._build_X(df_in, {"TARGET": poll_means}, fit_map=False)
        X = X_df.reindex(columns=self.feature_cols, fill_value=0.0).to_numpy(dtype=np.float64)

        provs = df_in["prov_code"].astype(str).str.zfill(2)
        voters_w = np.maximum(df_in["censo"].to_numpy(dtype=np.float64) * (np.clip(turnout_pred, 20.0, 96.0) / 100.0), 1.0)
        tot_w = float(voters_w.sum())

        out = pd.DataFrame(index=df_in.index)
        for p in parties:
            allowed = self.lineage.allowed_provinces(p)
            mask = provs.isin(set(allowed)).to_numpy() if allowed else np.ones(len(df_in), dtype=bool)
            base_p = logit_df[p].to_numpy(dtype=np.float64)

            if p in self.party_models:
                raw_d = np.clip(self.party_models[p].predict(X), -9.0, 9.0)
                centered = raw_d - float(np.average(raw_d[mask], weights=voters_w[mask]))
                pred = np.clip(base_p + 0.85 * centered, 0.0, 92.0)
            else:
                sp_id = self.lineage.party_space(p)
                if sp_id in self.space_models:
                    sp_d = np.clip(self.space_models[sp_id].predict(X), -6.5, 6.5)
                    centered = sp_d - float(np.average(sp_d[mask], weights=voters_w[mask]))
                    pred = np.clip(base_p + 0.50 * centered, 0.0, 92.0)
                else:
                    pred = base_p

            pred = np.where(mask, pred, 0.0)
            target_nat = float(poll_means.get(p, 0.0))
            cur_nat = float(np.dot(pred, voters_w) / tot_w)
            if target_nat > 0.05 and cur_nat > 0.05:
                pred = np.clip(pred * (target_nat / cur_nat), 0.0, 92.0)
            out[p] = pred

        return _renormalize_party_shares(out, max_total=97.5)

    def compute_shap_explainability(
        self,
        df_in: pd.DataFrame,
        pred_shares: pd.DataFrame,
        parties: List[str],
        sample_size: int = 3000,
    ) -> Dict[str, List[dict]]:
        rng = np.random.default_rng(self.random_seed)
        strata_cols = [c for c in STRATA_FEATURE_COLS if c in df_in.columns]
        X_all = df_in[strata_cols].fillna(0.0).to_numpy(dtype=np.float64)
        w_all = np.sqrt(np.maximum(df_in["censo"].to_numpy(dtype=np.float64), 10.0))
        provs = df_in["prov_code"].astype(str).str.zfill(2)

        out: Dict[str, List[dict]] = {}
        for p in parties:
            if p not in pred_shares.columns:
                continue
            allowed = self.lineage.allowed_provinces(p)
            mask = provs.isin(set(allowed)).to_numpy() if allowed else np.ones(len(df_in), dtype=bool)
            if mask.sum() < 150:
                continue
            y = pred_shares.loc[mask, p].to_numpy(dtype=np.float64)
            if np.std(y) < 0.2:
                continue

            explainer = HistGradientBoostingRegressor(
                max_iter=90, max_depth=4, learning_rate=0.06, l2_regularization=4.0,
                min_samples_leaf=40, random_state=self.random_seed,
            )
            explainer.fit(X_all[mask], y, sample_weight=w_all[mask])

            sub_idx = rng.choice(int(mask.sum()), size=min(sample_size, int(mask.sum())), replace=False)
            X_sub = X_all[mask][sub_idx]
            base_pred = explainer.predict(X_sub)

            items = []
            for ci, col_name in enumerate(strata_cols):
                vals = X_sub[:, ci]
                q25, q50, q75 = np.nanpercentile(vals, [25, 50, 75])
                if abs(q75 - q25) < 1e-9:
                    continue
                X_med = X_sub.copy()
                X_med[:, ci] = q50
                mean_abs = float(np.mean(np.abs(base_pred - explainer.predict(X_med))))

                X_lo, X_hi = X_sub.copy(), X_sub.copy()
                X_lo[:, ci] = q25
                X_hi[:, ci] = q75
                dir_eff = float(np.mean(explainer.predict(X_hi) - explainer.predict(X_lo)))
                items.append({
                    "feature": col_name,
                    "label": FEATURE_LABELS_ES.get(col_name, col_name),
                    "importance_pp": round(mean_abs, 2),
                    "directional_pp": round(dir_eff, 2),
                })

            items.sort(key=lambda x: x["importance_pp"], reverse=True)
            out[p] = items[:9]
        return out
