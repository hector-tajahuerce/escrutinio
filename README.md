# ESCRUTINIO // TTY (`v4.0`)

Terminal predictiva electoral 100 % en navegador (**ASCII / Half-Block `▀▄█` / Braille interactivo**) para el **Congreso de los Diputados (350 escaños · 52 provincias)**, **Les Corts Valencianes (99 escaños · 542 municipios · 33 comarcas · umbral 5 %)** y el **Parlamento Europeo (61 eurodiputados · circunscripción única)**.

**Demo en vivo:** https://hector-tajahuerce.github.io/escrutinio-espana/  
*(Vista de escritorio congelada en [`legacy.html`](https://hector-tajahuerce.github.io/escrutinio-espana/legacy.html).)*

---

## Arquitectura

- **Interfaz única tipo `tmux` (`web/index.html`, `web/js/terminal.js`, `web/js/ascii-charts.js`)**:
  - Panel izquierdo (`tty`): shell real con autocompletado `Tab`, historial `↑↓`, atajos (`Ctrl+L`, `Ctrl+C`, `Ctrl+U`, `Ctrl+B z`) y URL compartible (`share`).
  - Panel derecho (`viewport`): gráficos generados en caracteres puros — hemiciclo simétrico de `350` o `99` puntos `●`, mapa de las 52 provincias rasterizado en vivo desde TopoJSON con clics interactivos, curvas temporales en Unicode Braille `2×4`, histogramas Monte Carlo (`▁▂▃▄▅▆▇█`), curvas de umbral del 5 % y SHAP divergente.
- **Motor Congreso (`engine/`)**: Ensemble calibrado fuera de muestra (`Log-Odds + Estructural con flujos + MRP censal INE + GBDT`) sobre `36.512` secciones censales y `681` encuestas reales, anclado al 29-N 2026 (`LOREG 2026`: Madrid `38`, Cádiz `8`). Validación ciega 29-N: `48/52` provincias acertadas (`MAE 2,03 pp` OOS).
- **Motor Comunitat Valenciana (`scripts/fetch_cv_data.py` → `web/data/cv_corts.json`)**:
  - Histórico oficial `2015`, `2019` y `2023` de los `542` municipios desde `dadesobertes.gva.es` (Argos GVA) + `45` encuestas autonómicas reales (`2023–2026`).
  - Regla exacta de la Ley Electoral Valenciana (`5 %` sobre votos válidos de toda la Comunitat antes del reparto D'Hondt en Alacant `35`, Castelló `24` y València `40`; mayoría absoluta `50`).
- **Capas contextuales reproducibles y cron autónomo**:
  - `scripts/ingest_sepe_mitma.py` (paro registrado municipal SEPE + alquiler €/m² MIVAU/MITMA) y `scripts/ingest_cis_microdata.py` (microdatos CIS → tabla postestratificada ligera).
  - `.github/workflows/forecast-and-deploy.yml`: actualización semanal automática los lunes a las `06:00 UTC` mediante `scripts/weekly_update.py`, tests `pytest` + `test_math.mjs` y despliegue automático en GitHub Pages.

---

## Comandos principales

| Comando | Descripción |
|---|---|
| `scope congreso` / `scope cv` | Alterna entre Congreso (`350`) y Les Corts Valencianes (`99`) |
| `forecast` | Pronóstico y hemiciclo ASCII del ámbito activo |
| `map [diff \| PSOE \| valencia]` | Mapa ASCII interactivo (reacciona en vivo a `swing`/`mob`) |
| `prov <nombre>` / `provs [--ccaa X] [--sort margin]` | Reparto D'Hondt provincial o tabla filtrada de las 52 provincias |
| `marginal [--votes]` | Ranking de últimos escaños más baratos de voltear en votos y pp |
| `umbral5 [PODEMOS \| SALF]` | Curva de salto del umbral del 5 % autonómico en Les Corts |
| `mun <municipio>` | Histórico oficial Argos GVA (`2015–2023`) y proyección de los 542 municipios CV |
| `swing PP +2 PSOE -1.5` / `mob jovenes +6` | Simulación Monte Carlo (`5.000` iteraciones) con recálculo vivo del mapa |
| `mc [N] [--method sainte-lague] [--threshold 0]` | Simulación con reglas electorales personalizadas |
| `pact PP+VOX` / `diff 23J` | Pactómetro Shapley-Shubik/Banzhaf y comparativa histórica |
| `series` / `polls [casa]` / `shap <P>` / `backtest` | Tendencias Braille, encuestas reales, SHAP INE y validación OOS |
| `share` / `export json\|csv` / `render ascii\|svg` / `reset` | Enlace compartible de escenario, descarga y restauración |

---

## Pruebas locales

```bash
# Validar sintaxis JS y suite matemática (Congreso 23-J/29-N + Les Corts 2023 + último escaño)
for f in web/js/*.js; do node --check "$f"; done
node scripts/test_math.mjs

# Probar motor Python (requiere pip install -e ./engine[dev])
pytest -q engine/tests

# Servir en local
python3 -m http.server 8080 --directory web
```
