"""Evaluación prospectiva estricta fuera de muestra sobre las generales del 29-N 2026.

Compara el escrutinio real por provincia del 29-N 2026 (52 provincias, 350 escaños) contra:
  1. El pronóstico ciego congelado en julio de 2025 (16 meses antes, 0 datos de 2026).
  2. La proyección con las medias de encuestas pre-veda de noviembre de 2026 sobre la
     geografía aprendida por el Ensemble (2016–2023) frente al baseline crudo del 23-J.
"""

from __future__ import annotations

import json
import re
import unicodedata
from pathlib import Path
from typing import Dict

import numpy as np

from .apportionment import dhondt_district

# Medias pre-veda publicadas antes del 23-nov-2026 (El País / Demócrata / RTVE)
PREVEDA_NOV26_POLLS: Dict[str, float] = {
    "PP": 31.6,
    "PSOE": 29.0,
    "VOX": 18.0,
    "IZQ_ALT": 9.0,
    "ERC": 2.6,
    "BILDU": 1.5,
    "JUNTS": 1.3,
    "PNV": 0.85,
    "BNG": 0.9,
    "CC": 0.45,
    "SALF": 1.8,
}

PROV_ALIASES: Dict[str, str] = {
    "alava": "01", "araba": "01", "alacant": "03", "alicante": "03", "avila": "05",
    "illesbalears": "07", "baleares": "07", "castello": "12", "castellon": "12",
    "acoruna": "15", "lacoruna": "15", "girona": "17", "gerona": "17",
    "gipuzkoa": "20", "guipuzcoa": "20", "lleida": "25", "lerida": "25",
    "larioja": "26", "rioja": "26", "navarra": "31", "ourense": "32", "orense": "32",
    "asturias": "33", "laspalmas": "35", "santacruzdetenerife": "38", "cantabria": "39",
    "valencia": "46", "bizkaia": "48", "vizcaya": "48", "ceuta": "51", "melilla": "52",
}


def _norm(s: str) -> str:
    clean = unicodedata.normalize("NFD", str(s)).encode("ascii", "ignore").decode("ascii").lower()
    return re.sub(r"[^a-z]+", "", clean)


def _agg_29n_votes(vdict: Dict[str, int]) -> Dict[str, int]:
    return {
        "PP+UPN": int(vdict.get("PP", 0) + vdict.get("UPN", 0)),
        "PSOE": int(vdict.get("PSOE", 0)),
        "VOX": int(vdict.get("VOX", 0)),
        "IZQ_ALT": int(vdict.get("FA", 0) + vdict.get("ADELANTE", 0) + vdict.get("COMPROMIS", 0) + vdict.get("PODEMOS", 0)),
        "ERC": int(vdict.get("ERC", 0)),
        "JUNTS": int(vdict.get("JUNTS", 0)),
        "BILDU": int(vdict.get("BILDU", 0)),
        "PNV": int(vdict.get("PNV", 0)),
        "BNG": int(vdict.get("BNG", 0)),
        "CC": int(vdict.get("CC", 0)),
        "SALF": int(vdict.get("SALF", 0)),
    }


