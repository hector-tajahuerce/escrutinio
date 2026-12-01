"""Conector oficial del Ministerio del Interior (mesas -> sección censal + crosswalk interanual)."""

from __future__ import annotations

from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import pandas as pd
import pyarrow.parquet as pq

from ..lineage import PartyLineage
from .base import ElectionConnector, ElectionSpec

CORE_TRACKED_PARTIES = [
    "PP", "PSOE", "VOX", "FA", "COMPROMIS", "ADELANTE", "SUMAR", "PODEMOS", "UP", "MP", "CS", "SALF",
    "ERC", "JUNTS", "BILDU", "PNV", "BNG", "CC", "UPN", "NA+", "CUP", "TE", "PRC",
]


class InteriorCongressConnector(ElectionConnector):
    """Lee parquets oficiales por mesa de Interior (vía pollspaindata) y agrega a sección censal (10 dígitos)."""

    def __init__(self, raw_dir: Path, lineage: PartyLineage):
        self.raw_dir = Path(raw_dir)
        self.lineage = lineage

    def load_section_results(self, spec: ElectionSpec) -> pd.DataFrame:
        yr = spec.code
        cand_path = self.raw_dir / f"raw_candidacies_congress_{yr}.parquet"
        st_path = self.raw_dir / f"raw_poll_stations_congress_{yr}.parquet"
        cv_path = self.raw_dir / f"raw_candidacies_poll_congress_{yr}.parquet"

        for p in (cand_path, st_path, cv_path):
            if not p.exists():
                raise FileNotFoundError(f"Falta archivo oficial de Interior: {p}")

        # 1. Diccionario de candidaturas -> partido canónico
        cand_df = pq.read_table(cand_path).to_pandas()
        cand_map: Dict[str, str] = {}
        for _, row in cand_df.iterrows():
            cid = str(row["id_candidacies"]).strip()
            abb = str(row.get("abbrev_candidacies", "") or "")
            full = str(row.get("name_candidacies", "") or "")
            cand_map[cid] = self.lineage.canonicalize(abb, full)

        # 2. Mesas -> totales por sección censal (10 dígitos: prov2 + mun3 + dist2 + sec3)
        st = pq.read_table(st_path).to_pandas()
        st["prov_code"] = st["cod_INE_prov"].astype(str).str.strip().str.zfill(2)
        st["mun_part"] = st["cod_INE_mun"].astype(str).str.strip().str.zfill(3)
        st["mun_code"] = st["prov_code"] + st["mun_part"]
        st["dist_part"] = st["cod_mun_district"].astype(str).str.strip().str.zfill(2)
        st["sec_part"] = st["cod_sec"].astype(str).str.strip().str.zfill(3)
        st["tract_code"] = st["mun_code"] + st["dist_part"] + st["sec_part"]

        for col in ("census_counting", "census_INE", "party_ballots", "blank_ballots", "invalid_ballots"):
            if col in st.columns:
                st[col] = pd.to_numeric(st[col], errors="coerce").fillna(0.0)

        st["censo"] = np.where(st["census_counting"] > 0, st["census_counting"], st["census_INE"])
        st["validos"] = st["party_ballots"] + st["blank_ballots"]
        st["votantes"] = st["validos"] + st["invalid_ballots"]

        sec_totals = (
            st.groupby("tract_code", as_index=False)
            .agg(
                prov_code=("prov_code", "first"),
                mun_code=("mun_code", "first"),
                censo=("censo", "sum"),
                votantes=("votantes", "sum"),
                validos=("validos", "sum"),
                blancos=("blank_ballots", "sum"),
                nulos=("invalid_ballots", "sum"),
                n_mesas=("tract_code", "size"),
            )
        )
        sec_totals = sec_totals[sec_totals["censo"] > 0].copy()
        sec_totals["turnout"] = np.clip((sec_totals["votantes"] / sec_totals["censo"]) * 100.0, 0.0, 100.0)

        # 3. Votos por candidatura agregados a (tract_code, party)
        cv = pq.read_table(
            cv_path,
            columns=["cod_INE_prov", "cod_INE_mun", "cod_mun_district", "cod_sec", "id_candidacies", "ballots"],
        ).to_pandas()
        cv["tract_code"] = (
            cv["cod_INE_prov"].astype(str).str.strip().str.zfill(2)
            + cv["cod_INE_mun"].astype(str).str.strip().str.zfill(3)
            + cv["cod_mun_district"].astype(str).str.strip().str.zfill(2)
            + cv["cod_sec"].astype(str).str.strip().str.zfill(3)
        )
        cv["party"] = cv["id_candidacies"].astype(str).str.strip().map(cand_map).fillna("OTROS")
        cv["ballots"] = pd.to_numeric(cv["ballots"], errors="coerce").fillna(0.0)

        piv = (
            cv.groupby(["tract_code", "party"], as_index=False)["ballots"]
            .sum()
            .pivot(index="tract_code", columns="party", values="ballots")
            .fillna(0.0)
        )

        # Asegurar todas las columnas canónicas clave
        for p in CORE_TRACKED_PARTIES:
            if p not in piv.columns:
                piv[p] = 0.0
        if "OTROS" not in piv.columns:
            piv["OTROS"] = 0.0

        df = sec_totals.merge(piv.reset_index(), on="tract_code", how="left").fillna(0.0)

        # Calcular cuotas porcentuales sobre votos válidos
        denom = np.maximum(df["validos"].to_numpy(dtype=np.float64), 1.0)
        for p in CORE_TRACKED_PARTIES:
            df[f"v_{p}"] = df[p].astype(np.float64)
            df[f"sh_{p}"] = (df[p].to_numpy(dtype=np.float64) / denom) * 100.0
            df.drop(columns=[p], inplace=True)

        # Agregar espacios políticos estables
        spaces_df = self.lineage.aggregate_spaces(df)
        for col in spaces_df.columns:
            df[col] = spaces_df[col].to_numpy()

        df["election_id"] = spec.election_id
        return df


