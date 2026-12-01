"""Parsea las tablas oficiales de Wikipedia (Opinion polling for the 2026 Spanish general election)
para actualizar web/data/spain_polls.json hasta el 29-N de 2026 y calibrar house effects reales 29-N."""

from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional

MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}

COLS_OCT_NOV_2026 = [
    "PP", "PSOE", "VOX", "FA", "COMPROMIS", "ERC", "JUNTS", "BILDU",
    "PNV", "BNG", "CC", "ADELANTE", "PODEMOS", "SALF",
]

COLS_2025_2026 = [
    "PP", "PSOE", "VOX", "SUMAR", "ERC", "JUNTS", "BILDU",
    "PNV", "BNG", "CC", "UPN", "ADELANTE", "PODEMOS", "SALF", "ALIANCA",
]


def _clean_wiki(text: str) -> str:
    s = re.sub(r"<ref[^>]*>.*?</ref>", "", text, flags=re.S)
    s = re.sub(r"<ref[^/]*/>", "", s)
    s = re.sub(r"<!--.*?-->", "", s, flags=re.S)
    s = re.sub(r"\{\{efn\|.*?\}\}", "", s, flags=re.S)
    s = re.sub(r"\[\[(?:[^|\]]+\|)?([^\]]+)\]\]", r"\1", s)
    s = re.sub(r"<[^>]+>", " ", s)
    s = re.sub(r"'''?", "", s)
    return re.sub(r"\s+", " ", s).strip()


def _parse_firm_media(cell: str) -> tuple[str, str]:
    c = _clean_wiki(cell)
    # Remove trailing superscript/note markers like [a], (b)
    c = re.sub(r"\[[^\]]+\]", "", c).strip()
    if "/" in c:
        parts = [p.strip() for p in c.split("/", 1)]
        firm, media = parts[0], parts[1]
    else:
        firm, media = c, ""
    # Normalize common firm aliases to match existing spain_polls.json
    aliases = {
        "SocioMétrica": "SocioMetrica",
        "40dB.": "40dB",
        "Simple Lógica": "Simple Logica",
        "Hamalgama Métrica": "Hamalgama Metrica",
        "EM-Analytics": "ElectoPanel",
        "ElectoPanel": "ElectoPanel",
        "NC Report": "NC Report",
        "Sigma Dos": "Sigma Dos",
        "Celeste-Tel": "Celeste-Tel",
        "Target Point": "Target Point",
        "GAD3": "GAD3",
        "GESOP": "GESOP",
        "CIS": "CIS",
        "DYM": "DYM",
        "Ipsos": "Ipsos",
        "KeyData": "KeyData",
        "Sondaxe": "Sondaxe",
        "Cluster17": "Cluster17",
        "IMOP": "IMOP",
        "InvyMark": "InvyMark",
        "Data10": "Data10",
    }
    for k, v in aliases.items():
        if firm.lower().startswith(k.lower()):
            if "logoslab" in firm.lower():
                return "CIS (Logoslab)", media
            if "sociométrica" in firm.lower() and "cis" in firm.lower():
                return "CIS (SocioMetrica)", media
            return v, media
    return firm[:42], media[:42]


def _parse_end_date(cell: str, default_year: int) -> Optional[str]:
    c = _clean_wiki(cell)
    # Remove footnote refs
    c = re.sub(r"\[[^\]]+\]", "", c).strip()
    # Look for ending date: e.g. "12–18 Nov", "28 Oct–2 Nov", "20–24 Nov 2026", "15 Jul"
    matches = re.findall(r"(\d{1,2})\s+([A-Za-z]{3})(?:\s+(202\d))?", c)
    if not matches:
        return None
    day_s, mon_s, yr_s = matches[-1]
    mon = MONTHS.get(mon_s.lower())
    if not mon:
        return None
    yr = int(yr_s) if yr_s else default_year
    try:
        dt = datetime(yr, mon, int(day_s))
        return dt.strftime("%Y-%m-%d")
    except ValueError:
        return None


def _parse_sample(cell: str) -> int:
    c = _clean_wiki(cell).replace(",", "").replace(".", "")
    m = re.search(r"(\d{3,5})", c)
    return int(m.group(1)) if m else 1000


