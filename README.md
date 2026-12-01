# ESCRUTINIO · Software algorítmico de predicción electoral para España (v2.1 · base 29-N 2026)

**Escrutinio** es un motor algorítmico de predicción electoral en Python (`/engine`) entrenado sobre **5 convocatorias generales completas a nivel sección censal (`2015-D`..`2023-J`, 181.748 secciones)**, actualizado a la **nueva base del 29-N 2026** (52 provincias desagregadas en espacio Log-Odds sobre las 36.512 secciones censales, reparto LOREG 2026 con Madrid 38 y Cádiz 8), 21 variables socioeconómicas del INE y **3.060 encuestas reales** (2.379 históricas 2011–2023 + 681 del ciclo 2023–2026 hasta el 29-N), con terminal analítico oscuro grafito (`/web`) desplegado en GitHub Pages.

- **Aplicación en vivo:** [hector-tajahuerce.github.io/escrutinio-espana](https://hector-tajahuerce.github.io/escrutinio-espana/)

## Arquitectura del repositorio

```text
escrutinio-espana/
├── engine/                       # Motor algorítmico Python v2.0 (offline / GitHub Actions)
│   ├── config/
│   │   ├── lineage.yaml          # Grafo de linaje de candidaturas y 6 espacios políticos estables
│   │   └── pipeline.yaml         # 5 generales (2015-D..2023-J), hiperparámetros y veda opcional
│   ├── data/
│   │   ├── processed/            # Escrutinio real 29-N 2026 (52 prov.) y reporte de backtesting OOS
│   │   └── raw/cis/              # Carpeta para depositar microdatos oficiales del CIS (.csv/.sav)
│   ├── src/escrutinio_engine/
│   │   ├── connectors/           # Interior (crosswalk + momentum), INE ADRH/Censo 2021, Encuestas, CIS
│   │   ├── models/               # Log-Odds + Voto Huérfano, Participación, Estructural, MRP, ML GBDT, Ensemble
│   │   ├── apportionment.py      # D'Hondt oficial LOREG (52 provincias, 350 escaños)
│   │   ├── backtest.py           # Backtesting temporal estricto (leave-one-election-out)
│   │   ├── eval_29n.py           # Validación prospectiva real fuera de muestra (29-N 2026)
│   │   └── pipeline.py           # Orquestador que exporta web/data/forecast_bundle.json
│   └── tests/                    # Pruebas unitarias pytest
├── web/                          # Terminal analítico oscuro grafito (HTML5 + CSS + ES Modules + Web Worker)
│   ├── data/                     # forecast_bundle.json + cartografía oficial (España y València) + encuestas
│   └── js/                       # 5 módulos puros: Pronóstico, Mapa, Simulador, Estratos/SHAP, Backtesting
├── scripts/                      # ETL reproducible y pruebas matemáticas Node.js
└── .github/workflows/            # CI (pytest + test_math.mjs) y despliegue automático de /web
```

## Validación fuera de muestra (Backtesting temporal estricto v2.0)

Cada convocatoria histórica (`2019-A`, `2019-N`, `2023-J`) se predice usando **exclusivamente** elecciones anteriores (`2015-D` en adelante), encuestas previas a la votación (con *house effects* calibrados solo sobre ventana preelectoral `<= 60` días de ciclos previos) y datos del INE coetáneos:

| Modelo | Peso OOS | MAE sección (pp) | RMSE sección (pp) | MAE provincia (pp) | MAE escaños | Desasignados | Cobertura IC 90 % |
|---|---:|---:|---:|---:|---:|---:|---:|
| Baseline (45d + swing proporcional) | Ref. | 2,979 | 4,065 | 2,258 | 6,82 | 19,7 | 84,5 % |
| M1 · Estructural Log-Odds (RidgeCV) | 10,0 % | 2,874 | 3,843 | 2,130 | **5,77** | **17,3** | 87,9 % |
| M2 · MRP censal Log-Odds (INE / CIS) | 66,1 % | 2,772 | 3,751 | **2,026** | 6,30 | 18,7 | **89,6 %** |
| M3 · ML GBDT Log-Odds + Voto Huérfano | 23,9 % | 2,803 | 3,782 | 2,042 | 5,80 | **17,3** | 88,6 % |
| **Ensemble v2.0 ponderado OOS** | **100,0 %** | **2,760** | **3,735** | **2,032** | **6,20** | **18,3** | **89,1 %** |

### Validación prospectiva real · Generales 29-N 2026 (52 provincias, 99,99 %)

- **Prueba ciega a 16 meses (sondeos congelados a julio de 2025, 0 datos de 2026):** `48 / 52` (`92,3 %`) ganadores provinciales acertados; PSOE `115` vs `116` real, VOX `54` vs `52` real, PP `140` (`IC 90 % 127–152`) vs `132` real.
- **Con medias pre-veda de noviembre de 2026:** el Ensemble obtiene **MAE `4,75` escaños** frente a **`5,25` escaños** del baseline 23-J (acertando ERC `11/11`, EH Bildu `7/7`, EAJ-PNV `3/3` y PSOE `115/116`).

## Ejecución local

```bash
# Pruebas matemáticas JS (Node >= 20)
node scripts/test_math.mjs

# Pruebas y entrenamiento del motor Python
pip install -e ./engine[dev]
pytest -q engine/tests
escrutinio-engine run --raw-dir /ruta/datos_raw --json-dir /ruta/encuestas_json

# Servir la interfaz localmente
python3 -m http.server 8443 --directory web
```

Para activar el modo MRP individual con microdatos oficiales del CIS, deposita los ficheros de barómetros del Banco de Datos del CIS (`.csv` o `.sav`) en `engine/data/raw/cis/`.