def evaluate_29n_out_of_sample(
    bundle_path: Path,
    elections_path: Path,
    results_29n_path: Path,
    write_into_bundle: bool = True,
    pre29n_provinces: Dict[str, dict] | None = None,
    pre29n_national: dict | None = None,
) -> dict:
    """Ejecuta la validación prospectiva real del 29-N 2026 (strictly pre-29N OOS sin fuga)
    y opcionalmente la guarda en `forecast_bundle.json`."""
    fb = json.loads(bundle_path.read_text(encoding="utf-8"))
    se = json.loads(elections_path.read_text(encoding="utf-8"))
    r29 = json.loads(results_29n_path.read_text(encoding="utf-8"))

    # Si el bundle en vivo ya está anclado al 29-N 2026, usar el pronóstico ciego pre-29N guardado o pasado por parámetro
    if pre29n_provinces is None and fb.get("meta", {}).get("base_election_id") == "2026N":
        existing_v29 = fb.get("backtest", {}).get("validation_29n")
        if existing_v29:
            return existing_v29

    eval_provs = pre29n_provinces if pre29n_provinces is not None else fb["provinces"]
    eval_nat = pre29n_national if pre29n_national is not None else fb["national"]

    code_by_name = dict(PROV_ALIASES)
    for p in se["provinces"]:
        code_by_name[_norm(p["name"])] = p["code"]
        for part in p["name"].split("/"):
            code_by_name[_norm(part)] = p["code"]

    actual29 = {}
    for pr in r29["provincias"]:
        parts = [pr["nombre"], pr["slug"]] + pr["nombre"].split("/")
        code = next((code_by_name[_norm(x)] for x in parts if _norm(x) in code_by_name), None)
        if not code:
            raise ValueError(f"Provincia no reconocida en 29-N: {pr['nombre']}")
        actual29[code] = pr

    tot_val = sum((p.get("validos") or sum(p["votos"].values())) for p in actual29.values())
    tot_vot = sum((p.get("votantes") or 0) for p in actual29.values() if p.get("censo"))
    tot_cen = sum((p.get("censo") or 0) for p in actual29.values() if p.get("censo"))
    turnout_real = round(tot_vot / max(1, tot_cen) * 100.0, 2)

    nat_v, nat_s = {}, {}
    for p in actual29.values():
        av = _agg_29n_votes(p["votos"])
        for k, v in av.items():
            nat_v[k] = nat_v.get(k, 0) + v
        es = p["escanos_oficiales"]
        nat_s["PP+UPN"] = nat_s.get("PP+UPN", 0) + es.get("PP", 0) + es.get("UPN", 0)
        nat_s["IZQ_ALT"] = nat_s.get("IZQ_ALT", 0) + es.get("FA", 0) + es.get("ADELANTE", 0) + es.get("COMPROMIS", 0)
        for k in ("PSOE", "VOX", "ERC", "JUNTS", "BILDU", "PNV", "BNG", "CC", "SALF"):
            nat_s[k] = nat_s.get(k, 0) + es.get(k, 0)

    # 1. Prueba ciega a 16 meses (Jul-2025)
    win_ok_blind = 0
    blind_errs, blind_ws = [], []
    for code, pr in actual29.items():
        av = _agg_29n_votes(pr["votos"])
        cand_r = {k: av["PP+UPN" if k == "PP" else k] for k in ("PP", "PSOE", "VOX", "ERC", "BILDU", "PNV", "JUNTS", "BNG", "CC")}
        w_real = max(cand_r, key=cand_r.get)
        w_pred = eval_provs[code]["winner"]
        if w_pred == "UPN":
            w_pred = "PP"
        if w_real == w_pred:
            win_ok_blind += 1

        vt = pr.get("validos") or sum(pr["votos"].values())
        ps = eval_provs[code]["shares"]
        for rk, pv in (
            ("PP+UPN", ps.get("PP", 0) + ps.get("UPN", 0)),
            ("PSOE", ps.get("PSOE", 0)),
            ("VOX", ps.get("VOX", 0)),
            ("IZQ_ALT", ps.get("FA", 0) + ps.get("ADELANTE", 0) + ps.get("COMPROMIS", 0) + ps.get("SUMAR", 0) + ps.get("PODEMOS", 0)),
        ):
            blind_errs.append(abs(pv - av[rk] / vt * 100.0))
            blind_ws.append(vt)

    # 2. Prueba con encuestas pre-veda Nov-2026 (Ensemble vs Baseline 23-J)
    parties = list(PREVEDA_NOV26_POLLS.keys())
    w_prov = {c: se["elections"]["2023J"][c]["val"] for c in actual29}
    tot_w = sum(w_prov.values())

    def project_nov26(geo_map: Dict[str, Dict[str, float]]) -> dict:
        nat_b = {p: sum(geo_map[c].get(p, 0.0) * w_prov[c] for c in actual29) / tot_w for p in parties}
        errs, ws = [], []
        wins = 0
        seats: Dict[str, int] = {}
        for c, pr in actual29.items():
            vt = pr.get("validos") or sum(pr["votos"].values())
            av = _agg_29n_votes(pr["votos"])
            sim = {p: geo_map[c].get(p, 0.0) * (PREVEDA_NOV26_POLLS[p] / max(0.05, nat_b[p])) for p in parties}
            for p in ("PP", "PSOE", "VOX", "IZQ_ALT"):
                rk = "PP+UPN" if p == "PP" else p
                errs.append(abs(sim[p] - av[rk] / vt * 100.0))
                ws.append(vt)
            cand_r = {k: av["PP+UPN" if k == "PP" else k] for k in ("PP", "PSOE", "VOX", "ERC", "BILDU", "PNV", "JUNTS", "BNG", "CC")}
            if max(cand_r, key=cand_r.get) == max(("PP", "PSOE", "VOX", "ERC", "BILDU", "PNV", "JUNTS", "BNG", "CC"), key=lambda k: sim[k]):
                wins += 1
            alloc = dhondt_district(sim, pr["escanos"], threshold_pct=3.0, valid_total=100.0)
            for p, s in alloc.items():
                seats[p] = seats.get(p, 0) + s

        real_cmp = {
            "PP": nat_s["PP+UPN"], "PSOE": nat_s["PSOE"], "VOX": nat_s["VOX"], "IZQ_ALT": nat_s["IZQ_ALT"],
            "ERC": nat_s["ERC"], "BILDU": nat_s["BILDU"], "JUNTS": nat_s["JUNTS"], "PNV": nat_s["PNV"],
            "BNG": nat_s["BNG"], "CC": nat_s["CC"],
        }
        return {
            "province_mae_pp": round(float(np.average(errs, weights=ws)), 2),
            "winner_hits": int(wins),
            "seat_mae_major": round(float(np.mean([abs(seats.get(p, 0) - real_cmp[p]) for p in ("PP", "PSOE", "VOX", "IZQ_ALT")])), 2),
            "seats": {p: int(seats.get(p, 0)) for p in real_cmp},
        }

    geo_ens = {
        c: {
            "PP": eval_provs[c]["shares"].get("PP", 0) + eval_provs[c]["shares"].get("UPN", 0),
            "PSOE": eval_provs[c]["shares"].get("PSOE", 0),
            "VOX": eval_provs[c]["shares"].get("VOX", 0),
            "IZQ_ALT": (
                eval_provs[c]["shares"].get("FA", 0)
                + eval_provs[c]["shares"].get("ADELANTE", 0)
                + eval_provs[c]["shares"].get("COMPROMIS", 0)
                + eval_provs[c]["shares"].get("SUMAR", 0)
                + eval_provs[c]["shares"].get("PODEMOS", 0)
            ),
            "ERC": eval_provs[c]["shares"].get("ERC", 0),
            "BILDU": eval_provs[c]["shares"].get("BILDU", 0),
            "JUNTS": eval_provs[c]["shares"].get("JUNTS", 0),
            "PNV": eval_provs[c]["shares"].get("PNV", 0),
            "BNG": eval_provs[c]["shares"].get("BNG", 0),
            "CC": eval_provs[c]["shares"].get("CC", 0),
            "SALF": eval_provs[c]["shares"].get("SALF", 0),
        }
        for c in actual29
    }
    geo_base = {
        c: {
            "PP": (se["elections"]["2023J"][c]["v"].get("PP", 0) + se["elections"]["2023J"][c]["v"].get("UPN", 0)) / max(1, se["elections"]["2023J"][c]["val"]) * 100.0,
            "PSOE": se["elections"]["2023J"][c]["v"].get("PSOE", 0) / max(1, se["elections"]["2023J"][c]["val"]) * 100.0,
            "VOX": se["elections"]["2023J"][c]["v"].get("VOX", 0) / max(1, se["elections"]["2023J"][c]["val"]) * 100.0,
            "IZQ_ALT": se["elections"]["2023J"][c]["v"].get("SUMAR", 0) / max(1, se["elections"]["2023J"][c]["val"]) * 100.0,
            "ERC": se["elections"]["2023J"][c]["v"].get("ERC", 0) / max(1, se["elections"]["2023J"][c]["val"]) * 100.0,
            "BILDU": se["elections"]["2023J"][c]["v"].get("BILDU", 0) / max(1, se["elections"]["2023J"][c]["val"]) * 100.0,
            "JUNTS": se["elections"]["2023J"][c]["v"].get("JUNTS", 0) / max(1, se["elections"]["2023J"][c]["val"]) * 100.0,
            "PNV": se["elections"]["2023J"][c]["v"].get("PNV", 0) / max(1, se["elections"]["2023J"][c]["val"]) * 100.0,
            "BNG": se["elections"]["2023J"][c]["v"].get("BNG", 0) / max(1, se["elections"]["2023J"][c]["val"]) * 100.0,
            "CC": se["elections"]["2023J"][c]["v"].get("CC", 0) / max(1, se["elections"]["2023J"][c]["val"]) * 100.0,
            "SALF": se["elections"]["2023J"][c]["v"].get("VOX", 0) / max(1, se["elections"]["2023J"][c]["val"]) * 100.0,
        }
        for c in actual29
    }

    nov_base = project_nov26(geo_base)
    nov_ens = project_nov26(geo_ens)

    pred_nat = {p["party"]: p for p in eval_nat["parties"]}
    rows = []
    for label, rk, pkeys, nov_key in (
        ("PP (+UPN)", "PP+UPN", ["PP", "UPN"], "PP"),
        ("PSOE", "PSOE", ["PSOE"], "PSOE"),
        ("VOX", "VOX", ["VOX"], "VOX"),
        ("Espacio Izq. Alt.", "IZQ_ALT", ["FA", "ADELANTE", "COMPROMIS", "SUMAR", "PODEMOS"], "IZQ_ALT"),
        ("ERC", "ERC", ["ERC"], "ERC"),
        ("EH Bildu", "BILDU", ["BILDU"], "BILDU"),
        ("Junts", "JUNTS", ["JUNTS"], "JUNTS"),
        ("EAJ-PNV", "PNV", ["PNV"], "PNV"),
        ("BNG", "BNG", ["BNG"], "BNG"),
        ("CC", "CC", ["CC"], "CC"),
    ):
        real_pct = round(nat_v[rk] / tot_val * 100.0, 2)
        real_esc = int(nat_s[rk])
        jul_pct = round(sum(pred_nat[k]["vote_mean"] for k in pkeys if k in pred_nat), 1)
        jul_v5 = round(sum(pred_nat[k]["vote_p5"] for k in pkeys if k in pred_nat), 1)
        jul_v95 = round(sum(pred_nat[k]["vote_p95"] for k in pkeys if k in pred_nat), 1)
        jul_esc = int(sum(pred_nat[k]["seats_p50"] for k in pkeys if k in pred_nat))
        jul_s5 = int(sum(pred_nat[k]["seats_p5"] for k in pkeys if k in pred_nat))
        jul_s95 = int(sum(pred_nat[k]["seats_p95"] for k in pkeys if k in pred_nat))
        rows.append({
            "label": label,
            "code": pkeys[0],
            "real_pct": real_pct,
            "real_seats": real_esc,
            "jul25_pct": jul_pct,
            "jul25_vote_ci": [jul_v5, jul_v95],
            "jul25_seats": jul_esc,
            "jul25_seats_ci": [jul_s5, jul_s95],
            "in_vote_ci90": jul_v5 <= real_pct <= jul_v95,
            "nov26_ens_seats": nov_ens["seats"].get(nov_key, 0),
            "nov26_base_seats": nov_base["seats"].get(nov_key, 0),
        })

    real_ppvox = nat_s["PP+UPN"] + nat_s["VOX"]
    real_pluri = nat_s["PSOE"] + nat_s["IZQ_ALT"] + nat_s["ERC"] + nat_s["BILDU"] + nat_s["PNV"] + nat_s["BNG"]

    validation_29n = {
        "election_date": "2026-11-29",
        "source": "Ministerio del Interior (escrutinio provisional 99,99 % vía simulador-29n)",
        "turnout_real_pct": turnout_real,
        "turnout_jul25_pct": eval_nat["turnout_mean"],
        "blocks_real": {"pp_vox": int(real_ppvox), "pluri_no_junts": int(real_pluri)},
        "blocks_jul25": {
            "pp_vox": eval_nat["blocks"]["pp_vox"]["p50"],
            "pluri_no_junts": eval_nat["blocks"]["pluri"]["p50"],
        },
        "blind_jul25": {
            "winner_hits": int(win_ok_blind),
            "winner_total": 52,
            "province_mae_pp": round(float(np.average(blind_errs, weights=blind_ws)), 2),
        },
        "preveda_nov26": {
            "ensemble": nov_ens,
            "baseline": nov_base,
        },
        "rows": rows,
    }

    if write_into_bundle:
        fb["backtest"]["validation_29n"] = validation_29n
        bundle_path.write_text(json.dumps(fb, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    return validation_29n
