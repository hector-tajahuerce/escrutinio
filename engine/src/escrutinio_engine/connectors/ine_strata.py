"""Conector de estratificación social INE por sección censal (ADRH + Padrón + Censo 2021)
y capas contextuales municipales opcionales (SEPE paro, MITMA vivienda, señales digitales).
"""

from __future__ import annotations

import zipfile
from pathlib import Path
from typing import Dict, List, Optional

import numpy as np
import pandas as pd

from .base import ContextConnector

STRATA_FEATURE_COLS: List[str] = [
    "log_income_hh",
    "log_income_pc",
    "gini",
    "p80p20",
    "wage_share",
    "pension_share",
    "unemp_benefit_share",
    "mean_age",
    "pct_under18",
    "pct_over65",
    "pct_foreign",
    "pct_single_hh",
    "pct_higher_ed",
    "unemp_rate_census",
    "activity_rate",
    "pct_rented_housing",
    "pct_secondary_housing",
    "pct_female",
    "log_mun_pop",
    "is_rural",
    "is_urban_core",
]

FEATURE_LABELS_ES: Dict[str, str] = {
    "log_income_hh": "Renta media por hogar (log)",
    "log_income_pc": "Renta por persona (log)",
    "gini": "Desigualdad (Índice Gini)",
    "p80p20": "Ratio renta P80/P20",
    "wage_share": "Peso de salarios en ingresos (%)",
    "pension_share": "Peso de pensiones en ingresos (%)",
    "unemp_benefit_share": "Peso prestaciones desempleo (%)",
    "mean_age": "Edad media (Padrón)",
    "pct_under18": "Población menor de 18 años (%)",
    "pct_over65": "Población mayor de 65 años (%)",
    "pct_foreign": "Población extranjera (%)",
    "pct_single_hh": "Hogares unipersonales (%)",
    "pct_higher_ed": "Estudios superiores completados (Censo 2021)",
    "unemp_rate_census": "Tasa de paro censal (Censo 2021)",
    "activity_rate": "Tasa de actividad (Censo 2021)",
    "pct_rented_housing": "Vivienda en alquiler (%)",
    "pct_secondary_housing": "Vivienda secundaria (%)",
    "pct_female": "Porcentaje de mujeres (%)",
    "log_mun_pop": "Tamaño de hábitat municipal (log hab.)",
    "is_rural": "Hábitat rural (< 5.000 hab.)",
    "is_urban_core": "Gran ciudad (> 100.000 hab.)",
    "sepe_unemp_rate": "Paro registrado SEPE (municipal)",
    "mitma_rent_m2": "Precio vivienda/alquiler MITMA",
}


def _read_zip_csv(zip_path: Path, usecols: Optional[List[str]] = None) -> pd.DataFrame:
    with zipfile.ZipFile(zip_path, "r") as zf:
        csv_name = zf.namelist()[0]
        with zf.open(csv_name) as f:
            return pd.read_csv(f, usecols=usecols, dtype={"tract_code": str, "mun_code": str, "prov_code": str}, low_memory=False)


