# ESCRUTINIO // TTY (`v4.0`)

Multi-level electoral intelligence engine and zero-dependency browser terminal (**ASCII / Half-Block / Unicode Braille**) covering the **Spanish Congress (`350` seats · `52` provinces)**, **Les Corts Valencianes (`99` seats · `542` municipalities · `33` comarcas · `5%` regional cliff)**, and the **European Parliament (`61` MEPs · single national district)**.

- **Live Terminal:** [hector-tajahuerce.github.io/escrutinio-espana](https://hector-tajahuerce.github.io/escrutinio-espana/)
- **Legacy Desktop View:** [`legacy.html`](https://hector-tajahuerce.github.io/escrutinio-espana/legacy.html)

---

## Executive Overview

ESCRUTINIO pairs a Python statistical and geospatial data pipeline with an interactive `tmux`-inspired analytical terminal in the browser. It translates heterogeneous public datasets (census microdata, municipal labor statistics, housing prices, historical election returns, and polling feeds) into out-of-sample validated forecasts, ecological transfer estimates, and counterfactual Monte Carlo seat simulations.

---

## Data Pipelines & Multi-Scope Coverage

- **Spanish Congress (`engine/`):**
  - Calibrated Structural + MRP + GBDT ensemble anchored to the `29-N 2026` baseline (`LOREG 2026`: Madrid `38`, Cádiz `8`).
  - Integrates `36,512` INE census sections and `681` real polls.
- **Les Corts Valencianes (`scripts/fetch_cv_data.py` → `web/data/cv_corts.json`):**
  - Official `2015`, `2019`, and `2023` municipal returns across `542` municipalities from `dadesobertes.gva.es` (Argos GVA), aggregated across `33` comarcas, combined with `40` validated regional polls (`2023–2026`).
  - Exact implementation of the Valencian Electoral Law (`5%` regional threshold over total valid votes across the Comunitat before provincial D'Hondt allocation in Alacant `35`, Castelló `24`, and València `40`; majority `50`).
- **Contextual Socioeconomic & Survey Layers:**
  - `scripts/ingest_sepe_mitma.py`: Municipal registered unemployment (`8,135` SEPE municipalities, Dec 2025) and rental pricing (`€/m²`, MIVAU/MITMA).
  - `scripts/ingest_cis_microdata.py`: CIS survey microdata compressed into poststratification tables.

---

## Out-of-Sample Validation

- **Congreso (`29-N 2026` blind backtest):** `48/52` provinces correctly called, `2.03 pp` out-of-sample MAE.
- **Les Corts Valencianes (`2015 → 2019` and `2019 → 2023` walk-forward):** `0.87 pp` provincial MAE (`0.58` seat MAE).

---

## Architecture & Autonomous CI/CD

- **Single-screen `tmux` layout (`web/index.html`, `web/js/terminal.js`, `web/js/ascii-charts.js`):**
  - Left pane (`tty`): interactive shell with `Tab` autocomplete, `↑↓` history, keyboard shortcuts (`Ctrl+L`, `Ctrl+C`, `Ctrl+U`, `Ctrl+B z`), Markdown briefing export (`brief`), and shareable scenario URLs (`share`).
  - Right pane (`viewport`): pure-character interactive charts rendered live — symmetric `350`/`99`-seat hemicycles, TopoJSON-rasterized 52-province clickable map, `2×4` Unicode Braille time series, Monte Carlo seat histograms, `5%` threshold jump curves, and divergent SHAP attribution bars.
- **Autonomous Weekly Pipeline (`.github/workflows/forecast-and-deploy.yml`):**
  - Runs every Monday at `06:00 UTC` via `scripts/weekly_update.py` to refresh polling data, executes `pytest` (`engine/tests`) and JavaScript math tests (`scripts/test_math.mjs`), and deploys `/web` to GitHub Pages.

---

## Core Terminal Commands

| Command | Description |
| :--- | :--- |
| `scope congreso` / `scope cv` / `scope eu` | Switch between Congress (`350`), Les Corts Valencianes (`99`), and EU Parliament (`61`) |
| `forecast` | Forecast summary and ASCII hemicycle for the active scope |
| `map [diff \| PSOE \| valencia]` | Interactive half-cell ASCII map (updates live under `swing` / `mob`) |
| `prov <name>` / `provs [--ccaa X] [--sort margin]` | Provincial D'Hondt breakdown or filterable 52-province table |
| `marginal [--votes]` | Closest last-seat flips ranked by vote and percentage-point margin |
| `umbral5 [PODEMOS \| SALF]` | `5%` regional threshold cliff sensitivity curve in Les Corts |
| `mun <municipality>` / `comarca <name>` | Official Argos GVA history (`2015–2023`) and projections for Valencian municipalities/comarcas |
| `swing PP +2 PSOE -1.5` / `mob jovenes +6` | Live `5,000`-iteration Monte Carlo simulation with instant map & seat recalculation |
| `mc [N] [--method sainte-lague] [--threshold 0]` | Custom electoral rule simulation (`D'Hondt` vs `Sainte-Laguë`, arbitrary threshold) |
| `pact PP+VOX` / `diff 23J` | Coalition majority & Shapley-Shubik / Banzhaf power index / historical diff |
| `series` / `polls [pollster]` / `shap <P>` / `backtest` | Braille polling trends, raw polls, INE SHAP drivers, and OOS validation metrics |
| `brief` / `share` / `export json\|csv` / `theme` | Executive Markdown report, shareable state URL, data export, and terminal themes |

---

## Local Verification & Serving

```bash
# Validate JS syntax and math verification suite (Congreso + Les Corts + marginal seats)
for f in web/js/*.js; do node --check "$f"; done
node scripts/test_math.mjs

# Run Python engine tests (requires pip install -e ./engine[dev])
pytest -q engine/tests

# Serve locally
python3 -m http.server 8080 --directory web
```
