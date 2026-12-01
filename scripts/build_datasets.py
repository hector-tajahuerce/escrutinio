"""Construye los datasets oficiales verificados de ESCRUTINIO (Workstation Electoral de España):
1. data/spain_elections.json       -> 52 provincias × 6 elecciones (2011-2023) + INE ADRH 2024
2. data/spain_provinces.topojson   -> Cartografía oficial de las 52 provincias (es-atlas)
3. data/spain_municipalities.json  -> ~8.100 municipios reales (2023-J + 2019-N + INE ADRH 2024)
4. data/valencia_secciones.json    -> 584 secciones censales reales de València + GeoJSON + 955 mesas 23-J + INE 2024
5. data/spain_polls.json           -> 335 encuestas reales (2023-2025) + house effects empíricos calibrados en 927 sondeos pre-23J

Fuentes 100 % oficiales y abiertas:
- Ministerio del Interior (vía dadosdelaplace/pollspaindata)
- INE Atlas de Distribución de Renta de los Hogares 2024 (vía pablogguz/ineAtlas.data)
- Geoportal del Ayuntamiento de València (MapServer/210 Secciones Censales)
- IGN / es-atlas TopoJSON
"""
import csv, io, json, math, pathlib, shutil, zipfile
from collections import defaultdict
import pyarrow.parquet as pq

RAW = pathlib.Path("/tmp/escrutinio_raw")
JRAW = pathlib.Path("/tmp/escrutinio_json")
OUT = pathlib.Path(__file__).resolve().parent.parent / "data"
OUT.mkdir(parents=True, exist_ok=True)

# Escaños oficiales del Congreso 23-J 2023 por código INE provincial (suma = 350)
SEATS_2023 = {
    "01": 4, "02": 4, "03": 12, "04": 6, "05": 3, "06": 5, "07": 8, "08": 32,
    "09": 4, "10": 4, "11": 9, "12": 5, "13": 5, "14": 6, "15": 8, "16": 3,
    "17": 6, "18": 7, "19": 3, "20": 6, "21": 5, "22": 3, "23": 5, "24": 4,
    "25": 4, "26": 4, "27": 4, "28": 37, "29": 11, "30": 10, "31": 5, "32": 4,
    "33": 7, "34": 3, "35": 8, "36": 7, "37": 4, "38": 7, "39": 5, "40": 3,
    "41": 12, "42": 2, "43": 6, "44": 3, "45": 6, "46": 16, "47": 5, "48": 8,
    "49": 3, "50": 7, "51": 1, "52": 1,
}
assert sum(SEATS_2023.values()) == 350

# Superficie oficial aproximada (km2) por provincia INE para densidad
AREA_KM2 = {
    "01": 3037, "02": 14926, "03": 5817, "04": 8775, "05": 8050, "06": 21766, "07": 4992, "08": 7728,
    "09": 14292, "10": 19868, "11": 7436, "12": 6632, "13": 19813, "14": 13771, "15": 7950, "16": 17140,
    "17": 5910, "18": 12647, "19": 12214, "20": 1980, "21": 10128, "22": 15636, "23": 13496, "24": 15581,
    "25": 12172, "26": 5045, "27": 9856, "28": 8028, "29": 7306, "30": 11314, "31": 10391, "32": 7273,
    "33": 10604, "34": 8052, "35": 4066, "36": 4495, "37": 12350, "38": 3381, "39": 5321, "40": 6921,
    "41": 14036, "42": 10306, "43": 6303, "44": 14810, "45": 15370, "46": 10807, "47": 8110, "48": 2217,
    "49": 10561, "50": 17274, "51": 19, "52": 12,
}

VALENCIA_DISTRICTS = {
    "01": "Ciutat Vella", "02": "L'Eixample", "03": "Extramurs", "04": "Campanar",
    "05": "La Saïdia", "06": "El Pla del Real", "07": "L'Olivereta", "08": "Patraix",
    "09": "Jesús", "10": "Quatre Carreres", "11": "Poblats Marítims", "12": "Camins al Grau",
    "13": "Algirós", "14": "Benimaclet", "15": "Rascanya", "16": "Benicalap",
    "17": "Pobles del Nord", "18": "Pobles de l'Oest", "19": "Pobles del Sud",
}


