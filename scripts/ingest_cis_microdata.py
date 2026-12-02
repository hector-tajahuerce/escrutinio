"""Ingesta reproducible de microdatos oficiales del CIS (`engine/data/raw/cis/*.sav|*.csv`).

No commitea ficheros individuales brutos: genera una tabla ligera de celdas postestratificadas
(`engine/data/processed/cis_poststrat_summary.json`) y valida compatibilidad directa con
`CISMicrodataConnector` del motor MRP.
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "engine" / "src"))

from escrutinio_engine.connectors.cis_mrp import CISMicrodataConnector
from escrutinio_engine.lineage import PartyLineage


def main() -> None:
    cis_dir = ROOT / "engine" / "data" / "raw" / "cis"
    out_json = ROOT / "engine" / "data" / "processed" / "cis_poststrat_summary.json"

    lineage = PartyLineage.from_yaml(ROOT / "engine" / "config" / "lineage.yaml")
    conn = CISMicrodataConnector(cis_dir=cis_dir, lineage=lineage)
    df, meta = conn.load_microdata()

    summary = {
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "mode": meta["mode"],
        "files": meta["files"],
        "n_respondents": meta["n_respondents"],
        "note": meta["note"],
        "cells": [],
    }

    if df is not None and len(df) > 0:
        grouped = (
            df.groupby(["age_band", "edu_band", "habitat_band", "party"], observed=False)
            .size()
            .reset_index(name="n")
        )
        totals = grouped.groupby(["age_band", "edu_band", "habitat_band"])["n"].transform("sum")
        grouped["share_pct"] = (grouped["n"] / totals * 100.0).round(2)
        summary["cells"] = grouped.to_dict(orient="records")
        print(f"[CIS] {meta['n_respondents']} entrevistas agregadas en {len(summary['cells'])} celdas MRP.")
    else:
        print(f"[CIS] {meta['note']}")

    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"OK -> {out_json.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
