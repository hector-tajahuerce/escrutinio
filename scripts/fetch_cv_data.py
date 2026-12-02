"""ETL oficial de la Comunitat Valenciana (Les Corts · 99 escaños, umbral 5 % autonómico).

Descarga directamente:
  1. Resultados oficiales por mesa/municipio de dadesobertes.gva.es (2015, 2019, 2023 · 542 municipios).
  2. Encuestas autonómicas reales 2023–2026 de Wikipedia (2027 Valencian regional election).

Calcula la proyección actual a Les Corts aplicando la ley electoral valenciana exacta
(Ley 1/1987: barrera del 5 % sobre votos válidos de TODA la Comunitat Valenciana antes del reparto
D'Hondt en Alacant [35], Castelló [24] y València [40], mayoría absoluta en 50 escaños)
y exporta el artefacto ligero `web/data/cv_corts.json`.
"""

from __future__ import annotations

import csv
import io
import json
import math
import re
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parents[1]
OUT_JSON = ROOT / "web" / "data" / "cv_corts.json"
USER_AGENT = "EscrutinioBot/3.0 (https://github.com/hector-tajahuerce/escrutinio-espana)"

# Escaños oficiales por circunscripción (Ley Electoral Valenciana · 99 total, mayoría 50)
CV_SEATS: Dict[str, int] = {"03": 35, "12": 24, "46": 40}
CV_PROV_NAMES: Dict[str, str] = {"03": "Alacant/Alicante", "12": "Castelló/Castellón", "46": "València/Valencia"}

GVA_CKAN_SEARCH = "https://dadesobertes.gva.es/api/3/action/package_search?q=elecciones+corts&rows=12"
WIKI_CV_POLLS_API = (
    "https://en.wikipedia.org/w/api.php?action=parse"
    "&page=2027_Valencian_regional_election&prop=wikitext&format=json"
)

MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}


def _fetch_bytes(url: str, timeout: int = 90, retries: int = 3) -> bytes:
    last_err: Optional[Exception] = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except Exception as err:
            last_err = err
    assert last_err is not None
    raise last_err


def canonicalize_cv_party(siglas: str, desc: str = "") -> str:
    s = (siglas or "").strip().upper()
    d = (desc or "").strip().upper()
    if s in ("PP", "PPCV") or "PARTIDO POPULAR" in d:
        return "PP"
    if s in ("PSOE", "PSPV", "PSPV-PSOE") or "SOCIALISTA" in d:
        return "PSOE"
    if "COMPROM" in s or "COMPROM" in d:
        return "COMPROMIS"
    if s == "VOX" or d == "VOX":
        return "VOX"
    if any(k in s for k in ("PODEM", "UP-EUPV", "UNIDES", "EUPV", "ACORD CIUTAD", "EUPV-EV", "SUMAR")):
        return "PODEMOS"
    if s in ("CS", "C'S", "CIUDADANOS") or "CIUDADANOS" in d:
        return "CS"
    if "SE ACAB" in d or s == "SALF":
        return "SALF"
    if s == "PACMA":
        return "PACMA"
    return "OTROS"


def allocate_les_corts(
    prov_votes: Dict[str, Dict[str, float]],
    prov_valid: Dict[str, float],
    threshold_pct: float = 5.0,
) -> Dict[str, object]:
    """Reparto exacto Ley Electoral Valenciana (5 % autonómico sobre votos válidos + D'Hondt 35/24/40)."""
    total_valid = sum(prov_valid.values())
    if total_valid <= 0:
        return {"totals": {}, "by_prov": {}, "eligible": [], "regional_shares": {}}

    reg_votes: Dict[str, float] = defaultdict(float)
    for code in CV_SEATS:
        for p, v in prov_votes.get(code, {}).items():
            if p != "OTROS" and v > 0:
                reg_votes[p] += float(v)

    reg_shares = {p: (v / total_valid) * 100.0 for p, v in reg_votes.items()}
    eligible = [p for p, sh in reg_shares.items() if sh >= threshold_pct]

    by_prov: Dict[str, Dict[str, int]] = {}
    totals: Dict[str, int] = defaultdict(int)

    for code, m_seats in CV_SEATS.items():
        vmap = prov_votes.get(code, {})
        elig_pairs = [(p, float(vmap.get(p, 0.0))) for p in eligible if float(vmap.get(p, 0.0)) > 0]
        alloc = {p: 0 for p, _ in elig_pairs}
        for _ in range(m_seats):
            best_p, best_q, best_v = None, -1.0, -1.0
            for p, v in elig_pairs:
                q = v / (alloc[p] + 1)
                if q > best_q + 1e-12 or (abs(q - best_q) <= 1e-12 and v > best_v):
                    best_q, best_p, best_v = q, p, v
            if best_p is not None:
                alloc[best_p] += 1
        by_prov[code] = {p: s for p, s in alloc.items() if s > 0}
        for p, s in by_prov[code].items():
            totals[p] += s

    return {
        "totals": dict(totals),
        "by_prov": by_prov,
        "eligible": sorted(eligible),
        "regional_shares": {p: round(sh, 3) for p, sh in sorted(reg_shares.items(), key=lambda x: -x[1])},
    }