def align_sections_crosswalk(
    prev_df: pd.DataFrame,
    target_tracts: pd.DataFrame,
    value_cols: List[str],
) -> Tuple[pd.DataFrame, Dict[str, float]]:
    """Tabla de equivalencias entre secciones censales de años distintos (crosswalk longitudinal).

    Estrategia jerárquica sin pérdida de cobertura:
      1. Emparejamiento exacto por `tract_code` (10 dígitos) (~93–97% de las secciones).
      2. Emparejamiento por distrito municipal (`mun_code + dist2`) para secciones partidas/fusionadas.
      3. Emparejamiento por municipio (`mun_code`) ponderado por votos válidos.
      4. Emparejamiento provincial (`prov_code`) para municipios de nueva creación.
    """
    tgt = target_tracts[["tract_code", "prov_code", "mun_code"]].copy()
    tgt["dist_key"] = tgt["tract_code"].str.slice(0, 7)

    src = prev_df[["tract_code", "prov_code", "mun_code", "validos"] + value_cols].copy()
    src["dist_key"] = src["tract_code"].str.slice(0, 7)

    # Nivel 1: exacto por sección censal
    m1 = tgt.merge(src[["tract_code"] + value_cols], on="tract_code", how="left")
    matched_exact = m1[value_cols[0]].notna()

    # Precalcular medias ponderadas por distrito, municipio y provincia
    def weighted_group(group_col: str) -> pd.DataFrame:
        w = np.maximum(src["validos"].to_numpy(dtype=np.float64), 1.0)
        tmp = pd.DataFrame({group_col: src[group_col], "_w": w})
        for c in value_cols:
            tmp[c] = src[c].to_numpy(dtype=np.float64) * w
        g = tmp.groupby(group_col, as_index=False).sum()
        for c in value_cols:
            g[c] = g[c] / np.maximum(g["_w"], 1.0)
        return g.drop(columns=["_w"])

    by_dist = weighted_group("dist_key").set_index("dist_key")
    by_mun = weighted_group("mun_code").set_index("mun_code")
    by_prov = weighted_group("prov_code").set_index("prov_code")

    n_dist = 0
    n_mun = 0
    n_prov = 0

    missing_mask = ~matched_exact
    if missing_mask.any():
        # Nivel 2: distrito municipal
        dist_fill = m1.loc[missing_mask, "dist_key"].map(by_dist[value_cols[0]])
        has_dist = dist_fill.notna()
        idx_dist = dist_fill[has_dist].index
        n_dist = len(idx_dist)
        if n_dist:
            for c in value_cols:
                m1.loc[idx_dist, c] = m1.loc[idx_dist, "dist_key"].map(by_dist[c]).to_numpy()

        # Nivel 3: municipio
        still = m1[value_cols[0]].isna()
        if still.any():
            mun_fill = m1.loc[still, "mun_code"].map(by_mun[value_cols[0]])
            idx_mun = mun_fill[mun_fill.notna()].index
            n_mun = len(idx_mun)
            if n_mun:
                for c in value_cols:
                    m1.loc[idx_mun, c] = m1.loc[idx_mun, "mun_code"].map(by_mun[c]).to_numpy()

        # Nivel 4: provincia
        still2 = m1[value_cols[0]].isna()
        if still2.any():
            idx_prov = m1.index[still2]
            n_prov = len(idx_prov)
            for c in value_cols:
                m1.loc[idx_prov, c] = m1.loc[idx_prov, "prov_code"].map(by_prov[c]).fillna(0.0).to_numpy()

    total = max(1, len(tgt))
    stats = {
        "total_sections": int(len(tgt)),
        "exact_match_pct": round(float(matched_exact.sum() / total * 100.0), 2),
        "district_fallback": int(n_dist),
        "municipality_fallback": int(n_mun),
        "province_fallback": int(n_prov),
    }
    return m1.drop(columns=["dist_key"]), stats
