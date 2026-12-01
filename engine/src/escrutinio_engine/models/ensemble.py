"""Modelo 4 · Ensemble ponderado por backtesting temporal + Simulador Monte Carlo correlacionado (52 prov.)."""

from __future__ import annotations

from typing import Dict, List, Tuple

import numpy as np
import pandas as pd
from scipy.optimize import minimize

from ..apportionment import OFFICIAL_SEATS_2023, allocate_congress


def optimize_ensemble_weights(
    oos_preds: Dict[str, np.ndarray],
    oos_actual: np.ndarray,
    oos_weights: np.ndarray,
    min_weight: float = 0.05,
) -> Dict[str, float]:
    """Optimiza pesos convexos (w_structural, w_mrp, w_ml) minimizando el MAE ponderado
    estrictamente fuera de muestra (backtesting temporal leave-one-election-out).
    """
    names = ["structural", "mrp", "ml"]
    mats = [oos_preds[k] for k in names]
    w_norm = oos_weights / max(1e-9, float(oos_weights.sum()))

    def loss(w: np.ndarray) -> float:
        blend = w[0] * mats[0] + w[1] * mats[1] + w[2] * mats[2]
        err = np.abs(blend - oos_actual)
        return float(np.sum(err * w_norm[:, None]))

    res = minimize(
        loss,
        x0=np.array([1.0 / 3.0, 1.0 / 3.0, 1.0 / 3.0]),
        method="SLSQP",
        bounds=[(min_weight, 1.0 - 2 * min_weight)] * 3,
        constraints=[{"type": "eq", "fun": lambda w: float(np.sum(w) - 1.0)}],
    )
    w_opt = res.x if res.success else np.array([0.40, 0.30, 0.30])
    w_opt = np.clip(w_opt, min_weight, 1.0)
    w_opt = w_opt / w_opt.sum()
    return {k: round(float(v), 4) for k, v in zip(names, w_opt)}


def blend_predictions(
    preds: Dict[str, pd.DataFrame],
    weights: Dict[str, float],
) -> pd.DataFrame:
    """Combina las matrices de predicción por sección usando los pesos aprendidos en backtesting."""
    first = next(iter(preds.values()))
    acc = np.zeros_like(first.to_numpy(dtype=np.float64))
    for k, w in weights.items():
        acc += float(w) * preds[k].to_numpy(dtype=np.float64)
    return pd.DataFrame(acc, index=first.index, columns=first.columns)


def aggregate_sections_to_provinces(
    sections_df: pd.DataFrame,
    pred_shares: pd.DataFrame,
    turnout_pred: np.ndarray,
    parties: List[str],
) -> Tuple[Dict[str, Dict[str, float]], Dict[str, float], Dict[str, float]]:
    """Agrega las ~36.000 secciones censales predichas a votos y cuotas por las 52 provincias."""
    voters = sections_df["censo"].to_numpy(dtype=np.float64) * (np.clip(turnout_pred, 20.0, 96.0) / 100.0)
    valid = voters * 0.990  # ~1% nulos históricos en generales España
    provs = sections_df["prov_code"].astype(str).str.zfill(2).to_numpy()

    prov_votes: Dict[str, Dict[str, float]] = {}
    prov_valid: Dict[str, float] = {}
    prov_turnout: Dict[str, float] = {}

    tmp = pd.DataFrame({
        "prov_code": provs,
        "censo": sections_df["censo"].to_numpy(dtype=np.float64),
        "voters": voters,
        "valid": valid,
    })
    for p in parties:
        tmp[p] = valid * (pred_shares[p].to_numpy(dtype=np.float64) / 100.0)

    grp = tmp.groupby("prov_code", as_index=False).sum()
    for _, row in grp.iterrows():
        code = str(row["prov_code"]).zfill(2)
        prov_valid[code] = float(row["valid"])
        prov_turnout[code] = float((row["voters"] / max(1.0, row["censo"])) * 100.0)
        prov_votes[code] = {p: float(row[p]) for p in parties if row[p] > 0}

    return prov_votes, prov_valid, prov_turnout


