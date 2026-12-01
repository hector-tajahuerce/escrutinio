"""Etapa 1 del modelo en dos etapas: predicción de participación electoral por sección censal."""

from __future__ import annotations

from typing import Dict, List

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge

from ..connectors.ine_strata import STRATA_FEATURE_COLS


class TurnoutStageModel:
    """Predice la participación (%) en cada sección censal combinando:
    - Historial previo de participación por sección (crosswalk)
    - Estructura socioeconómica INE (edad, renta, estudios, origen, hábitat, alquiler)
    - Efectos fijos provinciales (shrinkage empírico)
    - Contexto de convocatoria (repetición electoral, ciclo macroeconómico)
    """

    def __init__(self, random_seed: int = 42):
        self.random_seed = random_seed
        self.gbdt = HistGradientBoostingRegressor(
            max_iter=100,
            max_depth=4,
            learning_rate=0.06,
            l2_regularization=2.0,
            min_samples_leaf=30,
            random_state=random_seed,
        )
        self.ridge = Ridge(alpha=25.0)
        self.prov_offsets: Dict[str, float] = {}
        self.feature_cols: List[str] = []
        self.stratum_sensitivities: Dict[str, float] = {}
        self.global_mean_delta: float = 0.0

    def _build_X(self, df: pd.DataFrame) -> np.ndarray:
        cols = ["prev_turnout", "repeat_election", "gdp_yoy", "unemp_rate"] + [
            c for c in STRATA_FEATURE_COLS if c in df.columns
        ]
        self.feature_cols = cols
        return df[cols].to_numpy(dtype=np.float64)

    def fit(self, train_df: pd.DataFrame) -> "TurnoutStageModel":
        X = self._build_X(train_df)
        y_delta = (train_df["turnout"] - train_df["prev_turnout"]).to_numpy(dtype=np.float64)
        sample_w = np.sqrt(np.maximum(train_df["censo"].to_numpy(dtype=np.float64), 10.0))

        self.global_mean_delta = float(np.average(y_delta, weights=sample_w))
        self.gbdt.fit(X, y_delta, sample_weight=sample_w)
        self.ridge.fit(X, y_delta, sample_weight=sample_w)

        # Efectos provinciales residuales regularizados
        pred_raw = 0.65 * self.gbdt.predict(X) + 0.35 * self.ridge.predict(X)
        resid = y_delta - pred_raw
        tmp = pd.DataFrame({"prov_code": train_df["prov_code"].values, "resid": resid})
        for prov, grp in tmp.groupby("prov_code"):
            k = len(grp)
            self.prov_offsets[str(prov)] = float(grp["resid"].mean() * (k / (k + 25.0)))

        # Calcular sensibilidades de participación por estrato (para simulador de movilización)
        self.stratum_sensitivities = self._compute_stratum_baselines(train_df)
        return self

    def predict(
        self,
        df: pd.DataFrame,
        target_national_turnout: float | None = None,
        campaign_turnout_signal: float | None = None,
        signal_weight: float = 0.65,
    ) -> np.ndarray:
        """Predice participación por sección censal.

        Si se aporta `campaign_turnout_signal` (p. ej. estimación de movilización de campaña
        a partir de encuestas preelectorales), desplaza el nivel nacional mediante mezcla
        bayesiana preservando íntegramente las diferencias socioeconómicas entre secciones.
        """
        X = df[self.feature_cols].to_numpy(dtype=np.float64)
        delta_pred = 0.65 * self.gbdt.predict(X) + 0.35 * self.ridge.predict(X)
        offsets = df["prov_code"].astype(str).map(self.prov_offsets).fillna(0.0).to_numpy(dtype=np.float64)
        # Shrinkage conservador hacia el nivel previo + ajuste estructural por repetición electoral (-4.2 pp histórico)
        rep = df["repeat_election"].to_numpy(dtype=np.float64) if "repeat_election" in df.columns else np.zeros(len(df))
        delta_shrunk = np.clip(0.35 * delta_pred + 0.25 * offsets - 4.2 * rep, -10.0, 8.0)
        pred = np.clip(df["prev_turnout"].to_numpy(dtype=np.float64) + delta_shrunk, 22.0, 96.0)

        w = np.maximum(df["censo"].to_numpy(dtype=np.float64), 1.0)
        cur_nat = float(np.dot(pred, w) / w.sum())

        if campaign_turnout_signal is not None:
            blended_nat = (1.0 - signal_weight) * cur_nat + signal_weight * float(campaign_turnout_signal)
            pred = np.clip(pred + (blended_nat - cur_nat), 22.0, 96.0)
            cur_nat = float(np.dot(pred, w) / w.sum())

        if target_national_turnout is not None:
            shift = target_national_turnout - cur_nat
            pred = np.clip(pred + shift, 22.0, 96.0)

        return pred

    @staticmethod
    def _compute_stratum_baselines(df: pd.DataFrame) -> Dict[str, float]:
        t = df["turnout"].to_numpy(dtype=np.float64)
        w = np.maximum(df["censo"].to_numpy(dtype=np.float64), 1.0)
        q25_inc, q75_inc = np.nanpercentile(df["log_income_hh"], [25, 75])
        q75_65 = np.nanpercentile(df["pct_over65"], 75)
        q25_age = np.nanpercentile(df["mean_age"], 25)

        def wavg(mask: np.ndarray) -> float:
            if mask.sum() == 0:
                return float(np.average(t, weights=w))
            return float(np.average(t[mask], weights=w[mask]))

        return {
            "jovenes": round(wavg(df["mean_age"].to_numpy() <= q25_age), 1),
            "mayores_65": round(wavg(df["pct_over65"].to_numpy() >= q75_65), 1),
            "renta_baja": round(wavg(df["log_income_hh"].to_numpy() <= q25_inc), 1),
            "renta_alta": round(wavg(df["log_income_hh"].to_numpy() >= q75_inc), 1),
            "rural": round(wavg(df["is_rural"].to_numpy() > 0.5), 1),
            "urbano": round(wavg(df["is_urban_core"].to_numpy() > 0.5), 1),
        }