def discover_gva_csv_urls(target_years: Tuple[int, ...] = (2023, 2019, 2015)) -> Dict[int, str]:
    data = json.loads(_fetch_bytes(GVA_CKAN_SEARCH).decode("utf-8"))
    urls: Dict[int, str] = {}
    for pkg in data.get("result", {}).get("results", []):
        name = str(pkg.get("name", ""))
        for yr in target_years:
            if name.endswith(f"-{yr}"):
                for res in pkg.get("resources", []):
                    if str(res.get("format", "")).upper() == "CSV" and res.get("url"):
                        urls[yr] = res["url"]
                        break
    return urls


def parse_gva_csv(raw_bytes: bytes) -> Dict[str, object]:
    """Agrega un CSV oficial de mesas de dadesobertes.gva.es (formatos 2023 y 2015/2019) a nivel municipio y provincia."""
    text = raw_bytes.decode("latin-1", errors="replace")
    first_line = text.splitlines()[0] if text else ""
    delim = ";" if first_line.count(";") > first_line.count(",") else ","
    reader = csv.DictReader(io.StringIO(text), delimiter=delim)

    def pick(row: Dict[str, str], *keys: str) -> str:
        for k in keys:
            v = row.get(k)
            if v is not None and str(v).strip() != "":
                return str(v).strip()
        return ""

    # Deduplicar censo/votantes/blancos por mesa (el CSV repite cada mesa por candidatura)
    mesa_meta: Dict[Tuple[str, str, str], Tuple[int, int, int, int]] = {}
    mun_info: Dict[str, Dict[str, str]] = {}
    mun_party_votes: Dict[str, Dict[str, int]] = defaultdict(lambda: defaultdict(int))

    for row in reader:
        cprov_raw = pick(row, "CProv", "COD_PROV")
        if not cprov_raw.isdigit():
            continue
        pcode = cprov_raw.zfill(2)
        if pcode not in CV_SEATS:
            continue

        cmun_raw = pick(row, "Codimuni", "COD_MUNICIPIO")
        if not cmun_raw.isdigit():
            continue
        mcode = cmun_raw.zfill(5)
        mname = pick(row, "Desc_municipi", "MUNICIPIO")
        comarca = pick(row, "Desc_Comarca", "COMARCA")
        mesa_id = pick(row, "CodiMesa") or f"{pick(row, 'Districte', 'DISTRITO')}-{pick(row, 'Secció', 'SECCION')}-{pick(row, 'Mesa', 'MESA')}"

        if mcode not in mun_info:
            mun_info[mcode] = {"code": mcode, "prov": pcode, "name": mname, "comarca": comarca}

        key = (pcode, mcode, mesa_id)
        if key not in mesa_meta:
            cens = int(float(pick(row, "CENS", "CENSO") or 0))
            vot = int(float(pick(row, "VOTANTS", "VOTANTES") or 0))
            nuls = int(float(pick(row, "V_NULS", "NULOS") or 0))
            blanc = int(float(pick(row, "V_BLANC", "BLANCOS") or 0))
            mesa_meta[key] = (cens, vot, nuls, blanc)

        vcand = int(float(pick(row, "V_CAND", "VOTOS") or 0))
        if vcand > 0:
            party = canonicalize_cv_party(
                pick(row, "SIGLES_CANDIDATURA", "CANDIDATO_SIGLAS"),
                pick(row, "DESC_CANDIDATURA", "CANDIDATO_DESC"),
            )
            mun_party_votes[mcode][party] += vcand

    # Agregar totales municipales y provinciales
    mun_totals: Dict[str, Dict[str, int]] = defaultdict(lambda: {"cens": 0, "vot": 0, "nuls": 0, "blanc": 0})
    prov_totals: Dict[str, Dict[str, int]] = {c: {"cens": 0, "vot": 0, "nuls": 0, "blanc": 0, "val": 0} for c in CV_SEATS}
    prov_votes: Dict[str, Dict[str, int]] = {c: defaultdict(int) for c in CV_SEATS}

    for (pcode, mcode, _), (cens, vot, nuls, blanc) in mesa_meta.items():
        mun_totals[mcode]["cens"] += cens
        mun_totals[mcode]["vot"] += vot
        mun_totals[mcode]["nuls"] += nuls
        mun_totals[mcode]["blanc"] += blanc
        prov_totals[pcode]["cens"] += cens
        prov_totals[pcode]["vot"] += vot
        prov_totals[pcode]["nuls"] += nuls
        prov_totals[pcode]["blanc"] += blanc

    mun_records: Dict[str, Dict[str, object]] = {}
    for mcode, info in mun_info.items():
        mt = mun_totals[mcode]
        pvotes = dict(mun_party_votes[mcode])
        val = sum(pvotes.values()) + mt["blanc"]
        pcode = info["prov"]
        prov_totals[pcode]["val"] += val
        for p, v in pvotes.items():
            prov_votes[pcode][p] += v
        mun_records[mcode] = {
            "cens": mt["cens"],
            "vot": mt["vot"],
            "val": val,
            "v": {p: v for p, v in sorted(pvotes.items(), key=lambda x: -x[1]) if v > 0},
        }

    prov_records: Dict[str, Dict[str, object]] = {}
    for pcode in CV_SEATS:
        pt = prov_totals[pcode]
        prov_records[pcode] = {
            "cens": pt["cens"],
            "vot": pt["vot"],
            "val": pt["val"],
            "v": dict(sorted(prov_votes[pcode].items(), key=lambda x: -x[1])),
        }

    alloc = allocate_les_corts(
        {c: prov_records[c]["v"] for c in CV_SEATS},
        {c: prov_records[c]["val"] for c in CV_SEATS},
        threshold_pct=5.0,
    )

    return {
        "mun_info": mun_info,
        "municipalities": mun_records,
        "provinces": prov_records,
        "seats": alloc["totals"],
        "seats_by_prov": alloc["by_prov"],
        "regional_shares": alloc["regional_shares"],
    }


