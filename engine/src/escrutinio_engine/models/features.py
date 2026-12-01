"""Ingeniería de variables espaciales, log-odds y flujos de voto huérfano (cero fuga temporal)."""

from __future__ import annotations

from typing import Dict, List

import numpy as np
import pandas as pd

from ..connectors.ine_strata import STRATA_FEATURE_COLS
from ..lineage import PartyLineage


def _logit(p: np.ndarray) -> np.ndarray:
    c = np.clip(p, 1e-4, 1.0 - 1e-4)
    return np.log(c / (1.0 - c))


def _expit(z: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(z, -20.0, 20.0)))


def solve_logit_shift(
    prior_pct: np.ndarray,
    weights: np.ndarray,
    target_nat_pct: float,
    mask: np.ndarray,
) -> np.ndarray:
    """Proyecta una cuota previa por sección mediante desplazamiento uniforme en espacio log-odds (logit).

    A diferencia del swing proporcional, nunca explota en feudos rurales/urbanos y respeta la
    concavidad natural de las cuotas electorales en (0, 100%).
    """
    n = len(prior_pct)
    if target_nat_pct <= 0.01 or mask.sum() == 0:
        return np.zeros(n, dtype=np.float64)

    w_tot = max(1.0, float(weights.sum()))
    w_m = weights[mask]
    w_m_sum = max(1.0, float(w_m.sum()))

    # Objetivo medio dentro de las provincias donde el partido compite
    target_in_mask = min(92.0, target_nat_pct * (w_tot / w_m_sum)) / 100.0
    p0 = np.clip(prior_pct[mask] / 100.0, 0.0008, 0.94)
    z0 = _logit(p0)

    # Bisección exacta en 26 iteraciones (precisión < 1e-7)
    lo, hi = -7.0, 7.0
    for _ in range(26):
        mid = 0.5 * (lo + hi)
        cur = float(np.dot(_expit(z0 + mid), w_m) / w_m_sum)
        if cur < target_in_mask:
            lo = mid
        else:
            hi = mid

    out = np.zeros(n, dtype=np.float64)
    out[mask] = _expit(z0 + 0.5 * (lo + hi)) * 100.0
    return out


def compute_logit_baseline_matrix(
    df: pd.DataFrame,
    target_means: Dict[str, float],
    parties: List[str],
    lineage: PartyLineage,
    weight_col: str = "censo",
) -> pd.DataFrame:
    """Calcula la proyección log-odds exacta por sección para todos los partidos objetivo."""
    w = np.maximum(df[weight_col].to_numpy(dtype=np.float64), 1.0)
    provs = df["prov_code"].astype(str).str.zfill(2)
    out = pd.DataFrame(index=df.index)

    for p in parties:
        pr_col = f"prior_{p}"
        prior = df[pr_col].fillna(0.0).to_numpy(dtype=np.float64) if pr_col in df.columns else np.zeros(len(df))
        allowed = lineage.allowed_provinces(p)
        mask = provs.isin(set(allowed)).to_numpy() if allowed else np.ones(len(df), dtype=bool)
        out[p] = solve_logit_shift(prior, w, float(target_means.get(p, 0.0)), mask)

    arr = np.clip(out.to_numpy(dtype=np.float64), 0.0, 95.0)
    s = arr.sum(axis=1, keepdims=True)
    arr = arr * np.where(s > 97.5, 97.5 / np.maximum(s, 1e-9), 1.0)
    return pd.DataFrame(arr, index=df.index, columns=out.columns)


def build_engineered_features(
    df: pd.DataFrame,
    expected_nat_shares: Dict[str, float],
    lineage: PartyLineage,
) -> pd.DataFrame:
    """Genera variables de alto poder predictivo sin fuga de información futura:
      1. Posición socioeconómica relativa dentro de la provincia (renta y edad centradas por provincia)
      2. Polarización intramunicipal (sección menos media municipal en los grandes espacios)
      3. Flujos potenciales de voto huérfano (`prev_space_k * max(0, -nat_delta_space_k)`)
         que revelan exactamente dónde estaban los votantes de partidos en retroceso (p. ej. Cs -> PP/VOX/PSOE)
      4. Momentum longitudinal de cada sección (`t-1` menos `t-2`) si hay 2 elecciones previas
    """
    out = pd.DataFrame(index=df.index)
    w = np.maximum(df["censo"].to_numpy(dtype=np.float64), 1.0)
    tot_w = max(1.0, float(w.sum()))

    # 1. Variables socioeconómicas base (21 variables INE)
    for col in STRATA_FEATURE_COLS:
        if col in df.columns:
            out[col] = df[col].fillna(0.0).to_numpy(dtype=np.float64)

    # 2. Posición relativa dentro de la provincia (clave en España: 35k€ no significa lo mismo en Madrid que en Badajoz)
    for col in ("log_income_hh", "mean_age", "pct_higher_ed", "pct_rented_housing", "unemp_rate_census"):
        if col in df.columns:
            p_mean = df.groupby("prov_code")[col].transform("mean").fillna(df[col].mean())
            out[f"rel_prov_{col}"] = (df[col].fillna(p_mean) - p_mean).to_numpy(dtype=np.float64)

    # 3. Contexto previo de espacios políticos + polarización intramunicipal + voto huérfano por espacio
    # Calcular nivel nacional esperado de cada espacio estrictamente desde `expected_nat_shares` (encuestas previas)
    exp_space_nat: Dict[str, float] = {}
    for sp_id, sp_cfg in lineage.spaces.items():
        exp_space_nat[sp_id] = sum(float(expected_nat_shares.get(m, 0.0)) for m in sp_cfg.get("members", []))

    for sp_id in lineage.spaces.keys():
        pre_col = f"prev_space_{sp_id}"
        if pre_col not in df.columns:
            continue
        prev_vals = df[pre_col].fillna(0.0).to_numpy(dtype=np.float64)
        out[pre_col] = prev_vals

        # Polarización intramunicipal (barrio rico/obrero respecto a la media de su ciudad)
        mun_mean = df.groupby("mun_code")[pre_col].transform("mean").fillna(0.0).to_numpy(dtype=np.float64)
        out[f"rel_mun_{sp_id}"] = prev_vals - mun_mean

        # Swing nacional esperado del espacio (encuestas previas menos elección anterior)
        prev_nat_sp = float(np.dot(prev_vals, w) / tot_w)
        nat_delta = exp_space_nat.get(sp_id, prev_nat_sp) - prev_nat_sp

        # Interacción de flujo y reserva de voto huérfano en esta sección
        out[f"swing_pot_{sp_id}"] = prev_vals * (nat_delta / 10.0)
        out[f"orphan_pool_{sp_id}"] = prev_vals * (max(0.0, -nat_delta) / 10.0)

        # Momentum seccional de 2 ciclos (si está disponible `mom_space_k`)
        mom_col = f"mom_space_{sp_id}"
        if mom_col in df.columns:
            out[mom_col] = df[mom_col].fillna(0.0).to_numpy(dtype=np.float64)
        else:
            out[mom_col] = 0.0

    # 4. Participación previa y cambio previsto de participación
    out["prev_turnout"] = df["prev_turnout"].fillna(70.0).to_numpy(dtype=np.float64) if "prev_turnout" in df.columns else 70.0
    out["turnout_delta"] = df["turnout_delta"].fillna(0.0).to_numpy(dtype=np.float64) if "turnout_delta" in df.columns else 0.0
    return out