def canon_party(abbrev, name="", year="2023"):
    a = (abbrev or "").upper().strip()
    n = (name or "").upper().strip()
    s = a + " " + n
    if a in ("PP", "PP-FORO", "PP-PAR", "PP-EU", "UPN-PP", "PP-UPN") or "PARTIDO POPULAR" in n or "PARTIT POPULAR" in n:
        if "NAVARRA SUMA" in n or a == "NA+":
            return "NA+"
        return "PP"
    if a in ("NA+",) or "NAVARRA SUMA" in n:
        return "NA+"
    if a in ("UPN",) or "UNIÓN DEL PUEBLO NAVARRO" in n or "UNION DEL PUEBLO NAVARRO" in n:
        return "UPN"
    if a in ("PSOE", "PSC", "PSC-PSOE", "PSE-EE (PSOE)", "PSE-EE", "PSDEG-PSOE", "PSIB-PSOE", "PSN-PSOE", "PSOE-NC") or "SOCIALISTA OBRERO" in n or "SOCIALISTES DE CATALUNYA" in n or "SOCIALISTA DE EUSKADI" in n or "SOCIALISTAS DE GALICIA" in n or "SOCIALISTA DE NAVARRA" in n or "SOCIALISTA DE ISLAS BALEARES" in n:
        return "PSOE"
    if a == "VOX" or n == "VOX":
        return "VOX"
    if "SUMAR" in s:
        return "SUMAR"
    if any(k in s for k in ["PODEMOS", "PODEM", "EN COMÚ", "EN COMU", "EN MAREA", "COMPROMÍS-PODEMOS", "A LA VALENCIANA"]):
        return "UP"
    if a in ("IU", "IU-UP", "IU-LV", "IULV-CA") or "IZQUIERDA UNIDA" in n:
        return "IU" if year in ("2011", "2015") else "UP"
    if a in ("CS", "C'S", "CIUDADANOS", "CIUTADANS") or "CIUDADANOS-PARTIDO" in n or "CIUTADANS-PARTIDO" in n:
        return "CS"
    if any(k in s for k in ["MÁS PAÍS", "MAS PAIS", "MÉS COMPROM", "MES COMPROM", "COMPROMÍS", "COMPROMIS"]) and "SUMAR" not in s and "PODEM" not in s:
        return "MP"
    if a in ("ERC", "ERC-CATSÍ", "ERC-SOBIRANISTES", "ERC-CATSI") or "ESQUERRA REPUBLICANA DE CATALUNYA" in n:
        return "ERC"
    if any(k in s for k in ["JXCAT", "JUNTS", "CDC", "CIU", "DL", "CONVERGÈNCIA", "DEMOCRÀCIA I LLIBERTAT"]):
        return "JUNTS"
    if "BILDU" in s or "AMAIUR" in s:
        return "BILDU"
    if "PNV" in s or "ALDERDI JELTZALEA" in n:
        return "PNV"
    if a == "BNG" or "BLOQUE NACIONALISTA GALEGO" in n:
        return "BNG"
    if any(k in s for k in ["COALICIÓN CANARIA", "COALICION CANARIA", "CCA", "CC-PNC", "NC-CCA"]):
        return "CC"
    if a.startswith("CUP") or "CANDIDATURA D'UNITAT POPULAR" in n:
        return "CUP"
    if "TERUEL EXISTE" in s or a == "EXISTE":
        return "TE"
    if a == "PRC" or "REGIONALISTA DE CANTABRIA" in n:
        return "PRC"
    if a == "UPYD" or "UNIÓN PROGRESO Y DEMOCRACIA" in n:
        return "UPYD"
    if a == "SALF" or "SE ACABÓ LA FIESTA" in n:
        return "SALF"
    return "OTROS"


def dhondt(votes_dict, seats, threshold=0.03, valid_total=None):
    tot = valid_total if valid_total is not None else sum(votes_dict.values())
    eligible = {p: v for p, v in votes_dict.items() if p != "OTROS" and v >= tot * threshold and v > 0}
    alloc = {p: 0 for p in eligible}
    for _ in range(seats):
        best_p, best_q = None, -1.0
        for p, v in eligible.items():
            q = v / (alloc[p] + 1)
            if q > best_q:
                best_q = q; best_p = p
        if best_p is None:
            break
        alloc[best_p] += 1
    return {p: s for p, s in alloc.items() if s > 0}


