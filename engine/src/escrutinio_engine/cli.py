"""Interfaz de línea de comandos para el motor predictivo ESCRUTINIO Engine."""

from __future__ import annotations

import argparse
from pathlib import Path

from .pipeline import EscrutinioPipeline


def main() -> None:
    parser = argparse.ArgumentParser(
        prog="escrutinio-engine",
        description="Motor algorítmico de predicción electoral por sección censal (Ensemble: Estructural + MRP + ML)",
    )
    parser.add_argument("command", choices=["run"], help="Acción a ejecutar")
    parser.add_argument(
        "--engine-dir",
        type=Path,
        default=Path(__file__).resolve().parents[2],
        help="Directorio raíz de /engine",
    )
    parser.add_argument(
        "--raw-dir",
        type=Path,
        default=Path("/tmp/escrutinio_raw"),
        help="Directorio con parquets de Interior y zips del INE",
    )
    parser.add_argument(
        "--json-dir",
        type=Path,
        default=Path("/tmp/escrutinio_json"),
        help="Directorio con históricos de encuestas exportados",
    )
    args = parser.parse_args()

    if args.command == "run":
        pipe = EscrutinioPipeline(args.engine_dir, args.raw_dir, args.json_dir)
        pipe.run()


if __name__ == "__main__":
    main()
