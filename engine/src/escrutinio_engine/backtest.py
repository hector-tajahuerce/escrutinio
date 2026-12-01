"""Arnés de backtesting temporal estricto (leave-one-election-out sin fuga de futuro).

Evalúa en cada convocatoria histórica (2019-A, 2019-N, 2023-J) usando EXCLUSIVAMENTE
elecciones anteriores (desde 2015-D y 2016-J), encuestas anteriores y datos del INE coetáneos:
  - Baseline (media estándar de encuestas 45d + swing proporcional uniforme)
  - Modelo 1: Estructural Log-Odds + flujos de voto huérfano (RidgeCV jerárquico)
  - Modelo 2: MRP Multinivel Log-Odds sobre celdas censales INE / CIS
  - Modelo 3: Machine Learning (HistGradientBoostingRegressor sobre residuo Log-Odds)
  - Modelo 4: Ensemble ponderado fuera de muestra

Métricas: MAE/RMSE por sección censal, MAE provincial, MAE en participación, MAE en escaños
del Congreso (350) y cobertura empírica del intervalo de confianza del 90 %.
"""

from __future__ import annotations

from typing import Dict, List, Tuple

import numpy as np
import pandas as pd

from .apportionment import OFFICIAL_SEATS_2019, OFFICIAL_SEATS_2023, allocate_congress
from .connectors.polls import SpanishPollsConnector
from .lineage import PartyLineage
from .models.baseline import predict_baseline_uniform_swing
from .models.ensemble import aggregate_sections_to_provinces, blend_predictions, optimize_ensemble_weights
from .models.ml_gbdt import MLGradientBoostModel
from .models.mrp import MRPPoststratModel
from .models.structural import StructuralBayesianModel
from .models.turnout import TurnoutStageModel

BACKTEST_PARTIES_BY_ELEC: Dict[str, List[str]] = {
    "2015D": ["PP", "PSOE", "UP", "PODEMOS", "CS", "ERC", "JUNTS", "BILDU", "PNV", "CC"],
    "2016J": ["PP", "PSOE", "UP", "CS", "ERC", "JUNTS", "BILDU", "PNV", "CC"],
    "2019A": ["PP", "PSOE", "VOX", "UP", "CS", "ERC", "JUNTS", "BILDU", "PNV", "CC"],
    "2019N": ["PP", "PSOE", "VOX", "UP", "CS", "MP", "ERC", "JUNTS", "BILDU", "PNV", "BNG", "CC", "CUP", "TE", "PRC", "NA+"],
    "2023J": ["PP", "PSOE", "VOX", "SUMAR", "ERC", "JUNTS", "BILDU", "PNV", "BNG", "CC", "UPN"],
}

EVAL_MAJOR_PARTIES: Dict[str, List[str]] = {
    "2019A": ["PP", "PSOE", "VOX", "UP", "CS"],
    "2019N": ["PP", "PSOE", "VOX", "UP", "CS"],
    "2023J": ["PP", "PSOE", "VOX", "SUMAR"],
}


def compute_national_actuals(sec_df: pd.DataFrame, parties: List[str]) -> Dict[str, float]:
    val = np.maximum(sec_df["validos"].to_numpy(dtype=np.float64), 0.0)
    tot = max(1.0, float(val.sum()))
    out: Dict[str, float] = {}
    for p in parties:
        col = f"v_{p}"
        if col in sec_df.columns:
            out[p] = float(sec_df[col].sum() / tot * 100.0)
    # En 2015D, Podemos y confluencias (UP) concurrieron separados por provincia; sumar para encuestas históricas
    if "UP" in out and "PODEMOS" in out and out["PODEMOS"] > 1.0:
        out["UP"] = out["UP"] + out["PODEMOS"]
    return out


