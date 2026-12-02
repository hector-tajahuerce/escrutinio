"""Pruebas unitarias del motor predictivo ESCRUTINIO Engine."""

from pathlib import Path

import numpy as np
import pandas as pd

from escrutinio_engine.apportionment import (
    OFFICIAL_SEATS_2023,
    OFFICIAL_SEATS_CV_CORTS,
    allocate_congress,
    allocate_les_corts,
    compute_last_seat_margin,
    dhondt_district,
)
from escrutinio_engine.connectors.interior import align_sections_crosswalk
from escrutinio_engine.eval_29n import evaluate_29n_out_of_sample
from escrutinio_engine.lineage import PartyLineage
from escrutinio_engine.models.ensemble import optimize_ensemble_weights
from escrutinio_engine.models.features import solve_logit_shift
from escrutinio_engine.models.turnout import TurnoutStageModel

ENGINE_DIR = Path(__file__).resolve().parents[1]


def test_lineage_canonicalize_and_spaces():
    lin = PartyLineage.from_yaml(ENGINE_DIR / "config" / "lineage.yaml")
    assert lin.canonicalize("PSC-PSOE", "Partit dels Socialistes") == "PSOE"
    assert lin.canonicalize("SUMAR-COMPROMÍS", "") == "SUMAR"
    assert lin.canonicalize("PP-FORO", "") == "PP"
    assert lin.canonicalize("JXCAT-JUNTS", "") == "JUNTS"
    assert lin.party_space("PODEMOS") == "izquierda_alternativa"
    assert lin.party_space("SALF") == "derecha_radical"


def test_lineage_inheritance_respects_regional_bounds():
    lin = PartyLineage.from_yaml(ENGINE_DIR / "config" / "lineage.yaml")
    prev = pd.DataFrame({
        "prov_code": ["08", "28"],
        "sh_SUMAR": [14.0, 15.0],
        "sh_UP": [12.0, 10.0],
        "sh_ERC": [13.0, 0.0],
    })
    priors = lin.inherited_prior_shares(prev, ["PODEMOS", "ERC"])
    assert priors["prior_PODEMOS"].iloc[0] > 10.0
    assert priors["prior_ERC"].iloc[0] == 13.0
    assert priors["prior_ERC"].iloc[1] == 0.0  # ERC restringido a Cataluña


def test_dhondt_basic_and_threshold():
    res = dhondt_district({"A": 100000, "B": 60000, "C": 2500}, seats=5, threshold_pct=3.0, valid_total=162500)
    assert sum(res.values()) == 5
    assert "C" not in res  # < 3% barrera legal
    assert res["A"] == 3 and res["B"] == 2


def test_crosswalk_exact_and_fallback():
    prev = pd.DataFrame({
        "tract_code": ["4625001001", "4625001002"],
        "prov_code": ["46", "46"],
        "mun_code": ["46250", "46250"],
        "validos": [500.0, 500.0],
        "sh_PP": [40.0, 30.0],
    })
    target = pd.DataFrame({
        "tract_code": ["4625001001", "4625001099"],  # 1 exacta, 1 nueva en mismo distrito
        "prov_code": ["46", "46"],
        "mun_code": ["46250", "46250"],
    })
    aligned, stats = align_sections_crosswalk(prev, target, ["sh_PP"])
    assert stats["exact_match_pct"] == 50.0
    assert stats["district_fallback"] == 1
    assert aligned["sh_PP"].iloc[0] == 40.0
    assert abs(aligned["sh_PP"].iloc[1] - 35.0) < 1e-6


def test_ensemble_optimizer_prefers_better_model():
    rng = np.random.default_rng(7)
    actual = rng.uniform(10, 40, size=(200, 3))
    w = np.ones(200)
    oos = {
        "structural": actual + rng.normal(0, 0.5, size=(200, 3)),
        "mrp": actual + rng.normal(0, 3.0, size=(200, 3)),
        "ml": actual + rng.normal(0, 2.5, size=(200, 3)),
    }
    weights = optimize_ensemble_weights(oos, actual, w, min_weight=0.10)
    assert abs(sum(weights.values()) - 1.0) < 1e-3
    assert weights["structural"] > weights["mrp"]
    assert weights["structural"] > weights["ml"]


def test_solve_logit_shift_preserves_target_mean_and_bounds():
    prior = np.array([5.0, 20.0, 50.0, 80.0])
    w = np.array([1000.0, 2000.0, 2000.0, 1000.0])
    mask = np.ones(4, dtype=bool)
    shifted = solve_logit_shift(prior, w, target_nat_pct=45.0, mask=mask)
    assert np.all(shifted > 0.0) and np.all(shifted < 95.0)
    assert abs(float(np.dot(shifted, w) / w.sum()) - 45.0) < 0.05


def test_eval_29n_reproducible():
    root = ENGINE_DIR.parent
    res = evaluate_29n_out_of_sample(
        root / "web" / "data" / "forecast_bundle.json",
        root / "web" / "data" / "spain_elections.json",
        ENGINE_DIR / "data" / "processed" / "resultados_29n_2026.json",
        write_into_bundle=False,
    )
    assert res["blind_jul25"]["winner_total"] == 52
    assert res["blind_jul25"]["winner_hits"] >= 45
    assert res["preveda_nov26"]["ensemble"]["seat_mae_major"] <= res["preveda_nov26"]["baseline"]["seat_mae_major"]


def test_les_corts_5pct_regional_threshold_and_last_seat():
    prov_votes = {
        "03": {"PP": 320000, "PSOE": 245000, "COMPROMIS": 85000, "VOX": 100000, "PODEMOS": 31000},
        "12": {"PP": 105000, "PSOE": 90000, "COMPROMIS": 38000, "VOX": 38000, "PODEMOS": 9000},
        "46": {"PP": 450000, "PSOE": 360000, "COMPROMIS": 230000, "VOX": 170000, "PODEMOS": 48000},
    }
    prov_valid = {"03": 830000, "12": 295000, "46": 1330000}
    out = allocate_les_corts(prov_votes, prov_valid, OFFICIAL_SEATS_CV_CORTS, threshold_pct=5.0)
    assert sum(out["totals"].values()) == 99
    assert "PODEMOS" not in out["totals"]  # ~3.58% < 5% autonómico

    # Subiendo PODEMOS por encima del 5 % autonómico entra de golpe con varios escaños
    prov_votes_5 = {k: {**v, "PODEMOS": v["PODEMOS"] * 1.5} for k, v in prov_votes.items()}
    out_5 = allocate_les_corts(prov_votes_5, prov_valid, OFFICIAL_SEATS_CV_CORTS, threshold_pct=5.0)
    assert sum(out_5["totals"].values()) == 99
    assert out_5["totals"].get("PODEMOS", 0) >= 4

    margin = compute_last_seat_margin(prov_votes["46"], seats=40, threshold_pct=0.0, valid_total=prov_valid["46"])
    assert margin is not None and margin["votes_needed"] >= 0 and margin["pp_needed"] >= 0