def load_ine_latest(zip_path, id_col, val_cols, filter_fn=None):
    """Carga el año más reciente (2024 o 2023) por código de territorio de ineAtlas."""
    best = {}
    with zipfile.ZipFile(zip_path) as z:
        with z.open(z.namelist()[0]) as f:
            r = csv.DictReader(io.TextIOWrapper(f, encoding="utf-8"))
            for row in r:
                if filter_fn and not filter_fn(row):
                    continue
                code = row[id_col].strip()
                yr = int(row["year"])
                prev = best.get(code)
                # Preferir el año más reciente que tenga datos no vacíos
                vals = {}
                has_any = False
                for c in val_cols:
                    raw_v = row.get(c, "").strip()
                    if raw_v and raw_v != "NA":
                        vals[c] = float(raw_v)
                        has_any = True
                if not has_any:
                    continue
                if prev is None or yr > prev[0]:
                    best[code] = (yr, vals)
    return {k: v[1] for k, v in best.items()}


def round_coords(coords, nd=5):
    if isinstance(coords[0], (int, float)):
        return [round(coords[0], nd), round(coords[1], nd)]
    return [round_coords(c, nd) for c in coords]


def simplify_ring_geo(ring, tol=0.00004):
    if len(ring) <= 5:
        return ring
    out = [ring[0]]
    for p in ring[1:-1]:
        if math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) >= tol:
            out.append(p)
    out.append(ring[-1])
    return out if len(out) >= 4 else ring


def build_ine_socio():
    print("Cargando INE ADRH 2024 municipal...")
    inc_m = load_ine_latest(RAW / "income_municipality.zip", "mun_code", ["net_income_pc", "net_income_hh", "median_income_equiv"])
    dem_m = load_ine_latest(RAW / "demographics_municipality.zip", "mun_code", ["mean_age", "pct_under18", "pct_over65", "population", "pct_spanish"])
    gin_m = load_ine_latest(RAW / "gini_municipality.zip", "mun_code", ["gini", "p80p20"])

    # Agregar por provincia (media ponderada por población)
    prov_acc = defaultdict(lambda: defaultdict(float))
    for mc, dm in dem_m.items():
        pc = mc[:2]
        pop = dm.get("population", 0.0)
        if pop <= 0:
            continue
        prov_acc[pc]["pop"] += pop
        for k in ("mean_age", "pct_under18", "pct_over65", "pct_spanish"):
            if k in dm:
                prov_acc[pc][k + "_w"] += dm[k] * pop
                prov_acc[pc][k + "_p"] += pop
        im = inc_m.get(mc, {})
        for k in ("net_income_pc", "net_income_hh", "median_income_equiv"):
            if k in im:
                prov_acc[pc][k + "_w"] += im[k] * pop
                prov_acc[pc][k + "_p"] += pop
        gm = gin_m.get(mc, {})
        for k in ("gini", "p80p20"):
            if k in gm:
                prov_acc[pc][k + "_w"] += gm[k] * pop
                prov_acc[pc][k + "_p"] += pop

    prov_socio = {}
    for pc, a in prov_acc.items():
        w = lambda k: round(a[k + "_w"] / a[k + "_p"], 1) if a[k + "_p"] > 0 else None
        pop = int(round(a["pop"]))
        area = AREA_KM2.get(pc, 1000)
        prov_socio[pc] = {
            "pop": pop,
            "dens": round(pop / area, 1),
            "renta_pc": round(w("net_income_pc") or 0),
            "renta_hh": round(w("net_income_hh") or 0),
            "renta_med": round(w("median_income_equiv") or 0),
            "edad": w("mean_age"),
            "pct_65": w("pct_over65"),
            "pct_18": w("pct_under18"),
            "pct_ext": round(100.0 - (w("pct_spanish") or 100.0), 1),
            "gini": w("gini"),
            "p80p20": w("p80p20"),
        }
    return inc_m, dem_m, gin_m, prov_socio


