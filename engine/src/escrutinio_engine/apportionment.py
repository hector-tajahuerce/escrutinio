"""Reparto exacto de escaños LOREG (D'Hondt por circunscripción, barrera 3% sobre válidos)."""

from __future__ import annotations

from typing import Dict, Iterable, Mapping

OFFICIAL_SEATS_2023: Dict[str, int] = {
    "01": 4, "02": 4, "03": 12, "04": 6, "05": 3, "06": 5, "07": 8, "08": 32,
    "09": 4, "10": 4, "11": 9, "12": 5, "13": 5, "14": 6, "15": 8, "16": 3,
    "17": 6, "18": 7, "19": 3, "20": 6, "21": 5, "22": 3, "23": 5, "24": 4,
    "25": 4, "26": 4, "27": 4, "28": 37, "29": 11, "30": 10, "31": 5, "32": 4,
    "33": 7, "34": 3, "35": 8, "36": 7, "37": 4, "38": 7, "39": 5, "40": 3,
    "41": 12, "42": 2, "43": 6, "44": 3, "45": 6, "46": 16, "47": 5, "48": 8,
    "49": 3, "50": 7, "51": 1, "52": 1,
}

# Escaños oficiales en 2016/2019 (pequeñas variaciones censales respecto a 2023)
OFFICIAL_SEATS_2019: Dict[str, int] = {
    **OFFICIAL_SEATS_2023,
    "06": 6,  # Badajoz tenía 6 (5 en 2023)
    "46": 15, # Valencia tenía 15 (16 en 2023)
}

# Escaños oficiales en 29-N 2026 (art. 162 LOREG: Madrid +1 -> 38, Cádiz -1 -> 8)
OFFICIAL_SEATS_2026: Dict[str, int] = {
    **OFFICIAL_SEATS_2023,
    "11": 8,  # Cádiz: 9 -> 8
    "28": 38, # Madrid: 37 -> 38
}


def dhondt_district(
    votes: Mapping[str, float],
    seats: int,
    threshold_pct: float = 3.0,
    valid_total: float | None = None,
    exclude: Iterable[str] = ("OTROS",),
) -> Dict[str, int]:
    """Reparte `seats` escaños mediante fórmula D'Hondt con barrera legal sobre votos válidos."""
    excl = set(exclude)
    cand_sum = sum(v for v in votes.values() if v > 0)
    denom = valid_total if (valid_total is not None and valid_total > 0) else cand_sum
    if seats <= 0 or denom <= 0:
        return {}

    min_votes = (threshold_pct / 100.0) * denom
    elig = [(p, float(v)) for p, v in votes.items() if p not in excl and v >= min_votes and v > 0]
    if not elig:
        elig = [(p, float(v)) for p, v in votes.items() if p not in excl and v > 0]
    if not elig:
        return {}

    alloc = {p: 0 for p, _ in elig}
    for _ in range(seats):
        best_p = None
        best_q = -1.0
        best_v = -1.0
        for p, v in elig:
            q = v / (alloc[p] + 1)
            if q > best_q + 1e-12 or (abs(q - best_q) <= 1e-12 and v > best_v):
                best_q = q
                best_p = p
                best_v = v
        if best_p is not None:
            alloc[best_p] += 1

    return {p: s for p, s in alloc.items() if s > 0}


def allocate_congress(
    prov_votes: Mapping[str, Mapping[str, float]],
    prov_valid: Mapping[str, float] | None = None,
    seats_by_prov: Mapping[str, int] = OFFICIAL_SEATS_2023,
    threshold_pct: float = 3.0,
) -> Dict[str, int]:
    """Reparte los 350 escaños del Congreso agregando el D'Hondt de las 52 provincias."""
    totals: Dict[str, int] = {}
    for code, m_seats in seats_by_prov.items():
        vmap = prov_votes.get(code, {})
        vt = prov_valid.get(code) if prov_valid is not None else None
        dist = dhondt_district(vmap, m_seats, threshold_pct=threshold_pct, valid_total=vt)
        for p, s in dist.items():
            totals[p] = totals.get(p, 0) + s
    return totals
