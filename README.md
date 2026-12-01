# ESCRUTINIO · Software algorítmico de predicción electoral para España

**Escrutinio** es un motor algorítmico de predicción electoral en Python (`/engine`) entrenado sobre las **36.512 secciones censales de España**, estratos sociales del INE y encuestas históricas y vigentes, acompañado de una interfaz analítica estática (`/web`) desplegada en GitHub Pages.

- **Aplicación en vivo:** [hector-tajahuerce.github.io/escrutinio-espana](https://hector-tajahuerce.github.io/escrutinio-espana/)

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
├── web/                          # Interfaz estática del motor de predicción (HTML5 + CSS + ES Modules + Web Worker)
│   ├── data/                     # forecast_bundle.json + cartografía oficial (España y València) + encuestas
│   └── js/                       # Vistas de pronóstico, mapas SVG, gráficos y simulador Monte Carlo
├── scripts/                      # ETL reproducible y pruebas matemáticas Node.js
└── .github/workflows/            # CI (pytest + test_math.mjs) y despliegue automático de /web
```

## Validación fuera de muestra (Backtesting temporal estricto)

Cada convocatoria histórica (`2019-A`, `2019-N`, `2023-J`) se predice usando **exclusivamente** elecciones anteriores, encuestas previas a la votación (con *house effects* calibrados solo sobre ciclos previos) y datos del INE anteriores o coetáneos:

| Modelo | Peso OOS | MAE sección (pp) | MAE provincia (pp) | MAE escaños | Cobertura IC 90 % |
|---|---:|---:|---:|---:|---:|
| Baseline (encuestas + swing uniforme) | Referencia | 3,09 | 2,45 | 8,42 | 91,0 % |
| Modelo 1 · Estructural jerárquico | 36,3 % | 3,07 | 2,40 | 8,00 | 90,8 % |
| Modelo 2 · MRP censal (INE / CIS) | 25,2 % | 3,14 | 2,49 | 7,88 | 89,7 % |
| Modelo 3 · ML Gradient Boosting | 38,5 % | 3,06 | 2,39 | 7,83 | 90,8 % |
| **Ensemble ponderado OOS** | **100,0 %** | **3,04** | **2,40** | **8,13** | **91,2 %** |

## Las 5 vistas de la interfaz de predicción (`/web`)

1. **Pronóstico:** hemiciclo previsto (350 escaños) y evolución temporal 2023–2025, tabla de escaños con regleta de intervalo IC 90 %, aportación por modelo del ensemble, distribuciones Monte Carlo de mayorías y coaliciones viables con poder pivote de Shapley-Shubik.
2. **Mapa predictivo:** proyección interactiva sobre las 52 provincias (con Canarias, Ceuta y Melilla) y las 584 secciones censales de València con capas de ganador previsto, incertidumbre de vuelco, participación y cuota de partido.
3. **Simulador:** movilización diferencial por estrato social (±10 pp) y choques de encuestas (±5 pp) recalculados en vivo sobre 5.000 elecciones D'Hondt mediante Web Worker, comparando cada escenario frente al pronóstico base.
4. **Estratos y SHAP:** explicabilidad direccional SHAP de las 21 variables socioeconómicas del INE (Censo 2021 + ADRH 2024 + Padrón), matriz de clivajes entre partidos y perfiles sociodemográficos de votante (MRP).
5. **Backtesting:** pesos aprendidos fuera de muestra, comparativa de todos los modelos frente al baseline, desglose por ciclo histórico, emparejamiento exacto del crosswalk censal (98,8 %–99,96 %) y sesgos empíricos por encuestadora.

## Ejecución local

```bash
# Pruebas del motor web (Node >= 20)
node scripts/test_math.mjs

# Pruebas y ejecución del motor Python
pip install -e ./engine[dev]
pytest -q engine/tests
escrutinio-engine run --raw-dir /ruta/datos_raw --json-dir /ruta/encuestas_json

# Servir la interfaz localmente
python3 -m http.server 8442 --directory web
```

Para activar el modo MRP individual con microdatos oficiales del CIS, deposita los ficheros de barómetros del Banco de Datos del CIS (`.csv` o `.sav`) en `engine/data/raw/cis/`.