def _parse_pct(cell: str) -> float:
    # 1. Strip seats line after <br/> FIRST (before splitting any template pipes)
    head = re.split(r"<br\s*/?>", cell, flags=re.I)[0]
    # 2. Strip leading style/template prefix ending with '|' (e.g. {{Party shading/PP}}| or colspan="2"|)
    head = re.sub(r"^\s*(?:colspan|rowspan|style|align|class|data-[a-z-]+)\s*=[^|]+\|\s*", "", head, flags=re.I)
    head = re.sub(r"^\s*\{\{[^}]+\}\}\s*\|\s*", "", head)
    if "|" in head and not head.strip().startswith("[["):
        head = head.rsplit("|", 1)[-1]
    c = _clean_wiki(head)
    m = re.match(r"^[~≈]?\s*(\d{1,2}(?:\.\d+)?)", c)
    if not m:
        return 0.0
    v = float(m.group(1))
    return v if 0.0 <= v <= 65.0 else 0.0


def parse_section_table(wikitext: str, header: str, end_header: str, cols: List[str], default_year: int) -> List[dict]:
    i0 = wikitext.find(header)
    if i0 < 0:
        return []
    i1 = wikitext.find(end_header, i0 + len(header))
    chunk = wikitext[i0:i1] if i1 > 0 else wikitext[i0:]

    # Extract first wikitable
    t0 = chunk.find("{|")
    t1 = chunk.find("\n|}", t0)
    if t0 < 0 or t1 < 0:
        return []
    table = chunk[t0:t1]

    rows = re.split(r"\n\|-[^\n]*\n", table)
    polls: List[dict] = []
    for row in rows[1:]:
        if "colspan=" in row and row.count("\n|") < 5:
            continue
        # Skip election result rows or summary averages
        if "general election" in row.lower() or "European Parliament" in row or "exit poll" in row.lower():
            continue
        # Extract individual cell lines starting with '|', expanding colspan="N" cleanly
        cells: List[str] = []
        for ln in row.splitlines():
            s = ln.strip()
            if s.startswith("|") and not s.startswith("|}"):
                for sub in s[1:].split("||"):
                    part = sub.strip()
                    m_cs = re.search(r'colspan\s*=\s*"?(\d+)"?', part, flags=re.I)
                    span = int(m_cs.group(1)) if m_cs else 1
                    cells.append(part)
                    for _ in range(max(0, span - 1)):
                        cells.append("")
            elif cells and s and not s.startswith("!"):
                cells[-1] += " " + s

        if len(cells) < 4 + len(cols):
            continue

        firm, media = _parse_firm_media(cells[0])
        if not firm or "election" in firm.lower() or "average" in firm.lower():
            continue
        dt = _parse_end_date(cells[1], default_year)
        if not dt:
            continue
        n = _parse_sample(cells[2])

        v: Dict[str, float] = {}
        for idx, party in enumerate(cols):
            val = _parse_pct(cells[4 + idx])
            if val > 0:
                v[party] = round(val, 1)

        # Validate: must at least have PP and PSOE with realistic shares
        if v.get("PP", 0) < 15.0 or v.get("PSOE", 0) < 15.0:
            continue

        # Map FA/SUMAR cleanly while preserving both raw & canonical signals
        if "FA" in v and "SUMAR" not in v:
            v["SUMAR"] = v["FA"]  # Continuity for historical pre-29N series
        polls.append({"date": dt, "firm": firm, "media": media, "n": n, "v": v})

    return polls


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    wt = json.loads(Path("/tmp/wiki_polls_2026.json").read_text(encoding="utf-8"))["parse"]["wikitext"]["*"]

    p_octnov = parse_section_table(wt, "=====2026 (Oct", "=====2026 (Jan", COLS_OCT_NOV_2026, 2026)
    p_janoct = parse_section_table(wt, "=====2026 (Jan", "=====2025=====", COLS_2025_2026, 2026)
    p_2025 = parse_section_table(wt, "=====2025=====", "=====2023", COLS_2025_2026, 2025)

    print(f"Parsed Wiki: Oct-Nov 2026 = {len(p_octnov)} | Jan-Oct 2026 = {len(p_janoct)} | 2025 = {len(p_2025)}")
    for p in p_octnov[:8]:
        print("  ", p["date"], f"{p['firm']:18s}", "n=", p["n"], p["v"])

    sp_path = root / "web" / "data" / "spain_polls.json"
    existing = json.loads(sp_path.read_text(encoding="utf-8"))
    old_polls = [p for p in existing["polls"] if p["date"] <= "2025-07-18"]
    new_polls = [p for p in (p_octnov + p_janoct + p_2025) if p["date"] > "2025-07-18"]

    # Deduplicate by (date, firm)
    seen = set()
    merged = []
    for p in sorted(new_polls + old_polls, key=lambda x: x["date"], reverse=True):
        key = (p["date"], p["firm"].lower())
        if key in seen:
            continue
        seen.add(key)
        merged.append(p)

    # Load actual 29-N 2026 shares to compute REAL 29-N house effects (pre-election <= 60 days)
    r29 = json.loads((root / "engine" / "data" / "processed" / "resultados_29n_2026.json").read_text(encoding="utf-8"))
    tot_v: Dict[str, int] = {}
    tot_val = 0
    for pr in r29["provincias"]:
        val = pr.get("validos") or sum(pr["votos"].values())
        tot_val += val
        for k, vv in pr["votos"].items():
            tot_v[k] = tot_v.get(k, 0) + vv

    actual_29n = {
        "PP": round((tot_v.get("PP", 0) + tot_v.get("UPN", 0)) / tot_val * 100.0, 2),  # Wiki polls group PP+UPN
        "PP_ONLY": round(tot_v.get("PP", 0) / tot_val * 100.0, 2),
        "PSOE": round(tot_v.get("PSOE", 0) / tot_val * 100.0, 2),
        "VOX": round(tot_v.get("VOX", 0) / tot_val * 100.0, 2),
        "FA": round(tot_v.get("FA", 0) / tot_val * 100.0, 2),
        "COMPROMIS": round(tot_v.get("COMPROMIS", 0) / tot_val * 100.0, 2),
        "ADELANTE": round(tot_v.get("ADELANTE", 0) / tot_val * 100.0, 2),
        "ERC": round(tot_v.get("ERC", 0) / tot_val * 100.0, 2),
        "JUNTS": round(tot_v.get("JUNTS", 0) / tot_val * 100.0, 2),
        "BILDU": round(tot_v.get("BILDU", 0) / tot_val * 100.0, 2),
        "PNV": round(tot_v.get("PNV", 0) / tot_val * 100.0, 2),
        "BNG": round(tot_v.get("BNG", 0) / tot_val * 100.0, 2),
        "CC": round(tot_v.get("CC", 0) / tot_val * 100.0, 2),
        "UPN": round(tot_v.get("UPN", 0) / tot_val * 100.0, 2),
        "SALF": round(tot_v.get("SALF", 0) / tot_val * 100.0, 2),
        "PODEMOS": round(tot_v.get("PODEMOS", 0) / tot_val * 100.0, 2),
    }

    # Compute 29-N house effects on pre-election polls from 2026-10-01 to 2026-11-28
    diffs: Dict[str, Dict[str, List[float]]] = {}
    for p in merged:
        if not ("2026-10-01" <= p["date"] <= "2026-11-28"):
            continue
        firm = p["firm"]
        for party in ("PP", "PSOE", "VOX", "FA"):
            pv = p["v"].get(party)
            if pv and pv > 0.5:
                diffs.setdefault(firm, {}).setdefault(party, []).append(pv - actual_29n[party])

    he_29n: Dict[str, dict] = {}
    for firm, pmap in diffs.items():
        entry: Dict[str, float | int] = {"n": max(len(v) for v in pmap.values())}
        for party, vals in pmap.items():
            entry[party] = round(sum(vals) / len(vals), 2)
        he_29n[firm] = entry

    print(f"Total merged polls (2023-07..2026-11): {len(merged)} (newest={merged[0]['date']}, oldest={merged[-1]['date']})")
    print(f"Firms with calibrated 29-N house effects (Oct-Nov 2026): {len(he_29n)}")
    for f, d in sorted(he_29n.items(), key=lambda x: -x[1]["n"])[:10]:
        print(f"  {f:20s} n={d['n']:2d}  PP={d.get('PP')}  PSOE={d.get('PSOE')}  VOX={d.get('VOX')}  FA={d.get('FA')}")

    existing["actual_29n"] = actual_29n
    existing["house_effects_23j"] = existing.get("house_effects_23j", existing.get("house_effects", {}))
    existing["house_effects_29n"] = he_29n
    # Keep house_effects blended/updated with 29-N firms (fallback to 23-J for firms without 29-N polls)
    he_active = dict(existing["house_effects_23j"])
    for firm, d in he_29n.items():
        he_active[firm] = d
    existing["house_effects"] = he_active
    existing["polls"] = merged

    sp_path.write_text(json.dumps(existing, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Saved {sp_path} ({sp_path.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
