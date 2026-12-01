"""Modelo 3 · Machine Learning (HistGradientBoostingRegressor sobre residuo proporcional) + Explicabilidad SHAP.

Entrena árboles de gradiente regularizados sobre ~36.000 secciones censales × elecciones pasadas
prediciendo el residuo espacial no lineal respecto al swing proporcional. Captura interacciones
complejas (renta × edad × estudios × alquiler × hábitat) sin sobreajustar vaivenes nacionales.
"""

from __future__ import annotations

from typing import Dict, List

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

from ..connectors.ine_strata import FEATURE_LABELS_ES, STRATA_FEATURE_COLS
from ..lineage import PartyLineage
from .baseline import _renormalize_party_shares, predict_baseline_uniform_swing
from .structural import _proportional_swing_target


class MLGradientBoostModel:
    """Gradient Boosting regularizado sobre residuo espacial proporcional + atribución SHAP."""

    def __init__(
        self,
        lineage: PartyLineage,
        max_iter: int = 110,
        max_depth: int = 4,
        learning_rate: float = 0.05,
        random_seed: int = 42,
        damping: float = 0.48,
    ):
        self.lineage = lineage
        self.max_iter = max_iter
        self.max_depth = max_depth
        self.learning_rate = learning_rate
        self.random_seed = random_seed
        self.damping = damping

        self.feature_cols: List[str] = []
        self.party_models: Dict[str, HistGradientBoostingRegressor] = {}
        self.space_models: Dict[str, HistGradientBoostingRegressor] = {}
        self.level_models: Dict[str, HistGradientBoostingRegressor] = {}
        self.prov_code_map: Dict[str, int] = {}

    def _select_features(self, df: pd.DataFrame) -> List[str]:
        strata = [c for c in STRATA_FEATURE_COLS if c in df.columns]
        spaces = [c for c in df.columns if c.startswith("prev_space_")]
        ctx = [c for c in ("prev_turnout", "prov_idx") if c in df.columns]
        return strata + spaces + ctx

    def _with_prov_idx(self, df: pd.DataFrame, fit_map: bool = False) -> pd.DataFrame:
        out = df.copy()
        provs = out["prov_code"].astype(str).str.zfill(2)
        if fit_map:
            uniq = sorted(provs.unique())
            self.prov_code_map = {code: i for i, code in enumerate(uniq)}
        out["prov_idx"] = provs.map(self.prov_code_map).fillna(-1).astype(np.float64)
        return out

    def _make_estimator(self) -> HistGradientBoostingRegressor:
        return HistGradientBoostingRegressor(
            max_iter=self.max_iter,
            max_depth=self.max_depth,
            learning_rate=self.learning_rate,
            l2_regularization=12.0,
            min_samples_leaf=60,
            max_bins=128,
            random_state=self.random_seed,
        )

    def fit(self, train_df: pd.DataFrame, parties: List[str]) -> "MLGradientBoostModel":
        df = self._with_prov_idx(train_df, fit_map=True)
        self.feature_cols = self._select_features(df)
        X = df[self.feature_cols].fillna(0.0).to_numpy(dtype=np.float64)
        w = np.sqrt(np.maximum(df["censo"].to_numpy(dtype=np.float64), 10.0))
        all_mask = np.ones(len(df), dtype=bool)

        # 1. Modelos por espacio político estable (residuo espacial neto)
        for sp_id in self.lineage.spaces.keys():
            cur_c = f"space_{sp_id}"
            pre_c = f"prev_space_{sp_id}"
            if cur_c in df.columns and pre_c in df.columns:
                y_res = _proportional_swing_target(df, cur_c, pre_c, all_mask)
                mdl = self._make_estimator()
                mdl.fit(X, y_res, sample_weight=w)
                self.space_models[sp_id] = mdl

        # 2. Modelos específicos por candidatura sobre residuo proporcional
        for p in parties:
            sh_c = f"sh_{p}"
            pr_c = f"prior_{p}"
            if sh_c not in df.columns or pr_c not in df.columns:
                continue
            allowed = self.lineage.allowed_provinces(p)
            mask = df["prov_code"].isin(set(allowed)).to_numpy() if allowed else np.ones(len(df), dtype=bool)
            mask = mask & ((df[sh_c].fillna(0.0).to_numpy() > 0) | (df[pr_c].fillna(0.0).to_numpy() > 0))
            if mask.sum() < 120:
                continue
            y_res = _proportional_swing_target(df, sh_c, pr_c, mask)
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
        base_df = predict_baseline_uniform_swing(df_in, poll_means, parties, self.lineage)
        df = self._with_prov_idx(df_in, fit_map=False)
        X = df[self.feature_cols].fillna(0.0).to_numpy(dtype=np.float64)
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
            base_p = base_df[p].to_numpy(dtype=np.float64)

            if p in self.party_models:
                raw_d = np.clip(self.party_models[p].predict(X), -6.5, 6.5)
                centered = raw_d - float(np.average(raw_d[mask], weights=voters_w[mask]))
                pred = np.clip(base_p + self.damping * centered, 0.0, 92.0)
            else:
                sp_id = self.lineage.party_space(p)
                if sp_id in self.space_models:
                    sp_d = np.clip(self.space_models[sp_id].predict(X), -5.0, 5.0)
                    centered = sp_d - float(np.average(sp_d[mask], weights=voters_w[mask]))
                    pred = np.clip(base_p + 0.30 * centered, 0.0, 92.0)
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
        """Entrena un explicador GBDT puro sobre el nivel predicho por sección a partir EXCLUSIVAMENTE
        de las 21 variables socioeconómicas INE (sin lags) para obtener atribuciones SHAP claras e
        interpretables: qué estratos sociales impulsan o frenan el voto de cada partido (en pp).
        """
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
                max_iter=80, max_depth=4, learning_rate=0.07, l2_regularization=5.0,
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

                X_lo = X_sub.copy()
                X_hi = X_sub.copy()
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