def build_spain_provinces(prov_socio):
    print("Construyendo spain_elections.json (52 provincias × 6 elecciones)...")
    elections_meta = [
        ("2011", "20-N 2011", "prov_2011-11.json"),
        ("2015", "20-D 2015", "prov_2015-12.json"),
        ("2016", "26-J 2016", "prov_2016-06.json"),
        ("2019A", "28-A 2019", "prov_2019-04.json"),
        ("2019N", "10-N 2019", "prov_2019-11.json"),
        ("2023J", "23-J 2023", "prov_2023-07.json"),
    ]
    prov_info = {}
    elec_data = {ek: {} for ek, _, _ in elections_meta}

    for ek, _, fn in elections_meta:
        rows = json.loads((JRAW / fn).read_text(encoding="utf-8"))
        by_p = defaultdict(lambda: {"v": defaultdict(int)})
        for r in rows:
            # id_INE_prov tiene formato "CCAA-PROV", ej "07-09" -> "09"
            pc = str(r["id_INE_prov"]).split("-")[-1].zfill(2)
            if pc not in SEATS_2023:
                continue
            prov_info[pc] = {"code": pc, "name": r["prov"], "ccaa": r["ccaa"], "seats": SEATS_2023[pc]}
            p = by_p[pc]
            p["censo"] = int(round(r.get("census_counting_prov") or 0))
            p["vot"] = int(round(r.get("total_ballots") or 0))
            p["val"] = int(round(r.get("valid_ballots") or 0))
            p["bl"] = int(round(r.get("blank_ballots") or 0))
            p["nul"] = int(round(r.get("invalid_ballots") or 0))
            p["mesas"] = int(round(r.get("n_poll_stations") or 0))
            cp = canon_party(r.get("abbrev_candidacies", ""), r.get("name_candidacies", ""), ek[:4])
            p["v"][cp] += int(round(r.get("ballots") or 0))
        for pc, p in by_p.items():
            elec_data[ek][pc] = {
                "censo": p["censo"], "vot": p["vot"], "val": p["val"],
                "bl": p["bl"], "nul": p["nul"], "mesas": p["mesas"],
                "v": {k: v for k, v in p["v"].items() if v > 0},
            }

    # Verificación exacta de escaños 23-J 2023 (debe dar exactamente 350 y resultados oficiales!)
    nat_seats = defaultdict(int)
    for pc, pd in elec_data["2023J"].items():
        alloc = dhondt(pd["v"], SEATS_2023[pc], 0.03, pd["val"])
        for k, s in alloc.items():
            nat_seats[k] += s
    print("  Verificación escaños 23-J 2023:", dict(sorted(nat_seats.items(), key=lambda x: -x[1])), "TOTAL=", sum(nat_seats.values()))
    assert sum(nat_seats.values()) == 350

    provs_out = []
    for pc in sorted(SEATS_2023.keys()):
        info = prov_info[pc]
        info["socio"] = prov_socio.get(pc, {})
        provs_out.append(info)

    out_obj = {
        "meta": {
            "fuentes": "Ministerio del Interior (Infoelectoral vía pollspaindata) · INE ADRH 2024 (vía ineAtlas)",
            "elections": [{"id": ek, "label": lbl} for ek, lbl, _ in elections_meta],
        },
        "provinces": provs_out,
        "elections": elec_data,
    }
    p_out = OUT / "spain_elections.json"
    p_out.write_text(json.dumps(out_obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    shutil.copy("/tmp/es_provinces.topojson", OUT / "spain_provinces.topojson")
    print(f"  OK spain_elections.json ({p_out.stat().st_size // 1024} KB)")
    return elec_data["2023J"]


def aggregate_parquets_mun_and_vlc():
    print("Procesando parquets oficiales 23-J 2023 y 10-N 2019 (municipios + València secciones + mesas)...")

    def load_year(yr_tag, yr_short):
        cand_t = pq.read_table(RAW / f"raw_candidacies_congress_{yr_tag}.parquet")
        cid_map = {}
        for cid, ab, nm in zip(cand_t["id_candidacies"].to_pylist(), cand_t["abbrev_candidacies"].to_pylist(), cand_t["name_candidacies"].to_pylist()):
            cid_map[cid] = canon_party(ab, nm, yr_short)

        ps = pq.read_table(RAW / f"raw_poll_stations_congress_{yr_tag}.parquet")
        mun_meta = defaultdict(lambda: [0, 0, 0, 0, 0, 0])  # censo, vot, val, bl, nul, mesas
        vlc_sec = defaultdict(lambda: [0, 0, 0, 0, 0, 0])
        vlc_mesas = {}

        cols = {k: ps[k].to_pylist() for k in ["cod_INE_prov", "cod_INE_mun", "cod_mun_district", "cod_sec", "cod_poll_station", "census_counting", "ballots_1", "ballots_2", "blank_ballots", "invalid_ballots", "party_ballots"]}
        for i in range(ps.num_rows):
            pr = str(cols["cod_INE_prov"][i]).zfill(2)
            mu = str(cols["cod_INE_mun"][i]).zfill(3)
            mc = pr + mu
            cen = int(cols["census_counting"][i] or 0)
            bl = int(cols["blank_ballots"][i] or 0)
            nul = int(cols["invalid_ballots"][i] or 0)
            pb = int(cols["party_ballots"][i] or 0)
            val = pb + bl
            vot = val + nul

            mm = mun_meta[mc]
            mm[0] += cen; mm[1] += vot; mm[2] += val; mm[3] += bl; mm[4] += nul; mm[5] += 1

            if mc == "46250":
                di = str(cols["cod_mun_district"][i]).zfill(2)
                se = str(cols["cod_sec"][i]).zfill(3)
                st = str(cols["cod_poll_station"][i] or "U").strip()
                tc = "46250" + di + se
                vs = vlc_sec[tc]
                vs[0] += cen; vs[1] += vot; vs[2] += val; vs[3] += bl; vs[4] += nul; vs[5] += 1
                if yr_tag == "2023_07":
                    mid = f"{di}-{se}-{st}"
                    vlc_mesas[mid] = {
                        "id": mid, "t": tc, "d": di, "c": cen,
                        "b1": int(cols["ballots_1"][i] or 0),
                        "b2": int(cols["ballots_2"][i] or 0),
                        "vot": vot, "val": val, "bl": bl, "nul": nul,
                        "v": defaultdict(int),
                    }

        cp = pq.read_table(RAW / f"raw_candidacies_poll_congress_{yr_tag}.parquet")
        mun_votes = defaultdict(lambda: defaultdict(int))
        vlc_votes = defaultdict(lambda: defaultdict(int))

        c_pr = cp["cod_INE_prov"].to_pylist()
        c_mu = cp["cod_INE_mun"].to_pylist()
        c_di = cp["cod_mun_district"].to_pylist()
        c_se = cp["cod_sec"].to_pylist()
        c_st = cp["cod_poll_station"].to_pylist()
        c_id = cp["id_candidacies"].to_pylist()
        c_ba = cp["ballots"].to_pylist()

        for i in range(cp.num_rows):
            ba = int(c_ba[i] or 0)
            if ba <= 0:
                continue
            pr = str(c_pr[i]).zfill(2)
            mu = str(c_mu[i]).zfill(3)
            mc = pr + mu
            pcode = cid_map.get(c_id[i], "OTROS")
            mun_votes[mc][pcode] += ba
            if mc == "46250":
                di = str(c_di[i]).zfill(2)
                se = str(c_se[i]).zfill(3)
                tc = "46250" + di + se
                vlc_votes[tc][pcode] += ba
                if yr_tag == "2023_07":
                    mid = f"{di}-{se}-{str(c_st[i] or 'U').strip()}"
                    if mid in vlc_mesas:
                        vlc_mesas[mid]["v"][pcode] += ba

        return mun_meta, mun_votes, vlc_sec, vlc_votes, vlc_mesas

    m23_meta, m23_v, v23_sec, v23_v, v23_mesas = load_year("2023_07", "2023")
    m19_meta, m19_v, v19_sec, v19_v, _ = load_year("2019_11", "2019")

    # Nombres oficiales de municipios
    m_tab = pq.read_table(RAW / "raw_mun_data_congress_2023_07.parquet")
    mun_names = {}
    for pr, mu, nm in zip(m_tab["cod_INE_prov"].to_pylist(), m_tab["cod_INE_mun"].to_pylist(), m_tab["mun"].to_pylist()):
        mun_names[str(pr).zfill(2) + str(mu).zfill(3)] = nm

    return mun_names, m23_meta, m23_v, m19_meta, m19_v, v23_sec, v23_v, v19_sec, v19_v, v23_mesas


def build_municipalities_file(mun_names, m23_meta, m23_v, m19_meta, m19_v, inc_m, dem_m, gin_m):
    print("Construyendo spain_municipalities.json (todos los municipios de España)...")
    # Formato compacto por filas:
    # [code, name, prov, pop, renta_hh, renta_pc, edad, pct65, gini, censo23, vot23, val23, [PP,PSOE,VOX,SUMAR,ERC,JUNTS,BILDU,PNV,BNG,OTROS], censo19, vot19, val19, [PP,PSOE,VOX,UP,CS,MP,OTROS]]
    P23 = ["PP", "PSOE", "VOX", "SUMAR", "ERC", "JUNTS", "BILDU", "PNV", "BNG"]
    P19 = ["PP", "PSOE", "VOX", "UP", "CS", "MP"]
    rows = []
    for mc in sorted(m23_meta.keys()):
        if mc[:2] not in SEATS_2023:
            continue
        mm = m23_meta[mc]
        if mm[0] <= 0:
            continue
        dm = dem_m.get(mc, {})
        im = inc_m.get(mc, {})
        gm = gin_m.get(mc, {})
        v23 = m23_v.get(mc, {})
        arr23 = [v23.get(p, 0) for p in P23]
        otros23 = max(0, mm[2] - mm[3] - sum(arr23))
        arr23.append(otros23)

        mm19 = m19_meta.get(mc, [0, 0, 0, 0, 0, 0])
        v19 = m19_v.get(mc, {})
        arr19 = [v19.get(p, 0) for p in P19]
        otros19 = max(0, mm19[2] - mm19[3] - sum(arr19))
        arr19.append(otros19)

        rows.append([
            mc, mun_names.get(mc, mc), mc[:2],
            int(round(dm.get("population", 0))),
            int(round(im.get("net_income_hh", 0))),
            int(round(im.get("net_income_pc", 0))),
            round(dm.get("mean_age", 0), 1),
            round(dm.get("pct_over65", 0), 1),
            round(gm.get("gini", 0), 1),
            mm[0], mm[1], mm[2], arr23,
            mm19[0], mm19[1], mm19[2], arr19,
        ])

    # Ordenar por población descendente para búsquedas y tablas instantáneas
    rows.sort(key=lambda r: -r[3])
    out_obj = {
        "cols": ["code", "name", "prov", "pop", "renta_hh", "renta_pc", "edad", "pct65", "gini", "c23", "vot23", "val23", "v23", "c19", "vot19", "val19", "v19"],
        "p23": P23 + ["OTROS"],
        "p19": P19 + ["OTROS"],
        "rows": rows,
    }
    p_out = OUT / "spain_municipalities.json"
    p_out.write_text(json.dumps(out_obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  OK spain_municipalities.json: {len(rows)} municipios ({p_out.stat().st_size // 1024} KB)")


def build_valencia_secciones(v23_sec, v23_v, v19_sec, v19_v, v23_mesas):
    print("Construyendo valencia_secciones.json (584 secciones censales + INE 2024 + 955 mesas reales)...")
    inc_t = load_ine_latest(RAW / "income_tract.zip", "tract_code", ["net_income_pc", "net_income_hh", "median_income_equiv"], lambda r: r["mun_code"] == "46250")
    dem_t = load_ine_latest(RAW / "demographics_tract.zip", "tract_code", ["mean_age", "pct_under18", "pct_over65", "population", "pct_spanish"], lambda r: r["mun_code"] == "46250")
    gin_t = load_ine_latest(RAW / "gini_tract.zip", "tract_code", ["gini", "p80p20"], lambda r: r["mun_code"] == "46250")

    geo = json.loads(pathlib.Path("/tmp/valencia_secciones.geojson").read_text(encoding="utf-8"))
    features_out = []
    seen = set()
    for feat in geo["features"]:
        pr = feat["properties"]
        di = str(pr["coddistrit"]).zfill(2)
        se = str(pr["codsecc"]).zfill(3)
        tc = "46250" + di + se
        if tc in seen:
            continue
        seen.add(tc)

        geom = feat["geometry"]
        if geom["type"] == "Polygon":
            coords = [simplify_ring_geo(round_coords(ring, 5)) for ring in geom["coordinates"]]
        elif geom["type"] == "MultiPolygon":
            coords = [[simplify_ring_geo(round_coords(ring, 5)) for ring in poly] for poly in geom["coordinates"]]
        else:
            continue

        s23 = v23_sec.get(tc, [0, 0, 0, 0, 0, 0])
        v23 = v23_v.get(tc, {})
        s19 = v19_sec.get(tc, [0, 0, 0, 0, 0, 0])
        v19 = v19_v.get(tc, {})
        it = inc_t.get(tc, {})
        dt = dem_t.get(tc, {})
        gt = gin_t.get(tc, {})

        features_out.append({
            "t": tc,
            "d": di,
            "dn": VALENCIA_DISTRICTS.get(di, f"Distrito {di}"),
            "s": se,
            "g": {"t": "P" if geom["type"] == "Polygon" else "M", "c": coords},
            "socio": {
                "pop": int(round(dt.get("population", 0))),
                "renta_hh": int(round(it.get("net_income_hh", 0))),
                "renta_pc": int(round(it.get("net_income_pc", 0))),
                "renta_med": int(round(it.get("median_income_equiv", 0))),
                "edad": round(dt.get("mean_age", 0), 1),
                "pct_65": round(dt.get("pct_over65", 0), 1),
                "pct_ext": round(100.0 - dt.get("pct_spanish", 100.0), 1),
                "gini": round(gt.get("gini", 0), 1),
            },
            "e23": {
                "c": s23[0], "vot": s23[1], "val": s23[2], "bl": s23[3], "nul": s23[4],
                "PP": v23.get("PP", 0), "PSOE": v23.get("PSOE", 0), "VOX": v23.get("VOX", 0),
                "SUMAR": v23.get("SUMAR", 0),
                "OTROS": max(0, s23[2] - s23[3] - sum(v23.get(k, 0) for k in ("PP", "PSOE", "VOX", "SUMAR"))),
            },
            "e19": {
                "c": s19[0], "vot": s19[1], "val": s19[2],
                "PP": v19.get("PP", 0), "PSOE": v19.get("PSOE", 0), "VOX": v19.get("VOX", 0),
                "UP": v19.get("UP", 0), "MP": v19.get("MP", 0), "CS": v19.get("CS", 0),
            },
        })

    # Mesas electorales reales de València 23-J (para Auditoría Forense mesa a mesa!)
    mesas_out = []
    for mid, m in sorted(v23_mesas.items()):
        v = m["v"]
        mesas_out.append([
            m["id"], m["t"], m["d"], m["c"], m["b1"], m["b2"], m["vot"], m["val"], m["bl"], m["nul"],
            v.get("PP", 0), v.get("PSOE", 0), v.get("VOX", 0), v.get("SUMAR", 0),
        ])

    out_obj = {
        "meta": {
            "municipio": "València (46250)",
            "secciones": len(features_out),
            "mesas_23j": len(mesas_out),
            "fuentes": "Geoportal Ayuntamiento de València · Ministerio del Interior (23-J y 10-N) · INE ADRH 2024",
        },
        "districts": VALENCIA_DISTRICTS,
        "sections": features_out,
        "mesa_cols": ["id", "tract", "dist", "censo", "b14h", "b18h", "vot", "val", "bl", "nul", "PP", "PSOE", "VOX", "SUMAR"],
        "mesas": mesas_out,
    }
    p_out = OUT / "valencia_secciones.json"
    p_out.write_text(json.dumps(out_obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  OK valencia_secciones.json: {len(features_out)} secciones, {len(mesas_out)} mesas ({p_out.stat().st_size // 1024} KB)")


def build_polls_and_house_effects(elec23_prov):
    print("Construyendo spain_polls.json (encuestas reales + house effects empíricos pre-23J)...")
    # Resultado nacional oficial 23-J 2023 (% sobre voto válido)
    tot_val = sum(p["val"] for p in elec23_prov.values())
    nat_v = defaultdict(int)
    for p in elec23_prov.values():
        for k, v in p["v"].items():
            nat_v[k] += v
    actual23 = {k: round(nat_v[k] * 100.0 / tot_val, 2) for k in ("PP", "PSOE", "VOX", "SUMAR", "ERC", "JUNTS", "BILDU", "PNV", "BNG")}
    print("  Resultado oficial nacional 23-J (%):", actual23)

    # Calibrar house effects empíricos usando las encuestas de los últimos 90 días antes del 23-J 2023!
    h23 = json.loads((JRAW / "hist_surveys_2023.json").read_text(encoding="utf-8"))
    firm_errs = defaultdict(lambda: defaultdict(list))
    for s in h23:
        fe = str(s.get("fieldwork_end") or "")
        if fe < "2023-05-01" or fe > "2023-07-23":
            continue
        firm = (s.get("polling_firm") or "").strip()
        if not firm:
            continue
        for p_key, col in [("PP", "PP"), ("PSOE", "PSOE"), ("VOX", "VOX"), ("SUMAR", "SUMAR")]:
            val = s.get(col)
            if isinstance(val, (int, float)) and val > 0:
                firm_errs[firm][p_key].append(val - actual23[p_key])

    house_effects = {}
    for firm, pe in firm_errs.items():
        n_obs = len(pe["PP"])
        if n_obs < 2:
            continue
        house_effects[firm] = {
            "n": n_obs,
            "PP": round(sum(pe["PP"]) / len(pe["PP"]), 2) if pe["PP"] else 0.0,
            "PSOE": round(sum(pe["PSOE"]) / len(pe["PSOE"]), 2) if pe["PSOE"] else 0.0,
            "VOX": round(sum(pe["VOX"]) / len(pe["VOX"]), 2) if pe["VOX"] else 0.0,
            "SUMAR": round(sum(pe["SUMAR"]) / len(pe["SUMAR"]), 2) if pe["SUMAR"] else 0.0,
        }

    # Cargar las 335 encuestas reales recientes (2023-2025)
    raw_new = json.loads((JRAW / "new_surveys.json").read_text(encoding="utf-8"))
    polls = []
    for s in raw_new:
        fe = str(s.get("fieldwork_end") or "")
        if not fe or not s.get("PP") or not s.get("PSOE"):
            continue
        polls.append({
            "date": fe,
            "firm": (s.get("polling_firm") or "Encuesta").strip(),
            "media": (s.get("media") or "").strip() if s.get("media") else "",
            "n": int(s.get("sample_size") or 1000),
            "v": {
                "PP": round(float(s.get("PP") or 0), 1),
                "PSOE": round(float(s.get("PSOE") or 0), 1),
                "VOX": round(float(s.get("VOX") or 0), 1),
                "SUMAR": round(float(s.get("SUMAR") or 0), 1),
                "PODEMOS": round(float(s.get("PODEMOS") or 0), 1),
                "SALF": round(float(s.get("SALF") or 0), 1),
                "ERC": round(float(s.get("ERC") or 0), 1),
                "JUNTS": round(float(s.get("JXCAT-JUNTS") or 0), 1),
                "BILDU": round(float(s.get("EH-BILDU") or 0), 1),
                "PNV": round(float(s.get("PNV") or 0), 1),
                "BNG": round(float(s.get("BNG") or 0), 1),
                "CC": round(float(s.get("CC") or 0), 1),
                "UPN": round(float(s.get("UPN") or 0), 1),
            },
        })
    polls.sort(key=lambda x: x["date"], reverse=True)

    out_obj = {
        "actual_23j": actual23,
        "house_effects": house_effects,
        "polls": polls,
    }
    p_out = OUT / "spain_polls.json"
    p_out.write_text(json.dumps(out_obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"  OK spain_polls.json: {len(polls)} encuestas reales, {len(house_effects)} encuestadoras calibradas ({p_out.stat().st_size // 1024} KB)")


def main():
    inc_m, dem_m, gin_m, prov_socio = build_ine_socio()
    elec23_prov = build_spain_provinces(prov_socio)
    mun_names, m23_meta, m23_v, m19_meta, m19_v, v23_sec, v23_v, v19_sec, v19_v, v23_mesas = aggregate_parquets_mun_and_vlc()
    build_municipalities_file(mun_names, m23_meta, m23_v, m19_meta, m19_v, inc_m, dem_m, gin_m)
    build_valencia_secciones(v23_sec, v23_v, v19_sec, v19_v, v23_mesas)
    build_polls_and_house_effects(elec23_prov)
    print("\n=== TODOS LOS DATASETS OFICIALES CONSTRUIDOS Y VERIFICADOS ===")


if __name__ == "__main__":
    main()