class INESocialStrataConnector(ContextConnector):
    """Combina INE ADRH (serie anual sin fuga temporal), Censo 2021 y capas municipales opcionales."""

    def __init__(
        self,
        raw_dir: Path,
        sepe_csv: Optional[Path] = None,
        mitma_csv: Optional[Path] = None,
        digital_csv: Optional[Path] = None,
    ):
        self.raw_dir = Path(raw_dir)
        self.sepe_csv = Path(sepe_csv) if sepe_csv else None
        self.mitma_csv = Path(mitma_csv) if mitma_csv else None
        self.digital_csv = Path(digital_csv) if digital_csv else None
        self._cache_loaded = False
        self._income_df: Optional[pd.DataFrame] = None
        self._demo_df: Optional[pd.DataFrame] = None
        self._gini_df: Optional[pd.DataFrame] = None
        self._sources_df: Optional[pd.DataFrame] = None
        self._census21_df: Optional[pd.DataFrame] = None
        self.optional_layers_loaded: List[str] = []

    def _ensure_loaded(self) -> None:
        if self._cache_loaded:
            return

        self._income_df = _read_zip_csv(
            self.raw_dir / "income_tract.zip",
            usecols=["tract_code", "mun_code", "prov_code", "year", "net_income_pc", "net_income_hh"],
        )
        self._demo_df = _read_zip_csv(
            self.raw_dir / "demographics_tract.zip",
            usecols=["tract_code", "year", "mean_age", "pct_under18", "pct_over65", "pct_single_hh", "population", "pct_spanish"],
        )
        self._gini_df = _read_zip_csv(
            self.raw_dir / "gini_tract.zip",
            usecols=["tract_code", "year", "gini", "p80p20"],
        )

        inc_src_zip = self.raw_dir / "income_sources_tract.zip"
        if inc_src_zip.exists():
            self._sources_df = _read_zip_csv(
                inc_src_zip,
                usecols=["tract_code", "year", "wage", "pension", "unemp_benefit"],
            )

        c21_zip = self.raw_dir / "census_2021_tract.zip"
        if c21_zip.exists():
            c21 = _read_zip_csv(
                c21_zip,
                usecols=[
                    "tract_code", "pct_female", "pct_higher_ed_completed",
                    "unemployment_rate", "activity_rate",
                    "total_dwellings", "rented_dwellings", "secondary_dwellings",
                ],
            )
            c21["tract_code"] = c21["tract_code"].astype(str).str.strip().str.zfill(10)
            tot_dw = np.maximum(pd.to_numeric(c21["total_dwellings"], errors="coerce").fillna(0.0), 1.0)
            c21["pct_rented_housing"] = (pd.to_numeric(c21["rented_dwellings"], errors="coerce").fillna(0.0) / tot_dw) * 100.0
            c21["pct_secondary_housing"] = (pd.to_numeric(c21["secondary_dwellings"], errors="coerce").fillna(0.0) / tot_dw) * 100.0
            # En ineAtlas census_2021 estas tasas vienen en escala 0..1 -> normalizar a 0..100%
            for raw_c, out_c in (
                ("pct_female", "pct_female"),
                ("pct_higher_ed_completed", "pct_higher_ed"),
                ("unemployment_rate", "unemp_rate_census"),
                ("activity_rate", "activity_rate"),
            ):
                vals = pd.to_numeric(c21[raw_c], errors="coerce")
                c21[out_c] = np.where(vals <= 1.0, vals * 100.0, vals)
            self._census21_df = c21[[
                "tract_code", "pct_female", "pct_higher_ed",
                "unemp_rate_census", "activity_rate", "pct_rented_housing", "pct_secondary_housing",
            ]].drop_duplicates(subset=["tract_code"])

        for df in (self._income_df, self._demo_df, self._gini_df, self._sources_df):
            if df is not None:
                df["tract_code"] = df["tract_code"].astype(str).str.strip().str.zfill(10)
                df["year"] = pd.to_numeric(df["year"], errors="coerce").fillna(0).astype(int)

        self._cache_loaded = True

    @staticmethod
    def _latest_at_or_before(df: pd.DataFrame, target_year: int) -> pd.DataFrame:
        sub = df[df["year"] <= target_year]
        if sub.empty:
            sub = df[df["year"] == df["year"].min()]
        # Tomar el año más reciente disponible por sección (respetando la frontera temporal)
        sub = sub.sort_values("year").drop_duplicates(subset=["tract_code"], keep="last")
        return sub.drop(columns=["year"])

    def load_features(self, ine_year: int, tract_codes: List[str]) -> pd.DataFrame:
        """Construye la matriz de estratificación social por sección para el año `ine_year` (sin fuga futura)."""
        self._ensure_loaded()

        base = pd.DataFrame({"tract_code": [str(t).zfill(10) for t in tract_codes]})
        base["mun_code"] = base["tract_code"].str.slice(0, 5)
        base["prov_code"] = base["tract_code"].str.slice(0, 2)

        inc = self._latest_at_or_before(self._income_df, ine_year).drop(columns=["mun_code", "prov_code"], errors="ignore")
        demo = self._latest_at_or_before(self._demo_df, ine_year)
        gini = self._latest_at_or_before(self._gini_df, ine_year)

        df = base.merge(inc, on="tract_code", how="left")
        df = df.merge(demo, on="tract_code", how="left")
        df = df.merge(gini, on="tract_code", how="left")

        if self._sources_df is not None:
            src = self._latest_at_or_before(self._sources_df, ine_year)
            df = df.merge(src, on="tract_code", how="left")
        else:
            df["wage"] = np.nan
            df["pension"] = np.nan
            df["unemp_benefit"] = np.nan

        if self._census21_df is not None:
            df = df.merge(self._census21_df, on="tract_code", how="left")
        else:
            for c in ("pct_female", "pct_higher_ed", "unemp_rate_census", "activity_rate", "pct_rented_housing", "pct_secondary_housing"):
                df[c] = np.nan

        # Población municipal agregada desde las secciones del mismo año
        pop_sec = pd.to_numeric(df["population"], errors="coerce").fillna(0.0)
        mun_pop_map = df.assign(_p=pop_sec).groupby("mun_code")["_p"].sum()
        mun_pop = df["mun_code"].map(mun_pop_map).fillna(1000.0).clip(lower=50.0)

        # Transformaciones limpias y acotadas
        df["log_income_hh"] = np.log1p(pd.to_numeric(df["net_income_hh"], errors="coerce").clip(lower=1000.0))
        df["log_income_pc"] = np.log1p(pd.to_numeric(df["net_income_pc"], errors="coerce").clip(lower=500.0))
        df["gini"] = pd.to_numeric(df["gini"], errors="coerce")
        df["p80p20"] = pd.to_numeric(df["p80p20"], errors="coerce")

        # Porcentajes de fuentes de ingreso (normalizados a 0..100 si vienen en euros)
        w_val = pd.to_numeric(df["wage"], errors="coerce")
        p_val = pd.to_numeric(df["pension"], errors="coerce")
        u_val = pd.to_numeric(df["unemp_benefit"], errors="coerce")
        inc_tot = np.maximum(w_val.fillna(0) + p_val.fillna(0) + u_val.fillna(0), 1.0)
        df["wage_share"] = np.where(w_val.notna(), (w_val / inc_tot) * 100.0, np.nan)
        df["pension_share"] = np.where(p_val.notna(), (p_val / inc_tot) * 100.0, np.nan)
        df["unemp_benefit_share"] = np.where(u_val.notna(), (u_val / inc_tot) * 100.0, np.nan)

        df["mean_age"] = pd.to_numeric(df["mean_age"], errors="coerce")
        df["pct_under18"] = pd.to_numeric(df["pct_under18"], errors="coerce")
        df["pct_over65"] = pd.to_numeric(df["pct_over65"], errors="coerce")
        df["pct_foreign"] = 100.0 - pd.to_numeric(df["pct_spanish"], errors="coerce")
        df["pct_single_hh"] = pd.to_numeric(df["pct_single_hh"], errors="coerce")
        df["log_mun_pop"] = np.log10(mun_pop)
        df["is_rural"] = (mun_pop < 5000.0).astype(np.float64)
        df["is_urban_core"] = (mun_pop >= 100000.0).astype(np.float64)
        df["mun_pop"] = mun_pop

        # Capas municipales externas opcionales (SEPE / MITMA) si el usuario las deposita en data/raw/
        if self.sepe_csv and self.sepe_csv.exists():
            sepe = pd.read_csv(self.sepe_csv, dtype={"mun_code": str})
            if {"mun_code", "sepe_unemp_rate"}.issubset(sepe.columns):
                sepe["mun_code"] = sepe["mun_code"].str.zfill(5)
                df = df.merge(sepe[["mun_code", "sepe_unemp_rate"]].drop_duplicates("mun_code"), on="mun_code", how="left")
                if "sepe" not in self.optional_layers_loaded:
                    self.optional_layers_loaded.append("sepe")

        if self.mitma_csv and self.mitma_csv.exists():
            mitma = pd.read_csv(self.mitma_csv, dtype={"mun_code": str})
            if {"mun_code", "mitma_rent_m2"}.issubset(mitma.columns):
                mitma["mun_code"] = mitma["mun_code"].str.zfill(5)
                df = df.merge(mitma[["mun_code", "mitma_rent_m2"]].drop_duplicates("mun_code"), on="mun_code", how="left")
                if "mitma" not in self.optional_layers_loaded:
                    self.optional_layers_loaded.append("mitma")

        # Imputación jerárquica limpia: mediana municipal -> mediana provincial -> mediana nacional
        for col in STRATA_FEATURE_COLS:
            df[col] = pd.to_numeric(df[col], errors="coerce")
            if df[col].isna().any():
                mun_med = df.groupby("mun_code")[col].transform("median")
                prov_med = df.groupby("prov_code")[col].transform("median")
                nat_med = float(df[col].median()) if df[col].notna().any() else 0.0
                df[col] = df[col].fillna(mun_med).fillna(prov_med).fillna(nat_med)

        keep_cols = [
            "tract_code", "mun_code", "prov_code", "mun_pop",
            "net_income_hh", "net_income_pc",
        ] + STRATA_FEATURE_COLS
        return df[keep_cols]

    def load_digital_signals(self) -> Dict[str, float]:
        """Lee señales digitales adelantadas opcionales (Google Trends / redes) si existen en data/raw/."""
        if not self.digital_csv or not self.digital_csv.exists():
            return {}
        try:
            df = pd.read_csv(self.digital_csv)
            if {"party", "momentum_z"}.issubset(df.columns):
                if "digital" not in self.optional_layers_loaded:
                    self.optional_layers_loaded.append("digital")
                return {str(r["party"]): float(r["momentum_z"]) for _, r in df.iterrows()}
        except Exception:
            return {}
        return {}
