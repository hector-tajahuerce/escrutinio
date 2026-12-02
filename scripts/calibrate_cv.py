"""Calibra el módulo de Les Corts Valencianes (`web/data/cv_corts.json`) con datos reales:
  - Backtesting OOS real 2015->2019 y 2019->2023 sobre los 542 municipios oficiales (Argos GVA)
  - House effects empíricos por encuestadora sobre las encuestas autonómicas CV (2023–2026)
  - Índice de las 34 comarcas valencianas (censo y voto 2023) para choques territoriales (p.ej. Horta Sud)
"""

from __future__ import annotations

import json
import math
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Dict, List

import sys
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine" / "src"))
from escrutinio_engine.apportionment import OFFICIAL_SEATS_CV_CORTS, allocate_les_corts

CV_PATH = ROOT / "web" / "data" / "cv_corts.json"


def compute_cv_oos_backtest(cv: Dict[str, object]) -> Dict[str, object]:
    """Backtesting OOS real 2015->2019 y 2019->2023 usando los resultados provinciales oficiales."""
    folds = []
    for prev_yr, tgt_yr in (("2015", "2019"), ("2019", "2023")):
        p_prev = cv["elections"][prev_yr]["provinces"]
        p_tgt = cv["elections"][tgt_yr]["provinces"]
        reg_tgt = cv["elections"][tgt_yr]["regional_shares"]
        actual_seats = cv["elections"][tgt_yr]["seats"]

        # Proyección out-of-sample por swing proporcional desde la elección previa al nivel autonómico real
        parties = [p for p in ("PP", "PSOE", "COMPROMIS", "VOX", "PODEMOS", "CS") if reg_tgt.get(p, 0) > 0]
        total_val_tgt = sum(p_tgt[c]["val"] for c in OFFICIAL_SEATS_CV_CORTS)

        nat_prev = {
            p: sum(p_prev[c]["v"].get(p, 0) for c in OFFICIAL_SEATS_CV_CORTS)
            for p in parties
        }
        proj_votes: Dict[str, Dict[str, float]] = {}
        prov_errors: List[float] = []

        for c in OFFICIAL_SEATS_CV_CORTS:
            pv = {}
            for p in parties:
                # Si un partido no existía en prev_yr (p.ej. VOX en 2015 -> usar PP como proxy espacial)
                base_c = p_prev[c]["v"].get(p, 0)
                base_n = nat_prev[p]
                if base_n <= 0:
                    base_c = p_prev[c]["v"].get("PP", 1)
                    base_n = max(1, nat_prev.get("PP", 1))
                pred_v = (reg_tgt[p] / 100.0) * total_val_tgt * (base_c / base_n)
                pv[p] = pred_v
                pred_sh = (pred_v / max(1, p_tgt[c]["val"])) * 100.0
                real_sh = (p_tgt[c]["v"].get(p, 0) / max(1, p_tgt[c]["val"])) * 100.0
                prov_errors.append(abs(pred_sh - real_sh))
            proj_votes[c] = pv

        alloc = allocate_les_corts(proj_votes, {c: p_tgt[c]["val"] for c in OFFICIAL_SEATS_CV_CORTS}, threshold_pct=5.0)
        pred_seats = alloc["totals"]
        all_p = set(actual_seats) | set(pred_seats)
        seat_abs = [abs(pred_seats.get(p, 0) - actual_seats.get(p, 0)) for p in all_p]
        folds.append({
            "train": prev_yr,
            "test": tgt_yr,
            "province_mae_pp": round(sum(prov_errors) / max(1, len(prov_errors)), 2),
            "seat_mae": round(sum(seat_abs) / max(1, len(seat_abs)), 2),
            "seat_misallocated": int(sum(seat_abs) // 2),
            "actual_seats": actual_seats,
            "pred_seats": pred_seats,
        })

    avg_mae = round(sum(f["province_mae_pp"] for f in folds) / len(folds), 2)
    avg_seat_mae = round(sum(f["seat_mae"] for f in folds) / len(folds), 2)
    return {
        "province_mae_pp": avg_mae,
        "seat_mae": avg_seat_mae,
        "folds": folds,
    }


def compute_cv_house_effects(polls: List[Dict[str, object]]) -> Dict[str, Dict[str, float]]:
    """Calcula sesgo relativo por casa encuestadora respecto al consenso móvil de 90 días."""
    parties = ("PP", "PSOE", "COMPROMIS", "VOX", "PODEMOS")
    firm_diffs: Dict[str, Dict[str, List[float]]] = defaultdict(lambda: defaultdict(list))

    parsed = [(datetime.strptime(p["date"], "%Y-%m-%d"), p) for p in polls]
    for dt_i, pl_i in parsed:
        # Vecindad de encuestas en +-75 días de otras casas
        neighbors = [pl_j for dt_j, pl_j in parsed if abs((dt_i - dt_j).days) <= 75 and pl_j["firm"] != pl_i["firm"]]
        if len(neighbors) < 2:
            continue
        for p in parties:
            vi = pl_i["v"].get(p)
            if vi is None:
                continue
            vals = [n["v"][p] for n in neighbors if p in n["v"]]
            if len(vals) >= 2:
                consensus = sum(vals) / len(vals)
                firm_diffs[pl_i["firm"]][p].append(vi - consensus)

    out: Dict[str, Dict[str, float]] = {}
    for firm, pmap in sorted(firm_diffs.items()):
        n_obs = max((len(v) for v in pmap.values()), default=0)
        if n_obs < 2:
            continue
        shrink = n_obs / (n_obs + 4.0)  # shrinkage empírico conservador
        entry: Dict[str, float] = {"n": n_obs}
        for p, diffs in pmap.items():
            entry[p] = round((sum(diffs) / len(diffs)) * shrink, 2)
        out[firm] = entry
    return out


def build_comarcas_index(cv: Dict[str, object]) -> List[Dict[str, object]]:
    """Agrega los 542 municipios oficiales en sus 34 comarcas (censo, válidos y votos 2023)."""
    by_k: Dict[str, Dict[str, object]] = {}
    for m in cv["municipalities"]:
        k = (m.get("k") or "").strip()
        if not k:
            continue
        if k not in by_k:
            by_k[k] = {"name": k, "prov": m["p"], "n_mun": 0, "cens": 0, "val": 0, "v": defaultdict(int)}
        rec = by_k[k]
        rec["n_mun"] += 1
        rec["cens"] += m["e23"]["cens"]
        rec["val"] += m["e23"]["val"]
        for p, v in m["e23"]["v"].items():
            rec["v"][p] += v

    out = []
    for k, rec in sorted(by_k.items(), key=lambda x: -x[1]["cens"]):
        out.append({
            "name": rec["name"],
            "prov": rec["prov"],
            "n_mun": rec["n_mun"],
            "cens": rec["cens"],
            "val": rec["val"],
            "v": dict(sorted(rec["v"].items(), key=lambda x: -x[1])),
        })
    return out


def main() -> None:
    cv = json.loads(CV_PATH.read_text(encoding="utf-8"))
    cv["backtest"] = compute_cv_oos_backtest(cv)
    cv["house_effects"] = compute_cv_house_effects(cv["polls"])
    cv["comarcas"] = build_comarcas_index(cv)
    cv["meta"]["n_comarcas"] = len(cv["comarcas"])
    CV_PATH.write_text(json.dumps(cv, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(
        f"OK CV calibrado -> OOS MAE={cv['backtest']['province_mae_pp']} pp "
        f"(seat MAE={cv['backtest']['seat_mae']}) | "
        f"house_effects={len(cv['house_effects'])} casas | "
        f"comarcas={len(cv['comarcas'])}"
    )


if __name__ == "__main__":
    main()
