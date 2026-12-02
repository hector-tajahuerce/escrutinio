"""Ingesta reproducible de capas municipales oficiales SEPE (paro registrado) y MIVAU/MITMA (alquiler €/m²).

Genera los CSV exactos consumidos por `engine/src/escrutinio_engine/connectors/ine_strata.py`:
  - engine/data/raw/sepe_paro_municipal.csv       (columnas: mun_code,sepe_unemp_rate)
  - engine/data/raw/mitma_vivienda_municipal.csv  (columnas: mun_code,mitma_rent_m2)
y un resumen ligero provincial para la terminal web (`web/data/layers_meta.json`).

Uso:
  python scripts/ingest_sepe_mitma.py --fetch-sepe
  python scripts/ingest_sepe_mitma.py --sepe-src <csv> --mitma-src <csv>
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import re
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "engine" / "data" / "raw"
STATUS_JSON = ROOT / "engine" / "data" / "processed" / "optional_layers_status.json"
WEB_LAYERS_JSON = ROOT / "web" / "data" / "layers_meta.json"
USER_AGENT = "EscrutinioBot/4.0 (https://github.com/hector-tajahuerce/escrutinio-espana)"
SEPE_2025_URL = "https://sede.sepe.gob.es/es/portaltrabaja/resources/sede/datos_abiertos/datos/Paro_por_municipios_2025_csv.csv"


def _read_csv_bytes(raw: bytes) -> List[Dict[str, str]]:
    for enc in ("utf-8-sig", "utf-8", "latin-1"):
        try:
            txt = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        txt = raw.decode("latin-1", errors="replace")

    lines = [ln for ln in txt.splitlines() if ln.strip()]
    start_idx = 0
    for i, ln in enumerate(lines[:10]):
        low = ln.lower()
        if (ln.count(";") >= 4 or ln.count(",") >= 4) and ("codigo" in low or "código" in low or "mun_code" in low or "cumun" in low):
            start_idx = i
            break
    body = "\n".join(lines[start_idx:])
    delim = ";" if lines[start_idx].count(";") > lines[start_idx].count(",") else ","
    return list(csv.DictReader(io.StringIO(body), delimiter=delim))


def _to_float(val: str) -> Optional[float]:
    s = str(val or "").strip()
    if s.startswith("<"):
        return 2.0
    if "," in s and "." in s:
        s = s.replace(".", "").replace(",", ".")
    else:
        s = s.replace(",", ".")
    m = re.search(r"-?\d+(?:\.\d+)?", s)
    return float(m.group(0)) if m else None


def normalize_sepe_bytes(raw: bytes, out_csv: Path) -> Tuple[int, str, Dict[str, int], str]:
    rows = _read_csv_bytes(raw)
    if not rows:
        raise ValueError("CSV SEPE vacío")

    headers = {h.lower().strip(): h for h in rows[0].keys() if h}
    mes_col = next((headers[k] for k in headers if "codigo mes" in k or "código mes" in k), None)
    mun_col = next((headers[k] for k in headers if any(t in k for t in ("codigo municipio", "código municipio", "cod_mun", "mun_code"))), None)
    val_col = next((headers[k] for k in headers if any(t in k for t in ("total paro registrado", "sepe_unemp_rate", "paro registrado"))), None)
    if not mun_col or not val_col:
        raise ValueError(f"Columnas SEPE no reconocidas: {list(headers.values())[:10]}")

    latest_mes = ""
    if mes_col:
        meses = [str(r.get(mes_col, "")).strip() for r in rows if str(r.get(mes_col, "")).strip().isdigit()]
        latest_mes = max(meses) if meses else ""

    by_mun: Dict[str, float] = {}
    by_prov: Dict[str, int] = defaultdict(int)
    for r in rows:
        if mes_col and latest_mes and str(r.get(mes_col, "")).strip() != latest_mes:
            continue
        digits = re.sub(r"\D", "", str(r.get(mun_col, "")))
        if not digits or len(digits) > 5:
            continue
        mcode = digits.zfill(5)
        v = _to_float(r.get(val_col, ""))
        if v is not None and v >= 0:
            by_mun[mcode] = v
            by_prov[mcode[:2]] += int(round(v))

    out_csv.parent.mkdir(parents=True, exist_ok=True)
    with out_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["mun_code", "sepe_unemp_rate"])
        for mc in sorted(by_mun):
            w.writerow([mc, f"{by_mun[mc]:.1f}"])
    return len(by_mun), f"SEPE {latest_mes or 'oficial'}: {len(by_mun)} municipios", dict(sorted(by_prov.items())), latest_mes


def normalize_mitma(src: Path, out_csv: Path) -> Tuple[int, str]:
    rows = _read_csv_bytes(src.read_bytes())
    headers = {h.lower().strip(): h for h in rows[0].keys() if h}
    mun_col = next((headers[k] for k in headers if any(t in k for t in ("cumun", "cod_mun", "mun_code", "codigo_municipio"))), None)
    rent_col = next((headers[k] for k in headers if any(t in k for t in ("mitma_rent_m2", "alqm2", "renta_m2", "mediana", "precio_m2"))), None)
    if not mun_col or not rent_col:
        raise ValueError(f"Columnas MIVAU no reconocidas: {list(headers.values())[:10]}")

    by_mun: Dict[str, float] = {}
    for r in rows:
        digits = re.sub(r"\D", "", str(r.get(mun_col, "")))
        if not digits or len(digits) > 5:
            continue
        v = _to_float(r.get(rent_col, ""))
        if v is not None and 1.0 <= v <= 60.0:
            by_mun[digits.zfill(5)] = v

    out_csv.parent.mkdir(parents=True, exist_ok=True)
    with out_csv.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["mun_code", "mitma_rent_m2"])
        for mc in sorted(by_mun):
            w.writerow([mc, f"{by_mun[mc]:.3f}"])
    return len(by_mun), f"MIVAU: {len(by_mun)} municipios"


def main() -> None:
    ap = argparse.ArgumentParser(description="Ingesta oficial SEPE + MIVAU/MITMA para ESCRUTINIO")
    ap.add_argument("--fetch-sepe", action="store_true", help="Descargar CSV oficial SEPE 2025")
    ap.add_argument("--sepe-src", type=Path, help="Ruta a CSV local SEPE")
    ap.add_argument("--mitma-src", type=Path, help="Ruta a CSV local MIVAU/MITMA")
    args = ap.parse_args()

    sepe_out = RAW_DIR / "sepe_paro_municipal.csv"
    mitma_out = RAW_DIR / "mitma_vivienda_municipal.csv"

    sepe_prov: Dict[str, int] = {}
    sepe_month = ""
    sepe_n = 0

    if args.fetch_sepe:
        print("[SEPE] Descargando Paro_por_municipios_2025_csv.csv (sede.sepe.gob.es)...")
        req = urllib.request.Request(SEPE_2025_URL, headers={"User-Agent": USER_AGENT})
        raw = urllib.request.urlopen(req, timeout=45).read()
        sepe_n, msg, sepe_prov, sepe_month = normalize_sepe_bytes(raw, sepe_out)
        print(f"[SEPE] OK -> {msg} (total paro España: {sum(sepe_prov.values()):,})")
    elif args.sepe_src:
        sepe_n, msg, sepe_prov, sepe_month = normalize_sepe_bytes(args.sepe_src.read_bytes(), sepe_out)
        print(f"[SEPE] OK -> {msg}")

    mitma_n = 0
    if args.mitma_src:
        mitma_n, msg = normalize_mitma(args.mitma_src, mitma_out)
        print(f"[MIVAU] OK -> {msg}")

    cis_files = list((RAW_DIR / "cis").glob("*.sav")) + list((RAW_DIR / "cis").glob("*.csv")) if (RAW_DIR / "cis").exists() else []
    report = {
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sepe": {
            "active": sepe_out.exists(),
            "month": sepe_month,
            "n_municipalities": sepe_n,
            "total_unemployed": sum(sepe_prov.values()),
            "by_prov": sepe_prov,
            "source": "sede.sepe.gob.es (Paro registrado municipal 2025)",
        },
        "mitma": {
            "active": mitma_out.exists(),
            "n_municipalities": mitma_n,
            "source": "MIVAU Índice de Referencia de Alquiler €/m²",
        },
        "cis": {
            "active": len(cis_files) > 0,
            "mode": "cis_individual_mrp" if cis_files else "ecological_poststratification",
            "n_files": len(cis_files),
            "source": "Banco de Datos CIS (engine/data/raw/cis/)",
        },
    }

    STATUS_JSON.parent.mkdir(parents=True, exist_ok=True)
    STATUS_JSON.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    WEB_LAYERS_JSON.write_text(json.dumps(report, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"OK -> {WEB_LAYERS_JSON.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
