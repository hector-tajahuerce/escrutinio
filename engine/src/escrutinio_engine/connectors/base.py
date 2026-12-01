"""Interfaces genéricas de conectores para soportar cualquier tipo de elección futura."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Dict, List

import pandas as pd


@dataclass(frozen=True)
class ElectionSpec:
    election_id: str
    code: str
    date: str
    ine_year: int
    incumbent_space: str
    incumbent_party: str
    macro: Dict[str, float]


class ElectionConnector(ABC):
    """Protocolo que debe implementar cualquier conector (generales, autonómicas, municipales, europeas)."""

    @abstractmethod
    def load_section_results(self, spec: ElectionSpec) -> pd.DataFrame:
        """Devuelve un DataFrame canónico a nivel sección censal:
        [tract_code, prov_code, mun_code, censo, votantes, validos, blancos, nulos, turnout, sh_<PARTY>...]
        """
        raise NotImplementedError


class ContextConnector(ABC):
    """Protocolo para capas de estratificación social y contexto (INE, SEPE, MITMA, digital)."""

    @abstractmethod
    def load_features(self, ine_year: int, tract_codes: List[str]) -> pd.DataFrame:
        """Devuelve features indexadas por `tract_code` sin fuga de información futura."""
        raise NotImplementedError
