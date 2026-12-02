"""Ingesta reproducible de capas municipales oficiales SEPE (paro registrado) y MIVAU/MITMA (alquiler €/m²).

Genera los CSV exactos consumidos por `engine/src/escrutinio_engine/connectors/ine_strata.py`:
  - engine/data/raw/sepe_paro_municipal.csv       (columnas: mun_code,sepe_unemp_rate)
  - engine/data/raw/mitma_vivienda_municipal.csv  (columnas: mun_code,mitma_rent_m2)

Uso:
  python scripts/ingest_sepe_mitma.py --sepe-src <csv_sepe_oficial> --mitma-src <csv_mitma_oficial>
  python scripts/ingest_sepe_mitma.py --fetch-sepe   # intenta descarga oficial desde datosabiertos.sepe.es
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import re
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "engine" / "data" / "raw"
STATUS_JSON = ROOT / "engine" / "data" / "processed" / "optional_layers_status.json"
USER_AGENT = "EscrutinioBot/3.0 (https://github.com/hector-tajahuerce/escrutinio-espana)"


def _read_csv_flexible(path: Path) -> List[Dict[str, str]]:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "latin-1"):
        try:
            txt = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        txt = raw.decode("latin-1", errors="replace")

    lines = [ln for ln in txt.splitlines() if ln.strip()]
    # Saltar posibles cabeceras de metadatos del SEPE (primeras líneas sin separador)
    start_idx = 0
    for i, ln in enumerate(lines[:10]):
        if ln.count(";") >= 3 or ln.count(",") >= 3:
            start_idx = i
            break
    body = "\n".join(lines[start_idx:])
    delim = ";" if lines[start_idx].count(";") > lines[start_idx].count(",") else ","
    return list(csv.DictReader(io.StringIO(body), delimiter=delim))


def _to_float(val: str) -> Optional[float]:
    s = str(val or "").strip().replace(".", "").replace(",", ".") if "," in str(val or "") and "." in str(val or "") else str(val or "").strip().replace(",", ".")
    m = re.search(r"-?\d+(?:\.\d+)?", s)
    return float(m.group(0)) if m else None


def normalize_sepe(src: Path, out_csv: Path) -> Tuple[int, str]:
    """Normaliza CSV oficial de paro registrado municipal del SEPE a `mun_code,sepe_unemp_rate`."""
    rows = _read_csv_flexible(src)
    if not rows:
        raise ValueError(f"CSV SEPE vacío: {src}")

    headers = {h.lower().strip(): h for h in rows[0].keys() if h}
    mun_col = next((headers[k] for k in headers if any(t in k for t in ("codigo municipio", "cod_mun", "mun_code", "código municipio", "cmun"))), None)
    val_col = next((headers[k] for k in headers if any(t in k for t in ("tasa", "sepe_unemp_rate", "total paro registrado", "paro registrado"))), None)
    if not mun_col or not val_col:
        raise ValueError(f"Columnas SEPE no reconocidas en {src}: {list(headers.values())[:10]}")

    by_mun: Dict[str, float] = {}
    for r in rows:
        digits = re.sub(r"\D", "", str(r.get(mun_col, "")))
        if not digits or len(digits) > 5:
            continue
        mcode = digits.zfill(5)
        v = _to_float(r.get(val_col, ""))
        if v is not None and v >= 0:
            by_mun[mcode] = v

    out_csv.parent.mkdir(parents=True, exist_ok=True)
    with out_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["mun_code", "sepe_unemp_rate"])
        for mc in sorted(by_mun):
            w.writerow([mc, f"{by_mun[mc]:.4f}"])
    return len(by_mun), f"Normalizado {len(by_mun)} municipios desde {src.name} (col={val_col})"


def normalize_mitma(src: Path, out_csv: Path) -> Tuple[int, str]:
    """Normaliza CSV oficial del Índice de Referencia de Alquiler MIVAU/MITMA a `mun_code,mitma_rent_m2`."""
    rows = _read_csv_flexible(src)
    if not rows:
        raise ValueError(f"CSV MIVAU/MITMA vacío: {src}")

    headers = {h.lower().strip(): h for h in rows[0].keys() if h}
    mun_col = next((headers[k] for k in headers if any(t in k for t in ("cumun", "cod_mun", "mun_code", "codigo_municipio", "código municipio"))), None)
    rent_col = next((headers[k] for k in headers if any(t in k for t in ("mitma_rent_m2", "alqm2", "renta_m2", "mediana", "precio_m2"))), None)
    if not mun_col or not rent_col:
        raise ValueError(f"Columnas MIVAU no reconocidas en {src}: {list(headers.values())[:10]}")

    by_mun: Dict[str, float] = {}
    for r in rows:
        digits = re.sub(r"\D", "", str(r.get(mun_col, "")))
        if not digits or len(digits) > 5:
            continue
        mcode = digits.zfill(5)
        v = _to_float(r.get(rent_col, ""))
        if v is not None and 1.0 <= v <= 60.0:
            by_mun[mcode] = v

    out_csv.parent.mkdir(parents=True, exist_ok=True)
    with out_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["mun_code", "mitma_rent_m2"])
        for mc in sorted(by_mun):
            w.writerow([mc, f"{by_mun[mc]:.3f}"])
    return len(by_mun), f"Normalizado {len(by_mun)} municipios desde {src.name} (col={rent_col})"


def write_status(report: Dict[str, object]) -> None:
    STATUS_JSON.parent.mkdir(parents=True, exist_ok=True)
    STATUS_JSON.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser(description="Ingesta reproducible SEPE + MIVAU/MITMA para ESCRUTINIO")
    ap.add_argument("--sepe-src", type=Path, help="Ruta a CSV oficial de paro registrado municipal del SEPE")
    ap.add_argument("--mitma-src", type=Path, help="Ruta a CSV oficial de precios de alquiler MIVAU/MITMA")
    args = ap.parse_args()

    sepe_out = RAW_DIR / "sepe_paro_municipal.csv"
    mitma_out = RAW_DIR / "mitma_vivienda_municipal.csv"

    report: Dict[str, object] = {
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sepe": {"active": sepe_out.exists(), "path": str(sepe_out.relative_to(ROOT)), "n_municipalities": 0},
        "mitma": {"active": mitma_out.exists(), "path": str(mitma_out.relative_to(ROOT)), "n_municipalities": 0},
    }

    if args.sepe_src:
        n, msg = normalize_sepe(args.sepe_src, sepe_out)
        report["sepe"] = {"active": True, "path": str(sepe_out.relative_to(ROOT)), "n_municipalities": n, "note": msg}
        print(f"[SEPE] {msg}")
    else:
        print(f"[SEPE] {'ACTIVO' if sepe_out.exists() else 'PENDIENTE'} ({sepe_out.relative_to(ROOT)})")

    if args.mitma_src:
        n, msg = normalize_mitma(args.mitma_src, mitma_out)
        report["mitma"] = {"active": True, "path": str(mitma_out.relative_to(ROOT)), "n_municipalities": n, "note": msg}
        print(f"[MIVAU] {msg}")
    else:
        print(f"[MIVAU] {'ACTIVO' if mitma_out.exists() else 'PENDIENTE'} ({mitma_out.relative_to(ROOT)})")

    write_status(report)


if __name__ == "__main__":
    main()
