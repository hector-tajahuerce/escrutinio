"""Conector de encuestas históricas (2011–2023) y recientes (2023–2025) con calibración temporal estricta."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

HIST_COL_MAP = {
    "PP": "PP",
    "PSOE": "PSOE",
    "VOX": "VOX",
    "PODEMOS": "UP",      # En historical_surveys_wide 2015–2023, 'PODEMOS' recoge UP/Sumar según ciclo
    "SUMAR": "SUMAR",
    "CS": "CS",
    "MP": "MP",
    "ERC": "ERC",
    "JXCAT-JUNTS": "JUNTS",
    "PNV": "PNV",
    "EH-BILDU": "BILDU",
    "BNG": "BNG",
    "CC-NC": "CC",
    "NA-SUMA": "NA+",
    "CUP": "CUP",
    "TE": "TE",
    "PRC": "PRC",
}

ELEC_ID_MAP = {
    "02-2011-11-20": "2011",
    "02-2015-12-20": "2015D",
    "02-2016-06-26": "2016J",
    "02-2019-04-28": "2019A",
    "02-2019-11-10": "2019N",
    "02-2023-07-24": "2023J",
}

ELEC_DATES_DEFAULT = {
    "2011": "2011-11-20",
    "2015D": "2015-12-20",
    "2016J": "2016-06-26",
    "2019A": "2019-04-28",
    "2019N": "2019-11-10",
    "2023J": "2023-07-23",
}


class SpanishPollsConnector:
    """Gestiona los 2.379 sondeos históricos (2011–2023) y 334 recientes (2023–2025) sin fuga temporal."""

    def __init__(self, hist_json: Path, live_polls_json: Path):
        self.hist_polls: List[dict] = []
        self.live_polls: List[dict] = []
        self.house_effects_23j: Dict[str, Dict[str, float]] = {}

        if hist_json.exists():
            raw_h = json.loads(hist_json.read_text(encoding="utf-8"))
            for row in raw_h:
                eid = ELEC_ID_MAP.get(str(row.get("id_elec", "")))
                if not eid:
                    continue
                date_str = str(row.get("fieldwork_end") or row.get("fieldwork_start") or "")[:10]
                if len(date_str) < 10:
                    continue
                votes: Dict[str, float] = {}
                for src_col, canon in HIST_COL_MAP.items():
                    val = row.get(src_col)
                    if isinstance(val, (int, float)) and val > 0:
                        # En el ciclo 2023-J, la columna PODEMOS del archivo histórico recoge Sumar/UP según fecha
                        target_k = "SUMAR" if (eid == "2023J" and src_col == "PODEMOS" and date_str >= "2023-05-01") else canon
                        votes[target_k] = votes.get(target_k, 0.0) + float(val)
                self.hist_polls.append({
                    "election_id": eid,
                    "date": date_str,
                    "firm": str(row.get("polling_firm") or "Desconocida"),
                    "n": int(row.get("sample_size") or 1000),
                    "v": votes,
                })

        if live_polls_json.exists():
            live_data = json.loads(live_polls_json.read_text(encoding="utf-8"))
            self.live_polls = live_data.get("polls", [])
            self.house_effects_23j = live_data.get("house_effects_23j", live_data.get("house_effects", {}))
            self.house_effects_29n = live_data.get("house_effects_29n", {})
            self.actual_29n = live_data.get("actual_29n", {})
        else:
            self.house_effects_29n = {}
            self.actual_29n = {}

    def calibrate_house_effects(
        self,
        prior_actuals: Dict[str, Dict[str, float]],
        prior_election_ids: List[str],
        max_days_before_election: int = 60,
    ) -> Dict[str, Dict[str, float]]:
        """Calibra el sesgo empírico por encuestadora usando EXCLUSIVAMENTE sondeos preelectorales
        (<= 60 días antes de la urna) de elecciones estrictamente anteriores al objetivo."""
        diffs: Dict[str, Dict[str, List[float]]] = {}
        for p in self.hist_polls:
            eid = p["election_id"]
            if eid not in prior_election_ids or eid not in prior_actuals:
                continue
            edate = ELEC_DATES_DEFAULT.get(eid)
            if edate:
                try:
                    age = (pd.Timestamp(edate) - pd.Timestamp(p["date"])).days
                    if age < 0 or age > max_days_before_election:
                        continue
                except Exception:
                    continue
            actual = prior_actuals[eid]
            firm = p["firm"]
            for party, poll_val in p["v"].items():
                if party in actual and actual[party] > 0.5 and poll_val > 0.5:
                    diffs.setdefault(firm, {}).setdefault(party, []).append(poll_val - actual[party])

        out: Dict[str, Dict[str, float]] = {}
        for firm, pmap in diffs.items():
            entry: Dict[str, float] = {}
            max_n = 0
            for party, vals in pmap.items():
                max_n = max(max_n, len(vals))
                # Shrinkage bayesiano empírico hacia 0 (acotado a ±2.5 pp para evitar sobrecorrección)
                k = len(vals)
                mean_bias = float(np.mean(vals))
                entry[party] = round(float(np.clip(mean_bias * (k / (k + 4.0)), -2.5, 2.5)), 3)
            entry["n"] = max_n
            out[firm] = entry
        return out

    def aggregate_for_election(
        self,
        election_id: str,
        cutoff_date: str,
        parties: List[str],
        house_effects: Optional[Dict[str, Dict[str, float]]] = None,
        half_life_days: int = 16,
        window_days: int = 90,
        apply_momentum: bool = True,
    ) -> Tuple[Dict[str, float], Dict[str, float], int]:
        """Agrega encuestas estrictamente anteriores a `cutoff_date` con decaimiento exponencial rápido,
        ponderación muestral sqrt(n), house effects y momentum de última quincena (sin fuga futura)."""
        source = self.live_polls if election_id == "LIVE" else [
            p for p in self.hist_polls if p["election_id"] == election_id
        ]
        cutoff_ts = pd.Timestamp(cutoff_date)
        lam = math.log(2.0) / max(4.0, float(half_life_days))

        valid_polls = []
        for p in source:
            try:
                pts = pd.Timestamp(p["date"])
            except Exception:
                continue
            age = (cutoff_ts - pts).days
            if 0 <= age <= window_days:
                valid_polls.append((age, p))

        if len(valid_polls) < 10:
            valid_polls = []
            for p in source:
                try:
                    age = (cutoff_ts - pd.Timestamp(p["date"])).days
                except Exception:
                    continue
                if 0 <= age <= 240:
                    valid_polls.append((age, p))

        means: Dict[str, float] = {}
        stds: Dict[str, float] = {}

        for party in parties:
            sw = 0.0
            sv = 0.0
            vals = []
            ws = []
            recent_vals, older_vals = [], []

            for age, p in valid_polls:
                raw = p["v"].get(party)
                if raw is None or raw <= 0.0:
                    continue
                val = float(raw)
                if house_effects and p["firm"] in house_effects and party in house_effects[p["firm"]]:
                    val = max(0.1, val - float(house_effects[p["firm"]][party]))
                w_time = math.exp(-lam * age)
                w_n = math.sqrt(max(400.0, min(6000.0, float(p.get("n") or 1000))) / 1000.0)
                w = w_time * w_n
                sw += w
                sv += w * val
                vals.append(val)
                ws.append(w)
                if age <= 14:
                    recent_vals.append(val)
                elif age <= 45:
                    older_vals.append(val)

            if sw > 0:
                mu = sv / sw
                # Momentum conservador de cierre de campaña (acotado a ±0.8 pp para no sobre-reaccionar a ruido)
                if apply_momentum and len(recent_vals) >= 4 and len(older_vals) >= 4:
                    mom = float(np.mean(recent_vals) - np.mean(older_vals))
                    mu = max(0.05, mu + float(np.clip(0.22 * mom, -0.8, 0.8)))
                means[party] = mu
                if len(vals) >= 2:
                    var = sum(w * (x - (sv / sw)) ** 2 for x, w in zip(vals, ws)) / sw
                    stds[party] = max(0.25, math.sqrt(var))
                else:
                    stds[party] = max(0.35, mu * 0.08)
            else:
                means[party] = 0.0
                stds[party] = 0.3

        return means, stds, len(valid_polls)

    def build_daily_forecast_series(
        self,
        parties: List[str],
        house_effects: Dict[str, Dict[str, float]],
        half_life_days: int = 45,
        step_days: int = 14,
    ) -> List[dict]:
        """Construye la serie temporal quincenal/diaria del agregado bayesiano desde julio 2023 hasta la última encuesta."""
        if not self.live_polls:
            return []
        dates = sorted(p["date"] for p in self.live_polls)
        start_dt = pd.Timestamp(dates[0]) + pd.Timedelta(days=30)
        end_dt = pd.Timestamp(dates[-1])

        series = []
        cur = start_dt
        while cur <= end_dt:
            dstr = cur.strftime("%Y-%m-%d")
            means, _, n_used = self.aggregate_for_election(
                "LIVE", dstr, parties, house_effects=house_effects,
                half_life_days=half_life_days, window_days=150,
            )
            if n_used >= 3:
                series.append({
                    "date": dstr,
                    "n_polls": n_used,
                    "shares": {p: round(means.get(p, 0.0), 2) for p in parties if means.get(p, 0.0) >= 0.1},
                })
            cur += pd.Timedelta(days=step_days)

        # Garantizar el último punto exacto en end_dt
        if not series or series[-1]["date"] != dates[-1]:
            means, _, n_used = self.aggregate_for_election(
                "LIVE", dates[-1], parties, house_effects=house_effects,
                half_life_days=half_life_days, window_days=180,
            )
            series.append({
                "date": dates[-1],
                "n_polls": n_used,
                "shares": {p: round(means.get(p, 0.0), 2) for p in parties if means.get(p, 0.0) >= 0.1},
            })

        return series
