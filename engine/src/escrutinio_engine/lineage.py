"""Grafo de linaje de candidaturas y espacios políticos estables (config/lineage.yaml)."""

from __future__ import annotations

import re
import unicodedata
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
import yaml


def _norm_key(text: str) -> str:
    s = unicodedata.normalize("NFD", str(text or "")).encode("ascii", "ignore").decode("ascii")
    s = re.sub(r"[^A-Z0-9+\- ]+", " ", s.upper()).strip()
    s = re.sub(r"\s+", " ", s)
    return s


class PartyLineage:
    """Resuelve marcas territoriales, agrupa espacios estables y propaga herencias entre elecciones."""

    def __init__(self, config: dict):
        self.config = config
        self.spaces: Dict[str, dict] = config.get("spaces", {})
        self.lineage: Dict[str, dict] = config.get("lineage", {})
        self.forecast_parties: List[str] = config.get("forecast_parties", [])

        # Índice rápido de alias normalizado -> código canónico
        self._alias_map: Dict[str, str] = {}
        for canon, aliases in config.get("aliases", {}).items():
            self._alias_map[_norm_key(canon)] = canon
            for a in aliases:
                self._alias_map[_norm_key(a)] = canon

        # Mapa partido -> espacio político estable
        self._party_to_space: Dict[str, str] = {}
        for sp_id, sp_cfg in self.spaces.items():
            for p in sp_cfg.get("members", []):
                self._party_to_space[p] = sp_id

    @classmethod
    def from_yaml(cls, path: Path) -> "PartyLineage":
        with open(path, "r", encoding="utf-8") as f:
            return cls(yaml.safe_load(f))

    def canonicalize(self, abbrev: str, full_name: str = "") -> str:
        """Convierte cualquier sigla/nombre de Interior o encuestas a código canónico."""
        nk = _norm_key(abbrev)
        if nk in self._alias_map:
            return self._alias_map[nk]

        nf = _norm_key(full_name)
        if nf in self._alias_map:
            return self._alias_map[nf]

        # Reglas de prefijo y contención para coaliciones territoriales
        combo = f"{nk} {nf}"
        if nk.startswith("PP") or "PARTIDO POPULAR" in combo:
            return "PP"
        if any(tok in nk for tok in ("PSOE", "PSC", "PSE-EE", "PSDEG", "PSIB", "PSN")) or "SOCIALISTA OBRERO" in combo:
            return "PSOE"
        if nk == "VOX" or " VOX " in f" {combo} ":
            return "VOX"
        if "SUMAR" in combo or ("COMPROMIS" in combo and "SUMAR" in combo):
            return "SUMAR"
        if "PODEMOS" in combo or "EN COMU" in combo or "EN MAREA" in combo or "ELKARREKIN" in combo or "UNIDAS" in combo or "UNIDOS" in combo or "A LA VALENCIANA" in combo:
            return "UP"
        if "MAS PAIS" in combo or "MES COMPROMIS" in combo:
            return "MP"
        if "CIUDADANOS" in combo or "CIUTADANS" in combo or nk in ("CS", "C S"):
            return "CS"
        if "SE ACABO LA FIESTA" in combo or nk == "SALF":
            return "SALF"
        if "ERC" in nk or "ESQUERRA REPUBLICANA" in combo:
            return "ERC"
        if "JUNTS" in combo or "JXCAT" in combo or "CONVERGENCIA" in combo or nk in ("CDC", "PDECAT"):
            return "JUNTS"
        if "BILDU" in combo:
            return "BILDU"
        if "PNV" in combo or "EAJ" in combo:
            return "PNV"
        if "BNG" in nk or "BLOQUE NACIONALISTA GALEGO" in combo:
            return "BNG"
        if nk.startswith("CC") or "COALICION CANARIA" in combo:
            return "CC"
        if "NAVARRA SUMA" in combo or nk == "NA+":
            return "NA+"
        if nk == "UPN" or "UNION DEL PUEBLO NAVARRO" in combo:
            return "UPN"
        if "CUP" in nk:
            return "CUP"
        if "TERUEL EXISTE" in combo:
            return "TE"
        if nk == "PRC" or "REGIONALISTA DE CANTABRIA" in combo:
            return "PRC"
        return "OTROS"

    def party_space(self, party: str) -> str:
        return self._party_to_space.get(party, "otros")

    def allowed_provinces(self, party: str) -> Optional[List[str]]:
        return self.lineage.get(party, {}).get("provinces")

    def inherited_prior_shares(
        self,
        prev_shares_df: pd.DataFrame,
        target_parties: List[str],
        prov_col: str = "prov_code",
    ) -> pd.DataFrame:
        """Construye la cuota previa heredada por sección para `target_parties` usando el grafo de linaje.

        Ejemplo: si `PODEMOS` no existió por separado en 23-J, hereda de `SUMAR`/`UP` según pesos YAML.
        Restringe los partidos territoriales (ERC, JUNTS, BILDU, PNV, BNG, CC, UPN) a sus provincias.
        """
        out = pd.DataFrame(index=prev_shares_df.index)
        provs = prev_shares_df[prov_col].astype(str).str.zfill(2)

        for party in target_parties:
            cfg = self.lineage.get(party, {})
            parents = cfg.get("parents", {party: 1.0})
            allowed = cfg.get("provinces")

            acc = np.zeros(len(prev_shares_df), dtype=np.float64)
            w_used = 0.0
            for parent, weight in parents.items():
                col = f"sh_{parent}"
                if col in prev_shares_df.columns:
                    vals = prev_shares_df[col].to_numpy(dtype=np.float64)
                    if float(np.max(vals)) > 1e-6:
                        acc += vals * float(weight)
                        w_used += float(weight)

            # Si ninguno de los padres existe en la tabla previa, heredar del espacio político estable
            if w_used == 0.0:
                sp = self.party_space(party)
                sp_col = f"space_{sp}"
                if sp_col in prev_shares_df.columns:
                    acc = prev_shares_df[sp_col].to_numpy(dtype=np.float64)
                    w_used = 1.0
            elif w_used > 0.0 and w_used < 0.999:
                acc = acc / w_used

            if allowed:
                mask = provs.isin(set(allowed)).to_numpy()
                acc = np.where(mask, acc, 0.0)

            out[f"prior_{party}"] = np.clip(acc, 0.0, 100.0)

        return out

    def aggregate_spaces(self, shares_df: pd.DataFrame) -> pd.DataFrame:
        """Suma las cuotas de partido por los 6 espacios políticos estables."""
        out = pd.DataFrame(index=shares_df.index)
        for sp_id, sp_cfg in self.spaces.items():
            acc = np.zeros(len(shares_df), dtype=np.float64)
            for p in sp_cfg.get("members", []):
                col = f"sh_{p}"
                if col in shares_df.columns:
                    acc += shares_df[col].to_numpy(dtype=np.float64)
            out[f"space_{sp_id}"] = acc
        return out