def _clean_wiki(s: str) -> str:
    s = re.sub(r"<ref[^>]*>.*?</ref>", "", s, flags=re.S)
    s = re.sub(r"<ref[^/]*/>", "", s)
    s = re.sub(r"<!--.*?-->", "", s, flags=re.S)
    s = re.sub(r"\{\{efn\|.*?\}\}", "", s, flags=re.S)
    s = re.sub(r"\[\[(?:[^|\]]+\|)?([^\]]+)\]\]", r"\1", s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = re.sub(r"'''?", "", s)
    return re.sub(r"\s+", " ", s).strip()


def _parse_poll_date(cell: str, default_year: int) -> Optional[str]:
    c = re.sub(r"\[[^\]]+\]", "", _clean_wiki(cell)).strip()
    matches = re.findall(r"(\d{1,2})\s+([A-Za-z]{3})(?:\s+(202\d))?", c)
    if not matches:
        return None
    day_s, mon_s, yr_s = matches[-1]
    mon = MONTHS.get(mon_s.lower())
    if not mon:
        return None
    yr = int(yr_s) if yr_s else default_year
    try:
        return datetime(yr, mon, int(day_s)).strftime("%Y-%m-%d")
    except ValueError:
        return None


def _parse_pct(cell: str) -> Optional[float]:
    c = _clean_wiki(cell)
    # Quedarse con la primera cifra antes de saltos de línea / escaños
    m = re.search(r"(\d{1,2}(?:\.\d{1,2})?)", c)
    if not m:
        return None
    val = float(m.group(1))
    return val if 0.1 <= val <= 75.0 else None


def fetch_cv_polls() -> List[Dict[str, object]]:
    """Extrae encuestas reales de Les Corts 2023–2026 desde Wikipedia."""
    raw = json.loads(_fetch_bytes(WIKI_CV_POLLS_API).decode("utf-8"))
    txt = raw.get("parse", {}).get("wikitext", {}).get("*", "")
    m = re.search(r"===\s*Voting intention estimates\s*===(.*?)(?:\n==|\Z)", txt, re.S | re.I)
    if not m:
        return []
    sec = m.group(1)

    # Extraer columnas de partido desde la cabecera de la tabla
    tbl_m = re.search(r"\{\|.*?\|\}", sec, re.S)
    if not tbl_m:
        return []
    tbl = tbl_m.group(0)
    rows = re.split(r"\n\|-", tbl)

    party_cols: List[str] = []
    header_text = rows[0] + ("\n" + rows[1] if len(rows) > 1 else "")
    for link in re.findall(r"link=([^|\]]+)", header_text):
        lk = link.lower()
        if "people's party" in lk or lk.endswith("|pp"):
            party_cols.append("PP")
        elif "socialist" in lk or "pspv" in lk:
            party_cols.append("PSOE")
        elif "comprom" in lk:
            party_cols.append("COMPROMIS")
        elif "vox" in lk:
            party_cols.append("VOX")
        elif "unidas podemos" in lk or "podem" in lk or "united left" in lk:
            party_cols.append("PODEMOS")
        elif "citizens" in lk:
            party_cols.append("CS")
        elif "sumar" in lk:
            party_cols.append("SUMAR")
        elif "se acab" in lk or "party is over" in lk or "salf" in lk:
            party_cols.append("SALF")
        else:
            party_cols.append("OTHER")

    if not party_cols:
        party_cols = ["PP", "PSOE", "COMPROMIS", "VOX", "PODEMOS", "CS", "SALF"]

    polls: List[Dict[str, object]] = []
    cur_year = 2026
    seen = set()

    for block in rows[2:]:
        # Detectar separadores de año o elecciones
        if "2023 regional election" in block.lower():
            break
        yr_hit = re.search(r"\b(202[3-7])\b", block)
        if yr_hit:
            cur_year = int(yr_hit.group(1))

        # Separar celdas
        cells: List[str] = []
        for line in block.splitlines():
            line = line.strip()
            if not line or line.startswith("!"):
                continue
            if line.startswith("|"):
                parts = line[1:].split("||")
                for part in parts:
                    # quitar atributos de estilo "style=... |"
                    if "|" in part and ("style=" in part.split("|", 1)[0] or "colspan" in part.split("|", 1)[0] or "rowspan" in part.split("|", 1)[0] or "align" in part.split("|", 1)[0]):
                        part = part.split("|", 1)[1]
                    cells.append(part.strip())

        if len(cells) < 7:
            continue

        firm_raw = _clean_wiki(cells[0])
        if not firm_raw or "election" in firm_raw.lower() or "exit poll" in firm_raw.lower():
            continue
        firm_raw = re.sub(r"\[[^\]]+\]", "", firm_raw).strip()
        if "/" in firm_raw:
            firm, media = [x.strip() for x in firm_raw.split("/", 1)]
        else:
            firm, media = firm_raw, ""

        dt = _parse_poll_date(cells[1], cur_year)
        if not dt:
            continue
        cur_year = int(dt[:4])

        n_str = re.sub(r"[^\d]", "", _clean_wiki(cells[2]))
        sample_n = int(n_str) if n_str.isdigit() and int(n_str) >= 100 else None

        votes: Dict[str, float] = {}
        for idx, pcode in enumerate(party_cols):
            ci = 4 + idx
            if ci >= len(cells):
                break
            if pcode == "OTHER":
                continue
            val = _parse_pct(cells[ci])
            if val is not None:
                # Si aparecen SUMAR y PODEMOS por separado en alguna encuesta, consolidar espacio o mantener si distinto
                if pcode == "SUMAR" and "PODEMOS" in votes:
                    votes["PODEMOS"] = round(votes["PODEMOS"] + val, 1)
                elif pcode == "SUMAR":
                    votes["PODEMOS"] = val
                else:
                    votes[pcode] = val

        if "PP" not in votes or "PSOE" not in votes or len(votes) < 4:
            continue
        v_sum = sum(votes.values())
        if v_sum < 55.0 or v_sum > 106.0 or max(votes.values()) > 65.0:
            continue
        sig = (dt, firm.lower(), votes.get("PP"), votes.get("PSOE"))
        if sig in seen:
            continue
        seen.add(sig)

        polls.append({
            "date": dt,
            "firm": firm[:38],
            "media": media[:36],
            "n": sample_n,
            "v": votes,
        })

    polls.sort(key=lambda x: x["date"], reverse=True)
    return polls


def compute_cv_forecast(
    elec_2023: Dict[str, object],
    polls: List[Dict[str, object]],
) -> Dict[str, object]:
    """Calcula la media ponderada exponencial de encuestas CV + proyección D'Hondt 5 %."""
    parties = ["PP", "PSOE", "COMPROMIS", "VOX", "PODEMOS", "SALF"]
    base_reg = elec_2023["regional_shares"]

    if polls:
        ref_dt = datetime.strptime(polls[0]["date"], "%Y-%m-%d")
        half_life = 60.0
        w_sum: Dict[str, float] = defaultdict(float)
        v_sum: Dict[str, float] = defaultdict(float)
        used_n = 0
        for pl in polls:
            dt = datetime.strptime(pl["date"], "%Y-%m-%d")
            age = max(0.0, (ref_dt - dt).days)
            if age > 365:
                continue
            w = math.pow(0.5, age / half_life) * math.sqrt(max(400, pl.get("n") or 800) / 1000.0)
            used_n += 1
            for p in parties:
                val = pl["v"].get(p)
                if val is not None:
                    v_sum[p] += w * val
                    w_sum[p] += w
        means = {}
        for p in parties:
            if w_sum[p] > 0:
                means[p] = round(v_sum[p] / w_sum[p], 2)
            elif p in base_reg:
                means[p] = round(base_reg[p], 2)
    else:
        used_n = 0
        means = {p: round(base_reg.get(p, 0.0), 2) for p in parties}

    # Proyectar por swing proporcional sobre las 3 provincias oficiales 2023
    prov_votes_proj: Dict[str, Dict[str, float]] = {}
    prov_valid_proj: Dict[str, float] = {}
    base_provs = elec_2023["provinces"]
    total_valid_23 = sum(base_provs[c]["val"] for c in CV_SEATS)

    # Peso provincial por partido en 2023 (fallback VOX para SALF)
    nat_base_v: Dict[str, float] = defaultdict(float)
    for c in CV_SEATS:
        for p in parties:
            v23 = base_provs[c]["v"].get(p, 0)
            if p == "SALF" and v23 == 0:
                v23 = base_provs[c]["v"].get("VOX", 0)
            nat_base_v[p] += v23

    for c in CV_SEATS:
        prov_valid_proj[c] = float(base_provs[c]["val"])
        pv: Dict[str, float] = {}
        for p, sh in means.items():
            if sh <= 0 or nat_base_v[p] <= 0:
                continue
            base_c = base_provs[c]["v"].get(p, 0)
            if p == "SALF" and base_c == 0:
                base_c = base_provs[c]["v"].get("VOX", 0)
            pv[p] = (sh / 100.0) * total_valid_23 * (base_c / nat_base_v[p])
        prov_votes_proj[c] = pv

    alloc = allocate_les_corts(prov_votes_proj, prov_valid_proj, threshold_pct=5.0)
    return {
        "as_of": polls[0]["date"] if polls else "2023-05-28",
        "n_polls_window": used_n,
        "means": means,
        "seats": alloc["totals"],
        "seats_by_prov": alloc["by_prov"],
        "eligible": alloc["eligible"],
        "prov_votes_proj": {c: {p: round(v) for p, v in pv.items()} for c, pv in prov_votes_proj.items()},
    }


def main() -> None:
    print("[CV 1/4] Descubriendo CSVs oficiales en dadesobertes.gva.es...")
    urls = discover_gva_csv_urls((2023, 2019, 2015))
    assert 2023 in urls, f"No se encontró CSV oficial de 2023 en GVA: {urls}"

    elections: Dict[str, Dict[str, object]] = {}
    master_muns: Dict[str, Dict[str, str]] = {}

    for yr in (2023, 2019, 2015):
        if yr not in urls:
            continue
        print(f"[CV 2/4] Descargando y agregando Les Corts {yr}...")
        raw = _fetch_bytes(urls[yr], timeout=45)
        parsed = parse_gva_csv(raw)
        elections[str(yr)] = parsed
        for mc, info in parsed["mun_info"].items():
            if mc not in master_muns:
                master_muns[mc] = info
        print(
            f"   -> {yr}: {len(parsed['municipalities'])} municipios | "
            f"escaños={parsed['seats']} (total={sum(parsed['seats'].values())})"
        )

    # Validación estricta del resultado oficial 2023 (PP 40, PSOE 31, COMPROMIS 15, VOX 13 = 99)
    s23 = elections["2023"]["seats"]
    assert s23.get("PP") == 40 and s23.get("PSOE") == 31 and s23.get("COMPROMIS") == 15 and s23.get("VOX") == 13, (
        f"Desajuste con resultado oficial Les Corts 2023: {s23}"
    )

    print("[CV 3/4] Descargando encuestas autonómicas reales 2023–2026 (Wikipedia)...")
    polls = fetch_cv_polls()
    print(f"   -> {len(polls)} encuestas CV parseadas (más reciente: {polls[0]['date'] if polls else 'N/A'})")

    print("[CV 4/4] Calculando proyección Les Corts (umbral 5 % autonómico)...")
    forecast = compute_cv_forecast(elections["2023"], polls)

    # Compactar estructura municipal (542 municipios oficiales, excluyendo filas CERA 999)
    municipalities_list = []
    for mc in sorted(master_muns.keys()):
        if mc.endswith("999"):
            continue
        info = master_muns[mc]
        rec_23 = elections["2023"]["municipalities"].get(mc)
        rec_19 = elections.get("2019", {}).get("municipalities", {}).get(mc)
        rec_15 = elections.get("2015", {}).get("municipalities", {}).get(mc)
        if not rec_23:
            continue
        entry = {
            "c": mc,
            "p": info["prov"],
            "n": info["name"],
            "k": info["comarca"],
            "e23": {"cens": rec_23["cens"], "val": rec_23["val"], "v": {k: v for k, v in list(rec_23["v"].items())[:6]}},
        }
        if rec_19:
            entry["e19"] = {"val": rec_19["val"], "v": {k: v for k, v in list(rec_19["v"].items())[:7]}}
        if rec_15:
            entry["e15"] = {"val": rec_15["val"], "v": {k: v for k, v in list(rec_15["v"].items())[:7]}}
        municipalities_list.append(entry)

    payload = {
        "meta": {
            "scope": "cv_corts",
            "title": "Les Corts Valencianes",
            "total_seats": 99,
            "majority": 50,
            "threshold_pct": 5.0,
            "threshold_scope": "regional",
            "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "source_elections": "dadesobertes.gva.es (Generalitat Valenciana · 2015, 2019, 2023)",
            "source_polls": "Wikipedia (2027 Valencian regional election)",
            "n_municipalities": len(municipalities_list),
            "n_polls": len(polls),
        },
        "provinces": [
            {"code": c, "name": CV_PROV_NAMES[c], "seats": CV_SEATS[c]}
            for c in ("03", "12", "46")
        ],
        "forecast": forecast,
        "elections": {
            yr: {
                "seats": data["seats"],
                "seats_by_prov": data["seats_by_prov"],
                "regional_shares": data["regional_shares"],
                "provinces": data["provinces"],
            }
            for yr, data in elections.items()
        },
        "polls": polls,
        "municipalities": municipalities_list,
    }

    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = OUT_JSON.stat().st_size / 1024
    print(f"OK -> {OUT_JSON} ({size_kb:.1f} KB) | Proyección Les Corts: {forecast['seats']} (means={forecast['means']})")


if __name__ == "__main__":
    main()
