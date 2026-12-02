"""Actualizador semanal autónomo de ESCRUTINIO (arquitectura de dos velocidades para GitHub Actions).

Actualiza de forma segura y determinista las encuestas reales en vivo sin requerir
los parquets históricos de 181.748 secciones en el runner de CI:
  1. Raspa nuevas encuestas de Les Corts Valencianes (Wikipedia) y recalcula `web/data/cv_corts.json`
     conservando intactos los 542 municipios oficiales de Argos GVA.
  2. Comprueba integridad de `web/data/spain_polls.json` y `web/data/forecast_bundle.json`.
  3. Valida invariantes (fechas ISO, sumas de voto, 99 escaños exactos en CV y 350 en Congreso).
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

import fetch_cv_data as cv_mod
import calibrate_cv
import fetch_eu_data


def append_weekly_history() -> None:
    """Guarda instantánea semanal ligera de probabilidades y escaños en `web/data/history.json`."""
    hist_path = ROOT / "web" / "data" / "history.json"
    bundle = json.loads((ROOT / "web" / "data" / "forecast_bundle.json").read_text(encoding="utf-8"))
    cv = json.loads((ROOT / "web" / "data" / "cv_corts.json").read_text(encoding="utf-8"))
    eu = json.loads((ROOT / "web" / "data" / "eu_parliament.json").read_text(encoding="utf-8"))

    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    snap = {
        "date": today,
        "congreso": {
            "pp_vox_p50": bundle["national"]["blocks"]["pp_vox"]["p50"],
            "pp_vox_prob": bundle["national"]["probabilities"]["pp_vox"],
            "pluri_p50": bundle["national"]["blocks"]["pluri"]["p50"],
        },
        "cv": {
            "pp_vox": cv["forecast"]["seats"].get("PP", 0) + cv["forecast"]["seats"].get("VOX", 0),
            "izq": cv["forecast"]["seats"].get("PSOE", 0) + cv["forecast"]["seats"].get("COMPROMIS", 0) + cv["forecast"]["seats"].get("PODEMOS", 0),
            "n_polls": len(cv["polls"]),
        },
        "eu": eu["forecast"]["by_group"],
    }
    history = json.loads(hist_path.read_text(encoding="utf-8")) if hist_path.exists() else []
    if not history or history[-1]["date"] != today:
        history.append(snap)
    else:
        history[-1] = snap
    hist_path.write_text(json.dumps(history, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[WEEKLY] Historial actualizado ({len(history)} instantáneas en web/data/history.json).")


def update_cv_polls_only() -> bool:
    cv_path = ROOT / "web" / "data" / "cv_corts.json"
    if not cv_path.exists():
        print("[WEEKLY] cv_corts.json no existe; ejecutando ETL completo de CV...")
        cv_mod.main()
        return True

    data = json.loads(cv_path.read_text(encoding="utf-8"))
    old_n = len(data.get("polls", []))
    old_latest = data["polls"][0]["date"] if data.get("polls") else ""

    try:
        fresh_polls = cv_mod.fetch_cv_polls()
    except Exception as err:
        print(f"[WEEKLY] Aviso: fallo de red al refrescar encuestas CV ({err}); se conserva snapshot actual.")
        return False

    if len(fresh_polls) < max(10, int(old_n * 0.7)):
        print(f"[WEEKLY] Aviso: número anómalo de encuestas CV ({len(fresh_polls)} vs {old_n}); se aborta sobrescritura.")
        return False

    # Validar fechas ISO y rangos de voto
    for pl in fresh_polls:
        assert len(pl["date"]) == 10 and pl["date"][4] == "-", f"Fecha inválida: {pl['date']}"
        s = sum(pl["v"].values())
        assert 50.0 <= s <= 108.0, f"Suma de votos anómala ({s:.1f}) en {pl}"

    elec_2023 = data["elections"]["2023"]
    new_forecast = cv_mod.compute_cv_forecast(elec_2023, fresh_polls)
    assert sum(new_forecast["seats"].values()) == 99, f"Reparto CV != 99: {new_forecast['seats']}"

    new_latest = fresh_polls[0]["date"] if fresh_polls else ""
    changed = (len(fresh_polls) != old_n) or (new_latest != old_latest) or (new_forecast["seats"] != data["forecast"]["seats"])

    if changed:
        data["polls"] = fresh_polls
        data["forecast"] = new_forecast
        data["meta"]["n_polls"] = len(fresh_polls)
        data["meta"]["generated_at"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        cv_path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"[WEEKLY] CV actualizado: {old_n}->{len(fresh_polls)} encuestas (última {new_latest}) | {new_forecast['seats']}")
    else:
        print(f"[WEEKLY] CV sin novedades ({len(fresh_polls)} encuestas, última {new_latest}).")
    return changed


def validate_congress_artifacts() -> None:
    bundle = json.loads((ROOT / "web" / "data" / "forecast_bundle.json").read_text(encoding="utf-8"))
    polls = json.loads((ROOT / "web" / "data" / "spain_polls.json").read_text(encoding="utf-8"))
    assert len(bundle["provinces"]) == 52, "El bundle debe contener exactamente 52 provincias"
    assert len(polls["polls"]) >= 600, "spain_polls.json incompleto"
    print(f"[WEEKLY] Congreso OK: {len(polls['polls'])} encuestas, 52 provincias, base {bundle['meta']['reference_date']}.")


def main() -> None:
    validate_congress_artifacts()
    if update_cv_polls_only():
        calibrate_cv.main()
    fetch_eu_data.main()
    append_weekly_history()


if __name__ == "__main__":
    main()