def run_correlated_monte_carlo(
    prov_votes: Dict[str, Dict[str, float]],
    prov_valid: Dict[str, float],
    parties: List[str],
    party_error_sd: Dict[str, float],
    n_draws: int = 4000,
    seed: int = 20260723,
    seats_by_prov: Dict[str, int] = OFFICIAL_SEATS_2023,
) -> dict:
    """Ejecuta `n_draws` elecciones generales correlacionadas en las 52 provincias con D'Hondt oficial.

    Incluye:
      - Choque nacional correlacionado entre bloques ideológicos (derecha vs. izquierda)
      - Trasvases intra-bloque (PP <-> VOX, PSOE <-> Sumar/Podemos)
      - Error específico de cada candidatura calibrado sobre residuos reales de backtesting
      - Ruido provincial heterocedástico (swing territorial diferencial)
    """
    rng = np.random.default_rng(seed)
    prov_codes = sorted(seats_by_prov.keys())
    n_prov = len(prov_codes)
    n_p = len(parties)

    # Matriz base de cuotas provinciales (n_prov × n_p)
    base_sh = np.zeros((n_prov, n_p), dtype=np.float64)
    p_valid = np.array([prov_valid.get(c, 1.0) for c in prov_codes], dtype=np.float64)
    for i, c in enumerate(prov_codes):
        vmap = prov_votes.get(c, {})
        vt = max(1.0, p_valid[i])
        for j, p in enumerate(parties):
            base_sh[i, j] = (vmap.get(p, 0.0) / vt) * 100.0

    # Cuotas nacionales base ponderadas por votos válidos
    tot_val = float(p_valid.sum())
    nat_sh = (base_sh * p_valid[:, None]).sum(axis=0) / max(1.0, tot_val)

    # Desviaciones típicas calibradas por partido
    sigmas = np.array([max(0.12, float(party_error_sd.get(p, 0.8))) for p in parties], dtype=np.float64)
    p_idx = {p: j for j, p in enumerate(parties)}

    seat_draws = np.zeros((n_draws, n_p), dtype=np.int16)
    vote_draws = np.zeros((n_draws, n_p), dtype=np.float32)
    prov_win_counts: Dict[str, Dict[str, int]] = {c: {} for c in prov_codes}
    prov_seat_samples: Dict[str, Dict[str, List[int]]] = {c: {p: [] for p in parties} for c in prov_codes}

    for it in range(n_draws):
        block_swing = rng.normal(0.0, 1.15)
        right_shift = rng.normal(0.0, 0.90)
        left_shift = rng.normal(0.0, 0.70)

        sim_nat = np.zeros(n_p, dtype=np.float64)
        for j, p in enumerate(parties):
            if nat_sh[j] <= 0.02:
                continue
            delta = rng.normal(0.0, sigmas[j] * 0.78)
            if p == "PP":
                delta += 0.65 * block_swing + 0.55 * right_shift
            elif p == "VOX":
                delta += 0.35 * block_swing - 0.50 * right_shift
            elif p == "SALF":
                delta += 0.14 * block_swing - 0.15 * right_shift
            elif p == "PSOE":
                delta -= 0.65 * block_swing - 0.45 * left_shift
            elif p in ("SUMAR", "FA"):
                delta -= 0.22 * block_swing + 0.30 * left_shift
            elif p in ("ADELANTE", "COMPROMIS"):
                delta -= 0.08 * block_swing + 0.14 * left_shift
            elif p == "PODEMOS":
                delta -= 0.12 * block_swing + 0.16 * left_shift
            sim_nat[j] = max(0.03, nat_sh[j] + delta)

        s_tot = float(sim_nat.sum())
        if s_tot > 97.5:
            sim_nat *= 97.5 / s_tot
        vote_draws[it] = sim_nat

        # Escalar cuotas provinciales con ruido provincial y aplicar D'Hondt oficial
        ratios = np.where(nat_sh > 0.02, sim_nat / np.maximum(nat_sh, 1e-6), 0.0)
        prov_noise = np.clip(rng.normal(1.0, 0.045, size=(n_prov, n_p)), 0.72, 1.32)
        sim_prov_sh = base_sh * ratios[None, :] * prov_noise

        sim_prov_votes: Dict[str, Dict[str, float]] = {}
        for i, c in enumerate(prov_codes):
            row_sh = sim_prov_sh[i]
            win_j = int(np.argmax(row_sh))
            win_p = parties[win_j]
            prov_win_counts[c][win_p] = prov_win_counts[c].get(win_p, 0) + 1
            sim_prov_votes[c] = {
                parties[j]: float(p_valid[i] * row_sh[j] / 100.0)
                for j in range(n_p)
                if row_sh[j] > 0.05
            }

        alloc = allocate_congress(sim_prov_votes, prov_valid, seats_by_prov=seats_by_prov)
        for p, s in alloc.items():
            if p in p_idx:
                seat_draws[it, p_idx[p]] = s

        # Guardar distribución de escaños provinciales en 1 de cada 4 iteraciones (suficiente para IC 90%)
        if it % 4 == 0:
            for c in prov_codes:
                from ..apportionment import dhondt_district
                d_al = dhondt_district(sim_prov_votes[c], seats_by_prov[c], valid_total=prov_valid[c])
                for p in parties:
                    prov_seat_samples[c][p].append(d_al.get(p, 0))

    # Resúmenes por partido
    party_summaries = []
    for j, p in enumerate(parties):
        sd = seat_draws[:, j]
        vd = vote_draws[:, j]
        if nat_sh[j] < 0.05 and sd.max() == 0:
            continue
        party_summaries.append({
            "party": p,
            "vote_mean": round(float(vd.mean()), 2),
            "vote_p5": round(float(np.percentile(vd, 5)), 2),
            "vote_p95": round(float(np.percentile(vd, 95)), 2),
            "seats_mean": round(float(sd.mean()), 1),
            "seats_p5": int(np.percentile(sd, 5)),
            "seats_p25": int(np.percentile(sd, 25)),
            "seats_p50": int(np.percentile(sd, 50)),
            "seats_p75": int(np.percentile(sd, 75)),
            "seats_p95": int(np.percentile(sd, 95)),
        })
    party_summaries.sort(key=lambda x: x["seats_mean"], reverse=True)

    # Bloques y probabilidades de mayoría (≥ 176)
    def col(p: str) -> np.ndarray:
        return seat_draws[:, p_idx[p]] if p in p_idx else np.zeros(n_draws, dtype=np.int16)

    s_pp = col("PP")
    s_psoe = col("PSOE")
    s_vox = col("VOX")
    s_sum = col("SUMAR") + col("FA") + col("ADELANTE") + col("COMPROMIS")
    s_pod = col("PODEMOS")
    s_salf = col("SALF")
    s_erc = col("ERC")
    s_junts = col("JUNTS")
    s_bildu = col("BILDU")
    s_pnv = col("PNV")
    s_bng = col("BNG")
    s_upn = col("UPN")

    pp_vox = s_pp + s_vox
    pluri_no_junts = s_psoe + s_sum + s_pod + s_erc + s_bildu + s_pnv + s_bng
    pluri_with_junts = pluri_no_junts + s_junts

    def make_hist(arr: np.ndarray) -> dict:
        bins: Dict[str, int] = {}
        for v in arr:
            b = str(int(v // 2) * 2)
            bins[b] = bins.get(b, 0) + 1
        return {
            "mean": round(float(arr.mean()), 1),
            "p5": int(np.percentile(arr, 5)),
            "p50": int(np.percentile(arr, 50)),
            "p95": int(np.percentile(arr, 95)),
            "bins": bins,
        }

    # Resúmenes provinciales con incertidumbre y probabilidad de vuelco
    prov_summaries: Dict[str, dict] = {}
    for i, c in enumerate(prov_codes):
        wc = prov_win_counts[c]
        ranked = sorted(wc.items(), key=lambda x: x[1], reverse=True)
        top_p, top_cnt = ranked[0]
        win_prob = round(top_cnt / n_draws * 100.0, 1)
        sec_p = ranked[1][0] if len(ranked) > 1 else None
        shares_map = {parties[j]: round(float(base_sh[i, j]), 2) for j in range(n_p) if base_sh[i, j] >= 0.2}
        seats_map = {
            p: {
                "p50": int(np.percentile(prov_seat_samples[c][p], 50)),
                "p5": int(np.percentile(prov_seat_samples[c][p], 5)),
                "p95": int(np.percentile(prov_seat_samples[c][p], 95)),
            }
            for p in parties
            if max(prov_seat_samples[c][p]) > 0
        }
        prov_summaries[c] = {
            "winner": top_p,
            "runner_up": sec_p,
            "win_prob": win_prob,
            "uncertainty": round(100.0 - win_prob, 1),
            "shares": shares_map,
            "seats": seats_map,
        }

    return {
        "n_draws": n_draws,
        "party_summaries": party_summaries,
        "probabilities": {
            "pp_alone": round(float((s_pp >= 176).mean() * 100.0), 1),
            "pp_vox": round(float((pp_vox >= 176).mean() * 100.0), 1),
            "pp_vox_salf": round(float(((pp_vox + s_salf) >= 176).mean() * 100.0), 1),
            "left_simple": round(float(((s_psoe + s_sum + s_pod) >= 176).mean() * 100.0), 1),
            "pluri_no_junts": round(float((pluri_no_junts >= 176).mean() * 100.0), 1),
            "pluri_with_junts": round(float((pluri_with_junts >= 176).mean() * 100.0), 1),
            "pp_first": round(float((s_pp > s_psoe).mean() * 100.0), 1),
            "psoe_first": round(float((s_psoe > s_pp).mean() * 100.0), 1),
        },
        "blocks": {
            "pp_vox": make_hist(pp_vox),
            "pluri": make_hist(pluri_no_junts),
        },
        "provinces": prov_summaries,
    }
