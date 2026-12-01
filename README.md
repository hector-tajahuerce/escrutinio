# ESCRUTINIO · Software algorítmico de inteligencia electoral para España

**Escrutinio** combina un motor predictivo en Python (`/engine`) entrenado sobre las **~36.500 secciones censales de España** con una estación analítica web estática (`/web`) sin backend, desplegable en GitHub Pages.

- **Aplicación web:** [hector-tajahuerce.github.io/escrutinio-espana](https://hector-tajahuerce.github.io/escrutinio-espana/)

## Arquitectura del repositorio

```text
escrutinio-espana/
├── engine/                       # Motor algorítmico Python (offline / GitHub Actions)
│   ├── config/
│   │   ├── lineage.yaml          # Grafo de linaje de candidaturas y 6 espacios políticos estables
│   │   └── pipeline.yaml         # Configuración genérica de elecciones, macro y veda opcional
│   ├── data/raw/cis/             # Carpeta para depositar microdatos oficiales del CIS (.csv/.sav)
│   ├── src/escrutinio_engine/
│   │   ├── connectors/           # Interior (secciones + crosswalk), INE ADRH/Censo 2021, Encuestas, CIS
│   │   ├── models/               # Baseline, Participación (Etapa 1), Estructural, MRP, ML (SHAP), Ensemble
│   │   ├── apportionment.py      # D'Hondt oficial LOREG (52 provincias, 350 escaños)
│   │   ├── backtest.py           # Backtesting temporal estricto (leave-one-election-out)
│   │   └── pipeline.py           # Orquestador que exporta web/data/forecast_bundle.json
│   └── tests/                    # Pruebas unitarias pytest
├── web/                          # Estación analítica estática (HTML5 + CSS + ES Modules + Web Worker)
│   ├── data/                     # Datasets oficiales verificados + forecast_bundle.json
│   └── js/                       # Cartografía SVG, gráficos analíticos, motor matemático y CSV importer
├── scripts/                      # ETL reproducible y pruebas unitarias Node.js (test_math.mjs)
└── .github/workflows/            # CI (pytest + test_math.mjs) y despliegue automático de /web
```

## Validación fuera de muestra (Backtesting temporal estricto)

Cada convocatoria histórica (`2019-A`, `2019-N`, `2023-J`) se predijo utilizando **exclusivamente** elecciones anteriores, encuestas anteriores a la votación (con *house effects* calibrados solo sobre ciclos previos) y datos del INE anteriores o coetáneos:

| Modelo | Peso OOS | MAE sección (pp) | MAE provincia (pp) | MAE escaños | Cobertura IC 90% |
|---|---:|---:|---:|---:|---:|
| Baseline (encuestas + swing uniforme) | Referencia | 3,09 | 2,45 | 8,42 | 91,0 % |
| Modelo 1 · Estructural jerárquico | 36,3 % | 3,07 | 2,40 | 8,00 | 90,8 % |
| Modelo 2 · MRP censal (INE / CIS) | 25,2 % | 3,14 | 2,49 | 7,88 | 89,7 % |
| Modelo 3 · ML Gradient Boosting | 38,5 % | 3,06 | 2,39 | 7,83 | 90,8 % |
| **Ensemble ponderado OOS** | **100,0 %** | **3,04** | **2,40** | **8,13** | **91,2 %** |

## Los 5 módulos de la estación web (`/web`)

1. **Territorio y targeting:** Mapa interactivo de 52 provincias (con recuadro de Canarias y Ceuta/Melilla), zoom pan/zoom a las **584 secciones censales de València** y buscador de los **8.183 municipios de España**, cruzados con INE ADRH 2024, regresión lineal OLS y Targeting Score.
2. **Predicción algorítmica (Ensemble · 8 salidas):** Predicción central con IC 90%, mapa predictivo e incertidumbre por provincia y sección censal de València, probabilidades de mayorías enlazadas al Módulo 4, explicabilidad direccional SHAP, perfiles de votante MRP, panel de backtesting y pesos OOS, serie temporal 2023–2025 y simulador de escenarios en vivo (movilización por estratos + choques de encuesta en Web Worker).
3. **Inferencia ecológica y volatilidad:** Matrices de transferencia de voto (Goodman ponderado + IPF restringido), volatilidad de Pedersen, nacionalización territorial de Jones & Mainwaring y curva urbano–rural real sobre 8.183 municipios.
4. **Ingeniería electoral y poder de coalición:** Simulador de reformas LOREG (D'Hondt, Sainte-Laguë, Hare, Droop, FPTP; 52 provincias / 19 CC. AA. / circunscripción única; barrera 0–5 %; 300–450 escaños) con índices de Gallagher, Loosemore-Hanby, Laakso-Taagepera y malapportionment, junto con **Banzhaf, Shapley-Shubik, Coaliciones Mínimas Ganadoras (MWC)** y plano ideológico 2D.
5. **Auditoría forense electoral + importador CSV:** Test χ² de Benford del segundo dígito (2BL, Mebane) con verificación automática de rango logarítmico (cautela de Deckert et al., 2011), huella de Klimek et al. (PNAS), Z-scores contextuales intra-ámbito e importador CSV para auditar cualquier recuento propio + exportación de informe técnico en Markdown.

## Ejecución local

```bash
# 1. Pruebas matemáticas JS (Node >= 20)
node scripts/test_math.mjs

# 2. Pruebas y ejecución del motor Python
pip install -e ./engine[dev]
pytest -q engine/tests
escrutinio-engine run --raw-dir /ruta/datos_raw --json-dir /ruta/encuestas_json

# 3. Servir la interfaz web localmente
python3 -m http.server 8441 --directory web
```

Para activar el modo MRP individual con microdatos oficiales del CIS, descarga los ficheros de barómetros del Banco de Datos del CIS (`.csv` o `.sav`) y deposítalos en `engine/data/raw/cis/`.

## Fuentes oficiales

- **Ministerio del Interior (Infoelectoral vía `pollspaindata`):** escrutinios oficiales por mesa y provincia (2011–2023) y serie histórica de sondeos.
- **INE (ADRH 2015–2024, Padrón y Censo 2021 vía `ineAtlas`):** renta, fuentes de ingreso, desigualdad (Gini/P80-P20), estructura de edad, educación superior, tasa de paro censal y régimen de tenencia de vivienda por sección censal.
- **Ayuntamiento de València (Geoportal) e IGN (`es-atlas`):** cartografía oficial de 52 provincias y 584 secciones censales.
