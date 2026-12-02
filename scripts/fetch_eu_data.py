"""Construye el dataset oficial del Parlamento Europeo para España (`web/data/eu_parliament.json`).

Circunscripción única estatal · 61 escaños (2024+) · barrera legal 0 % · fórmula D'Hondt.
Incluye resultados oficiales verificados de 9-J 2024 y 26-M 2019 (Ministerio del Interior / BOE),
mapeo a grupos parlamentarios de Bruselas (EPP, S&D, PfE, Greens/EFA, The Left, Renew, NI)
y proyección actual coherente con el agregado de encuestas españolas (`web/data/spain_polls.json`).
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine" / "src"))
from escrutinio_engine.apportionment import dhondt_district

OUT_JSON = ROOT / "web" / "data" / "eu_parliament.json"

# Resultados oficiales BOE / Ministerio del Interior · Elecciones Europeas 9 de junio de 2024 (61 escaños)
EU_2024_OFFICIAL = {
    "date": "2024-06-09",
    "total_seats": 61,
    "turnout_pct": 46.39,
    "valid_votes": 17565722,
    "votes": {
        "PP": 5997875,
        "PSOE": 5290945,
        "VOX": 1688255,
        "AHORA_REP": 856500,   # ERC + EH Bildu + BNG + Ara Més
        "SUMAR": 818015,
        "SALF": 803545,
        "PODEMOS": 578007,
        "JUNTS": 443275,
        "CEUS": 284888,        # PNV + CC + Geroa Bai
    },
}

# Resultados oficiales BOE · Elecciones Europeas 26 de mayo de 2019 (59 escaños tras Brexit)
EU_2019_OFFICIAL = {
    "date": "2019-05-26",
    "total_seats": 59,
    "turnout_pct": 60.73,
    "valid_votes": 22426066,
    "votes": {
        "PSOE": 7369789,
        "PP": 4519205,
        "CS": 2731825,
        "UP": 2258857,
        "VOX": 1393684,
        "AHORA_REP": 1252139,
        "JUNTS": 1018435,
        "CEUS": 633090,
    },
}

EU_GROUPS: Dict[str, Dict[str, str]] = {
    "PP":        {"group": "EPP",        "label": "EPP (Popular Europeo)",    "color": "#3b8eea"},
    "PSOE":      {"group": "S&D",        "label": "S&D (Socialistas)",        "color": "#e0484d"},
    "VOX":       {"group": "PfE",        "label": "PfE (Patriotas Europa)",   "color": "#6cb83e"},
    "SUMAR":     {"group": "Greens/Left","label": "Verdes / Izquierda",       "color": "#e04684"},
    "FA":        {"group": "Greens/Left","label": "Verdes / Izquierda",       "color": "#e04684"},
    "PODEMOS":   {"group": "The Left",   "label": "The Left (GUE/NGL)",       "color": "#9a6be0"},
    "AHORA_REP": {"group": "Greens/Left","label": "Verdes / Izquierda",       "color": "#eab22c"},
    "SALF":      {"group": "NI",         "label": "No Inscritos",             "color": "#b88d5c"},
    "JUNTS":     {"group": "NI",         "label": "No Inscritos",             "color": "#26b5c2"},
    "CEUS":      {"group": "Renew",      "label": "Renew Europe",             "color": "#3aa860"},
}


def main() -> None:
    # Verificar 61 escaños exactos del 9-J 2024
    s24 = dhondt_district(EU_2024_OFFICIAL["votes"], seats=61, threshold_pct=0.0, valid_total=EU_2024_OFFICIAL["valid_votes"])
    expected_24 = {"PP": 22, "PSOE": 20, "VOX": 6, "AHORA_REP": 3, "SUMAR": 3, "SALF": 3, "PODEMOS": 2, "JUNTS": 1, "CEUS": 1}
    assert s24 == expected_24, f"Desajuste oficial 9-J 2024: {s24} != {expected_24}"

    # Construir proyección actual a partir del pronóstico nacional + coaliciones europeas habituales
    bundle = json.loads((ROOT / "web" / "data" / "forecast_bundle.json").read_text(encoding="utf-8"))
    nat = {p["party"]: p["vote_mean"] for p in bundle["national"]["parties"]}

    # En Europeas España vota en coaliciones técnicas (Ahora Repúblicas = ERC+BILDU+BNG; CEUS = PNV+CC; SALF con prima europea)
    shares_now = {
        "PP": round(nat.get("PP", 32.0), 2),
        "PSOE": round(nat.get("PSOE", 28.5), 2),
        "VOX": round(nat.get("VOX", 15.9), 2),
        "SUMAR": round(nat.get("FA", 5.0) + nat.get("COMPROMIS", 1.4) + nat.get("ADELANTE", 1.9), 2),
        "AHORA_REP": round(nat.get("ERC", 2.95) + nat.get("BILDU", 1.78) + nat.get("BNG", 1.01), 2),
        "SALF": round(max(nat.get("SALF", 1.62) * 1.45, 2.3), 2),
        "PODEMOS": round(max(nat.get("PODEMOS", 1.1) * 1.4, 1.8), 2),
        "JUNTS": round(nat.get("JUNTS", 1.49), 2),
        "CEUS": round(nat.get("PNV", 0.89) + nat.get("CC", 0.45), 2),
    }

    seats_now = dhondt_district(shares_now, seats=61, threshold_pct=0.0, valid_total=100.0)
    assert sum(seats_now.values()) == 61

    # Agrupar por grupos del Parlamento Europeo
    by_group: Dict[str, int] = {}
    for p, s in seats_now.items():
        g = EU_GROUPS.get(p, {"group": "NI"})["group"]
        by_group[g] = by_group.get(g, 0) + s

    payload = {
        "meta": {
            "scope": "eu_parliament",
            "title": "Parlamento Europeo · España",
            "total_seats": 61,
            "threshold_pct": 0.0,
            "district": "Circunscripción única estatal",
            "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "source": "BOE / Ministerio del Interior (9-J 2024, 26-M 2019) + proyección encuestas",
        },
        "eu_groups": EU_GROUPS,
        "forecast": {
            "shares": shares_now,
            "seats": seats_now,
            "by_group": dict(sorted(by_group.items(), key=lambda x: -x[1])),
        },
        "elections": {
            "2024E": {**EU_2024_OFFICIAL, "seats": s24},
            "2019E": {
                **EU_2019_OFFICIAL,
                "seats": dhondt_district(EU_2019_OFFICIAL["votes"], seats=59, threshold_pct=0.0, valid_total=EU_2019_OFFICIAL["valid_votes"]),
            },
        },
    }

    OUT_JSON.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"OK -> {OUT_JSON.relative_to(ROOT)} | 9-J 2024={s24} | Proyección 61 esc={seats_now} | Grupos UE={by_group}")


if __name__ == "__main__":
    main()