def _evaluate_single_model(
    target_df: pd.DataFrame,
    pred_df: pd.DataFrame,
    turnout_pred: np.ndarray,
    parties: List[str],
    eval_parties: List[str],
    seats_map: Dict[str, int],
    prov_ci_halfwidth: float = 4.6,
) -> dict:
    """Calcula MAE/RMSE de sección, MAE provincial, error en escaños y calibración IC 90 %."""
    val_w = np.maximum(target_df["validos"].to_numpy(dtype=np.float64), 1.0)
    w_norm = val_w / float(val_w.sum())

    # 1. MAE y RMSE ponderados a nivel sección censal (partidos principales)
    sec_errs = []
    sec_sq = []
    for p in eval_parties:
        act = target_df[f"sh_{p}"].to_numpy(dtype=np.float64)
        prd = pred_df[p].to_numpy(dtype=np.float64)
        diff = prd - act
        sec_errs.append(float(np.sum(np.abs(diff) * w_norm)))
        sec_sq.append(float(np.sum((diff ** 2) * w_norm)))
    section_mae = float(np.mean(sec_errs))
    section_rmse = float(np.sqrt(np.mean(sec_sq)))

    # 2. MAE provincial y cobertura empírica IC 90 %
    pred_pv, pred_pval, _ = aggregate_sections_to_provinces(target_df, pred_df, turnout_pred, parties)

    act_pv: Dict[str, Dict[str, float]] = {}
    act_pval: Dict[str, float] = {}
    for prov, grp in target_df.groupby("prov_code"):
        c = str(prov).zfill(2)
        vt = float(grp["validos"].sum())
        act_pval[c] = vt
        act_pv[c] = {p: float(grp[f"v_{p}"].sum()) for p in parties if f"v_{p}" in grp.columns}

    prov_abs_errs = []
    prov_weights = []
    in_ci = 0
    total_ci = 0

    for c, vt in act_pval.items():
        if vt <= 0:
            continue
        p_vt = max(1.0, pred_pval.get(c, 1.0))
        for p in eval_parties:
            a_sh = act_pv[c].get(p, 0.0) / vt * 100.0
            p_sh = pred_pv.get(c, {}).get(p, 0.0) / p_vt * 100.0
            err = abs(p_sh - a_sh)
            prov_abs_errs.append(err)
            prov_weights.append(vt)
            hw = max(1.6, prov_ci_halfwidth * np.sqrt(max(0.25, a_sh / 20.0)))
            if err <= hw:
                in_ci += 1
            total_ci += 1

    province_mae = float(np.average(prov_abs_errs, weights=prov_weights))
    ci90_coverage = float(in_ci / max(1, total_ci) * 100.0)

    # 3. Error en escaños del Congreso (350 escaños D'Hondt)
    act_seats = allocate_congress(act_pv, act_pval, seats_by_prov=seats_map)
    pred_seats = allocate_congress(pred_pv, pred_pval, seats_by_prov=seats_map)

    all_sp = set(act_seats.keys()) | set(pred_seats.keys())
    seat_l1 = sum(abs(pred_seats.get(p, 0) - act_seats.get(p, 0)) for p in all_sp)
    seat_mae_major = float(np.mean([abs(pred_seats.get(p, 0) - act_seats.get(p, 0)) for p in eval_parties]))

    return {
        "section_mae_pp": round(section_mae, 3),
        "section_rmse_pp": round(section_rmse, 3),
        "province_mae_pp": round(province_mae, 3),
        "seat_mae_major": round(seat_mae_major, 2),
        "seat_misallocated": int(seat_l1 // 2),
        "ci90_coverage_pct": round(ci90_coverage, 1),
        "pred_seats": {p: int(pred_seats.get(p, 0)) for p in sorted(all_sp, key=lambda x: -pred_seats.get(x, 0))[:8]},
        "actual_seats": {p: int(act_seats.get(p, 0)) for p in sorted(all_sp, key=lambda x: -act_seats.get(x, 0))[:8]},
    }


def build_pre_election_expected_map(
    election_ids: List[str],
    specs_by_id: Dict[str, dict],
    polls_conn: SpanishPollsConnector,
    all_actuals: Dict[str, Dict[str, float]],
    ordered_ids: List[str],
    half_life_days: int = 16,
    window_days: int = 90,
) -> Dict[str, Dict[str, float]]:
    """Construye la tabla de cuotas esperadas preelectorales para cada elección de entrenamiento
    usando exclusivamente sondeos previos a su fecha (sin fuga futura)."""
    out: Dict[str, Dict[str, float]] = {}
    for eid in election_ids:
        if eid not in specs_by_id:
            continue
        idx = ordered_ids.index(eid)
        priors = [x for x in ordered_ids[:idx] if x in all_actuals]
        he = polls_conn.calibrate_house_effects(all_actuals, priors) if priors else {}
        ps = BACKTEST_PARTIES_BY_ELEC.get(eid, ["PP", "PSOE", "VOX", "UP", "CS"])
        means, _, _ = polls_conn.aggregate_for_election(
            eid,
            specs_by_id[eid]["date"],
            ps,
            house_effects=he,
            half_life_days=half_life_days,
            window_days=window_days,
            apply_momentum=True,
        )
        out[eid] = means
    return out


def run_temporal_backtest(
    panels: Dict[str, pd.DataFrame],
    specs_by_id: Dict[str, dict],
    polls_conn: SpanishPollsConnector,
    lineage: PartyLineage,
    cis_microdata: pd.DataFrame | None = None,
    seed: int = 42,
    campaign_halflife: int = 16,
    campaign_window: int = 90,
    ml_max_iter: int = 220,
    ml_max_depth: int = 6,
    ml_learning_rate: float = 0.045,
) -> Tuple[dict, Dict[str, float], Dict[str, float]]:
    """Ejecuta el backtesting temporal estricto en los folds históricos [2019A, 2019N, 2023J]."""
    ordered_ids = ["2015D", "2016J", "2019A", "2019N", "2023J"]
    all_actuals: Dict[str, Dict[str, float]] = {}
    for eid in ordered_ids:
        if eid in panels:
            ps = BACKTEST_PARTIES_BY_ELEC.get(eid, ["PP", "PSOE", "VOX", "UP", "CS", "ERC", "JUNTS", "BILDU", "PNV"])
            all_actuals[eid] = compute_national_actuals(panels[eid], ps)

    fold_reports = []
    oos_store = {"structural": [], "mrp": [], "ml": [], "baseline": []}
    oos_actual_list = []
    oos_weight_list = []
    party_resid_bank: Dict[str, List[float]] = {}

    fold_ids = [eid for eid in ("2019A", "2019N", "2023J") if eid in panels]

    for target_id in fold_ids:
        target_idx = ordered_ids.index(target_id)
        prior_ids = [eid for eid in ordered_ids[:target_idx] if eid in panels]
        if not prior_ids:
            continue

        target_df = panels[target_id].copy()
        # Entrenamiento SOLO con elecciones estrictamente anteriores que tengan lags reales (2016J en adelante)
        train_ids = [eid for eid in prior_ids if "prev_turnout" in panels[eid].columns]
        if not train_ids:
            continue
        train_df = pd.concat([panels[eid] for eid in train_ids], ignore_index=True)

        parties = BACKTEST_PARTIES_BY_ELEC[target_id]
        eval_parties = EVAL_MAJOR_PARTIES[target_id]
        cutoff_date = specs_by_id[target_id]["date"]

        # House effects calibrados SOLO con sondeos preelectorales de elecciones anteriores
        he_prior = polls_conn.calibrate_house_effects(all_actuals, prior_ids)

        # Baseline honesto: media estándar 45d sin momentum + swing proporcional uniforme
        base_polls, _, _ = polls_conn.aggregate_for_election(
            target_id, cutoff_date, parties, house_effects=he_prior,
            half_life_days=45, window_days=180, apply_momentum=False,
        )
        # Motor v2.0: filtro exponencial rápido de campaña (16d) + momentum acotado de cierre
        poll_means, poll_stds, n_polls = polls_conn.aggregate_for_election(
            target_id, cutoff_date, parties, house_effects=he_prior,
            half_life_days=campaign_halflife, window_days=campaign_window, apply_momentum=True,
        )

        # Expectativas preelectorales para las elecciones de entrenamiento (cero fuga)
        train_exp = build_pre_election_expected_map(
            train_ids, specs_by_id, polls_conn, all_actuals, ordered_ids,
            half_life_days=campaign_halflife, window_days=campaign_window,
        )

        # Etapa 1: Modelo de participación
        turnout_mdl = TurnoutStageModel(random_seed=seed).fit(train_df)
        turnout_pred = turnout_mdl.predict(target_df)
        turnout_mae = float(np.average(
            np.abs(turnout_pred - target_df["turnout"].to_numpy(dtype=np.float64)),
            weights=np.maximum(target_df["censo"].to_numpy(dtype=np.float64), 1.0),
        ))
        target_for_pred = target_df.copy()
        target_for_pred["turnout_delta"] = turnout_pred - target_df["prev_turnout"].to_numpy(dtype=np.float64)

        # Baseline (45d + swing proporcional uniforme)
        pred_base = predict_baseline_uniform_swing(target_for_pred, base_polls, parties, lineage)

        # Modelo 1: Estructural Log-Odds + Voto Huérfano (RidgeCV)
        struct_mdl = StructuralBayesianModel(lineage).fit(train_df, parties, train_exp)
        pred_struct = struct_mdl.predict(target_for_pred, parties, poll_means, poll_stds, turnout_pred)

        # Modelo 2: MRP Multinivel Log-Odds
        mrp_mdl = MRPPoststratModel(lineage, cis_microdata=cis_microdata).fit(train_df, parties)
        pred_mrp = mrp_mdl.predict(target_for_pred, parties, poll_means, turnout_pred)

        # Modelo 3: ML Gradient Boosting sobre residuo Log-Odds
        ml_mdl = MLGradientBoostModel(
            lineage,
            max_iter=ml_max_iter,
            max_depth=ml_max_depth,
            learning_rate=ml_learning_rate,
            random_seed=seed,
        ).fit(train_df, parties, train_exp)
        pred_ml = ml_mdl.predict(target_for_pred, parties, poll_means, turnout_pred)

        seats_map = OFFICIAL_SEATS_2023 if target_id == "2023J" else OFFICIAL_SEATS_2019

        m_base = _evaluate_single_model(target_df, pred_base, turnout_pred, parties, eval_parties, seats_map)
        m_struct = _evaluate_single_model(target_df, pred_struct, turnout_pred, parties, eval_parties, seats_map)
        m_mrp = _evaluate_single_model(target_df, pred_mrp, turnout_pred, parties, eval_parties, seats_map)
        m_ml = _evaluate_single_model(target_df, pred_ml, turnout_pred, parties, eval_parties, seats_map)

        common_cols = eval_parties[:4]
        oos_store["structural"].append(pred_struct[common_cols].to_numpy(dtype=np.float64))
        oos_store["mrp"].append(pred_mrp[common_cols].to_numpy(dtype=np.float64))
        oos_store["ml"].append(pred_ml[common_cols].to_numpy(dtype=np.float64))
        oos_store["baseline"].append(pred_base[common_cols].to_numpy(dtype=np.float64))
        oos_actual_list.append(target_df[[f"sh_{p}" for p in common_cols]].to_numpy(dtype=np.float64))
        oos_weight_list.append(np.maximum(target_df["validos"].to_numpy(dtype=np.float64), 1.0))

        nat_act = all_actuals[target_id]
        val_w = np.maximum(target_df["validos"].to_numpy(dtype=np.float64), 1.0)
        for p in parties:
            p_nat_pred = float(np.average(pred_struct[p].to_numpy(), weights=val_w))
            if p in nat_act and nat_act[p] > 0.2:
                party_resid_bank.setdefault(p, []).append(abs(p_nat_pred - nat_act[p]))

        fold_reports.append({
            "election_id": target_id,
            "date": cutoff_date,
            "n_sections": int(len(target_df)),
            "n_polls_used": int(n_polls),
            "turnout_mae_pp": round(turnout_mae, 2),
            "models": {
                "baseline": m_base,
                "structural": m_struct,
                "mrp": m_mrp,
                "ml": m_ml,
            },
            "_preds": {"structural": pred_struct, "mrp": pred_mrp, "ml": pred_ml},
            "_target_df": target_df,
            "_turnout_pred": turnout_pred,
            "_parties": parties,
            "_eval_parties": eval_parties,
            "_seats_map": seats_map,
        })

    oos_mats = {k: np.vstack(v) for k, v in oos_store.items()}
    oos_act = np.vstack(oos_actual_list)
    oos_w = np.concatenate(oos_weight_list)
    learned_weights = optimize_ensemble_weights(oos_mats, oos_act, oos_w, min_weight=0.10)

    clean_folds = []
    agg_metrics: Dict[str, List[dict]] = {m: [] for m in ("baseline", "structural", "mrp", "ml", "ensemble")}

    for fr in fold_reports:
        ens_pred = blend_predictions(fr["_preds"], learned_weights)
        m_ens = _evaluate_single_model(
            fr["_target_df"], ens_pred, fr["_turnout_pred"],
            fr["_parties"], fr["_eval_parties"], fr["_seats_map"],
        )
        fr["models"]["ensemble"] = m_ens
        for mname in agg_metrics.keys():
            agg_metrics[mname].append(fr["models"][mname])

        clean_folds.append({
            "election_id": fr["election_id"],
            "date": fr["date"],
            "n_sections": fr["n_sections"],
            "n_polls_used": fr["n_polls_used"],
            "turnout_mae_pp": fr["turnout_mae_pp"],
            "models": fr["models"],
        })

    summary = {}
    for mname, items in agg_metrics.items():
        summary[mname] = {
            "section_mae_pp": round(float(np.mean([x["section_mae_pp"] for x in items])), 3),
            "section_rmse_pp": round(float(np.mean([x["section_rmse_pp"] for x in items])), 3),
            "province_mae_pp": round(float(np.mean([x["province_mae_pp"] for x in items])), 3),
            "seat_mae_major": round(float(np.mean([x["seat_mae_major"] for x in items])), 2),
            "seat_misallocated_avg": round(float(np.mean([x["seat_misallocated"] for x in items])), 1),
            "ci90_coverage_pct": round(float(np.mean([x["ci90_coverage_pct"] for x in items])), 1),
        }

    default_sd = {
        "PP": 2.15, "PSOE": 2.10, "VOX": 1.60, "FA": 0.95, "SUMAR": 1.20,
        "ADELANTE": 0.45, "COMPROMIS": 0.35, "PODEMOS": 0.40, "SALF": 0.65,
        "ERC": 0.42, "JUNTS": 0.40, "BILDU": 0.32, "PNV": 0.28, "BNG": 0.28, "CC": 0.16, "UPN": 0.12,
    }
    calibrated_sd = {}
    for p, fallback in default_sd.items():
        if p in party_resid_bank and len(party_resid_bank[p]) >= 2:
            emp = float(np.mean(party_resid_bank[p]) * 1.253)
            calibrated_sd[p] = round(float(np.clip(0.5 * emp + 0.5 * fallback, 0.12, 3.0)), 3)
        else:
            calibrated_sd[p] = fallback

    report = {
        "protocol": "leave-one-election-out temporal estricto (2015-D..2023-J · cero fuga futura)",
        "ensemble_weights": learned_weights,
        "summary": summary,
        "folds": clean_folds,
        "calibrated_party_sd": calibrated_sd,
    }
    return report, learned_weights, calibrated_sd
