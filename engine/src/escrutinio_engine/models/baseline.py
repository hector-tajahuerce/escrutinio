"""Modelo Baseline de referencia: media de encuestas con swing proporcional uniforme.

Todo modelo más complejo (estructural, MRP, ML y ensemble) se evalúa contra esta referencia
en backtesting temporal estricto.
"""

from __future__ import annotations

from typing import Dict, List

import numpy as np
import pandas as pd

from ..lineage import PartyLineage


def predict_baseline_uniform_swing(
    prior_df: pd.DataFrame,
    poll_means: Dict[str, float],
    parties: List[str],
    lineage: PartyLineage,
    censo_col: str = "censo",
    prev_turnout_col: str = "prev_turnout",
) -> pd.DataFrame:
    """Proyecta la media nacional de encuestas a cada sección censal mediante swing proporcional uniforme.

    Respeta el grafo de linaje (partidos nuevos/escindidos) y el ámbito provincial de partidos regionales.
    """
    n = len(prior_df)
    weights = np.maximum(
        prior_df[censo_col].to_numpy(dtype=np.float64)
        * (np.clip(prior_df[prev_turnout_col].to_numpy(dtype=np.float64), 20.0, 95.0) / 100.0),
        1.0,
    )
    tot_w = float(weights.sum())
    provs = prior_df["prov_code"].astype(str).str.zfill(2)

    out = pd.DataFrame(index=prior_df.index)
    for p in parties:
        prior_col = f"prior_{p}"
        base = prior_df[prior_col].to_numpy(dtype=np.float64) if prior_col in prior_df.columns else np.zeros(n)
        allowed = lineage.allowed_provinces(p)
        if allowed:
            mask = provs.isin(set(allowed)).to_numpy()
            base = np.where(mask, base, 0.0)

        nat_base = float(np.dot(base, weights) / tot_w)
        target_nat = float(poll_means.get(p, 0.0))

        if target_nat <= 0.01:
            pred = np.zeros(n, dtype=np.float64)
        elif nat_base > 0.05:
            ratio = np.clip(target_nat / nat_base, 0.15, 4.5)
            pred = np.clip(base * ratio, 0.0, 92.0)
        else:
            # Partido nuevo sin base previa directa: distribución uniforme en provincias permitidas
            if allowed:
                mask = provs.isin(set(allowed)).to_numpy()
                w_allowed = float(weights[mask].sum())
                val = target_nat * (tot_w / max(1.0, w_allowed))
                pred = np.where(mask, val, 0.0)
            else:
                pred = np.full(n, target_nat, dtype=np.float64)

        out[p] = pred

    return _renormalize_party_shares(out, max_total=97.5)


def _renormalize_party_shares(df: pd.DataFrame, max_total: float = 97.5) -> pd.DataFrame:
    arr = np.clip(df.to_numpy(dtype=np.float64), 0.0, 95.0)
    row_sums = arr.sum(axis=1, keepdims=True)
    scale = np.where(row_sums > max_total, max_total / np.maximum(row_sums, 1e-9), 1.0)
    return pd.DataFrame(arr * scale, index=df.index, columns=df.columns)
