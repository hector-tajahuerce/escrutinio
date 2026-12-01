# Microdatos de Barómetros del CIS (Capa MRP)

Coloca en esta carpeta los ficheros oficiales de microdatos descargados del **Banco de Datos del CIS** (`https://www.cis.es/catalogo-estudios/resultados-definidos/barometros`), en formato `.csv` o `.sav` (SPSS).

## Columnas reconocidas automáticamente
El conector `engine/src/escrutinio_engine/connectors/cis_mrp.py` detecta automáticamente las variables estándar de los barómetros mensuales del CIS:
- **Edad:** `EDAD` (numérica, agrupada en 18–29, 30–44, 45–64, 65+)
- **Sexo:** `SEXO` (`1` Hombre, `2` Mujer)
- **Nivel de estudios:** `ESTUDIOS` / `NIVELEST` (agrupado en primaria/sin estudios, secundaria/FP, universitarios)
- **Tamaño de hábitat:** `TAMUNI` (rural <10k, intermedio 10k–100k, urbano >100k)
- **Provincia / CC. AA.:** `PROV` / `CCAA`
- **Intención de voto + simpatía:** `INTENCIONG`, `INTENCIONGR`, `SIMPATIA`
- **Recuerdo de voto:** `RECUERDO`

## Comportamiento cuando la carpeta está vacía
Si no hay archivos `.csv` o `.sav` en esta carpeta, el motor **no inventa microdatos**: registra explícitamente `cis_mode: "ecological_poststratification"` y ejecuta una postestratificación multinivel basada en la estructura censal oficial del INE por sección (edad × renta × estudios × hábitat) calibrada con los perfiles agregados de las elecciones previas y las encuestas vigentes. En cuanto se añade cualquier barómetro real del CIS aquí, el pipeline cambia automáticamente a `cis_mode: "cis_individual_mrp"`.
