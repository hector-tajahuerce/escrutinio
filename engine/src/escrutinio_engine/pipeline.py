"""Orquestador principal del motor predictivo ESCRUTINIO Engine v2.0.

Ejecuta el pipeline completo por capas verificables:
  1. Ingesta canónica de 5 generales (~182.000 secciones censales: 2015-D..2023-J) + crosswalk + momentum 2 ciclos
  2. Capas de estratificación social INE (ADRH + Padrón + Censo 2021 + Gini + fuentes de ingreso) sin fuga temporal
  3. Encuestas históricas (2.379) y recientes (334) + house effects preelectorales + conector opcional CIS (MRP)
  4. Backtesting temporal estricto (leave-one-election-out 2019-A, 2019-N, 2023-J) y pesos óptimos OOS
  5. Entrenamiento final (Etapa 1 participación + Estructural Log-Odds + MRP Log-Odds + ML GBDT + Monte Carlo 52 prov.)
  6. Exportación del bundle completo a `web/data/forecast_bundle.json` + validación real OOS 29-N 2026
"""

from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List

import numpy as np
import pandas as pd
import yaml

from .apportionment import OFFICIAL_SEATS_2023
from .backtest import (
    BACKTEST_PARTIES_BY_ELEC,
    build_pre_election_expected_map,
    compute_national_actuals,
    run_temporal_backtest,
)
from .connectors.base import ElectionSpec
from .connectors.cis_mrp import CISMicrodataConnector, build_census_poststrat_cells
from .connectors.ine_strata import INESocialStrataConnector
from .connectors.interior import CORE_TRACKED_PARTIES, InteriorCongressConnector, align_sections_crosswalk
from .connectors.polls import SpanishPollsConnector
from .eval_29n import evaluate_29n_out_of_sample
from .lineage import PartyLineage
from .models.ensemble import (
    aggregate_sections_to_provinces,
    blend_predictions,
    run_correlated_monte_carlo,
)
from .models.ml_gbdt import MLGradientBoostModel
from .models.mrp import MRPPoststratModel
from .models.structural import StructuralBayesianModel
from .models.turnout import TurnoutStageModel


class EscrutinioPipeline:
    """Pipeline reproducible del motor algorítmico de predicción electoral (v2.0)."""

    def __init__(self, engine_dir: Path, raw_data_dir: Path, json_data_dir: Path):
        self.engine_dir = Path(engine_dir)
        self.raw_data_dir = Path(raw_data_dir)
        self.json_data_dir = Path(json_data_dir)

        with open(self.engine_dir / "config" / "pipeline.yaml", "r", encoding="utf-8") as f:
            self.cfg = yaml.safe_load(f)

        self.lineage = PartyLineage.from_yaml(self.engine_dir / "config" / "lineage.yaml")
        self.interior = InteriorCongressConnector(self.raw_data_dir, self.lineage)
        self.strata = INESocialStrataConnector(
            self.raw_data_dir,
            sepe_csv=self.engine_dir / self.cfg["paths"]["sepe_csv"],
            mitma_csv=self.engine_dir / self.cfg["paths"]["mitma_csv"],
            digital_csv=self.engine_dir / self.cfg["paths"]["digital_signals_csv"],
        )
        self.polls = SpanishPollsConnector(
            hist_json=self.json_data_dir / "all_hist_surveys.json",
            live_polls_json=(self.engine_dir / "../web/data/spain_polls.json").resolve(),
        )
        self.cis = CISMicrodataConnector(
            cis_dir=self.engine_dir / self.cfg["paths"]["cis_microdata_dir"],
            lineage=self.lineage,
        )

    def _build_historical_panels(self) -> tuple[Dict[str, pd.DataFrame], Dict[str, dict], Dict[str, dict]]:
        """Construye los paneles canónicos por sección censal (2015-D..2023-J) + lags y momentum 2 ciclos."""
        specs_by_id: Dict[str, dict] = {}
        raw_sections: Dict[str, pd.DataFrame] = {}

        for ecfg in self.cfg["elections"]:
            spec = ElectionSpec(
                election_id=ecfg["id"],
                code=ecfg["code"],
                date=ecfg["date"],
                ine_year=int(ecfg["ine_year"]),
                incumbent_space=ecfg["incumbent_space"],
                incumbent_party=ecfg["incumbent_party"],
                macro=ecfg["macro"],
            )
            specs_by_id[spec.election_id] = ecfg
            sec_df = self.interior.load_section_results(spec)
            feats = self.strata.load_features(spec.ine_year, sec_df["tract_code"].tolist())
            merged = sec_df.merge(
                feats.drop(columns=["prov_code", "mun_code"], errors="ignore"),
                on="tract_code",
                how="left",
            )
            for mk, mv in spec.macro.items():
                merged[mk] = float(mv)
            raw_sections[spec.election_id] = merged

        ordered = [e["id"] for e in self.cfg["elections"]]
        panels: Dict[str, pd.DataFrame] = {}
        crosswalk_stats: Dict[str, dict] = {}

        sh_cols = [f"sh_{p}" for p in CORE_TRACKED_PARTIES]
        sp_cols = [f"space_{s}" for s in self.lineage.spaces.keys()]
        lag_cols = ["turnout"] + sh_cols + sp_cols

        for idx, eid in enumerate(ordered):
            cur = raw_sections[eid].copy()
            if idx == 0:
                panels[eid] = cur
                continue

            prev_eid = ordered[idx - 1]
            prev = raw_sections[prev_eid]
            aligned, cw_stat = align_sections_crosswalk(prev, cur, lag_cols)
            crosswalk_stats[f"{prev_eid}->{eid}"] = cw_stat

            cur["prev_turnout"] = aligned["turnout"].to_numpy(dtype=np.float64)
            cur["turnout_delta"] = cur["turnout"].to_numpy(dtype=np.float64) - cur["prev_turnout"].to_numpy(dtype=np.float64)

            for sp_c in sp_cols:
                cur[f"prev_{sp_c}"] = aligned[sp_c].to_numpy(dtype=np.float64)

            # Momentum longitudinal de 2 ciclos (t-1 menos t-2) cuando existen >= 2 elecciones previas
            if idx >= 2:
                prev2 = raw_sections[ordered[idx - 2]]
                aligned2, _ = align_sections_crosswalk(prev2, cur, sp_cols)
                for sp_c in sp_cols:
                    sp_name = sp_c.replace("space_", "")
                    cur[f"mom_space_{sp_name}"] = cur[f"prev_{sp_c}"].to_numpy(dtype=np.float64) - aligned2[sp_c].to_numpy(dtype=np.float64)
            else:
                for sp_c in sp_cols:
                    sp_name = sp_c.replace("space_", "")
                    cur[f"mom_space_{sp_name}"] = 0.0

            prior_df = self.lineage.inherited_prior_shares(
                aligned, CORE_TRACKED_PARTIES, prov_col="prov_code"
            )
            for col in prior_df.columns:
                cur[col] = prior_df[col].to_numpy(dtype=np.float64)

            panels[eid] = cur

        return panels, specs_by_id, crosswalk_stats

    def _build_live_frame(
        self,
        base_23j: pd.DataFrame,
        prev_19n: pd.DataFrame,
        forecast_parties: List[str],
    ) -> pd.DataFrame:
        """Construye el frame actual (~36.000 secciones censales, INE 2024 + linaje 23-J + momentum 19N->23J)."""
        live_ctx = self.cfg["live_context"]
        df = base_23j[["tract_code", "prov_code", "mun_code", "censo", "turnout"]].copy()
        df = df.rename(columns={"turnout": "prev_turnout"})

        feats_24 = self.strata.load_features(int(live_ctx["ine_year"]), df["tract_code"].tolist())
        df = df.merge(feats_24.drop(columns=["prov_code", "mun_code"], errors="ignore"), on="tract_code", how="left")

        for mk, mv in live_ctx["macro"].items():
            df[mk] = float(mv)

        sp_cols = [f"space_{sp}" for sp in self.lineage.spaces.keys()]
        aligned_19n, _ = align_sections_crosswalk(prev_19n, base_23j, sp_cols)
        for sp in self.lineage.spaces.keys():
            cur_sp = base_23j[f"space_{sp}"].to_numpy(dtype=np.float64)
            df[f"prev_space_{sp}"] = cur_sp
            df[f"mom_space_{sp}"] = cur_sp - aligned_19n[f"space_{sp}"].to_numpy(dtype=np.float64)

        prior_df = self.lineage.inherited_prior_shares(base_23j, forecast_parties, prov_col="prov_code")
        for col in prior_df.columns:
            df[col] = prior_df[col].to_numpy(dtype=np.float64)

        return df

    def _build_mobilization_matrix(
        self,
        live_df: pd.DataFrame,
        pred_shares: pd.DataFrame,
        turnout_pred: np.ndarray,
        parties: List[str],
    ) -> dict:
        cells = build_census_poststrat_cells(live_df)
        censo = live_df["censo"].to_numpy(dtype=np.float64)
        voters = censo * (np.clip(turnout_pred, 20.0, 96.0) / 100.0)
        tot_censo = max(1.0, float(censo.sum()))

        inc = live_df["log_income_hh"].to_numpy(dtype=np.float64)
        q33, q66 = np.nanpercentile(inc, [33.3, 66.7])

        strata_masks = {
            "jovenes": ("Jóvenes (18–34)", cells["w_age_young"].to_numpy()),
            "mayores_65": ("Mayores (≥ 65)", cells["w_age_senior"].to_numpy()),
            "renta_baja": ("Rentas bajas (T1)", (inc <= q33).astype(np.float64)),
            "renta_alta": ("Rentas altas (T3)", (inc >= q66).astype(np.float64)),
            "rural": ("Hábitat rural (< 5k)", cells["w_rural"].to_numpy()),
            "urbano": ("Gran ciudad (> 100k)", cells["w_urban"].to_numpy()),
        }

        major = ["PP", "PSOE", "VOX", "SUMAR", "PODEMOS", "SALF", "ERC", "JUNTS", "BILDU", "PNV", "BNG"]
        out_strata = []
        for sid, (label, frac) in strata_masks.items():
            s_censo = censo * frac
            s_voters = voters * frac
            sc_sum = max(1.0, float(s_censo.sum()))
            sv_sum = max(1.0, float(s_voters.sum()))
            party_dist = {}
            for p in major:
                if p in pred_shares.columns:
                    sh = float(np.dot(s_voters, pred_shares[p].to_numpy()) / sv_sum)
                    if sh >= 0.3:
                        party_dist[p] = round(sh, 2)
            out_strata.append({
                "id": sid,
                "label": label,
                "censo_share_pct": round(float(sc_sum / tot_censo * 100.0), 1),
                "base_turnout_pct": round(float(sv_sum / sc_sum * 100.0), 1),
                "party_shares": party_dist,
            })

        return {
            "strata": out_strata,
            "note": "Cada desplazamiento de participación (±10 pp) añade o resta votantes según el peso censal y distribución de voto del estrato.",
        }

    def run(self) -> dict:
        t0 = time.perf_counter()
        print("[1/6] Cargando 5 generales por sección censal (2015-D..2023-J) + crosswalk + momentum...")
        panels, specs_by_id, crosswalk_stats = self._build_historical_panels()
        ordered_ids = [e["id"] for e in self.cfg["elections"]]
        for eid in ordered_ids:
            df = panels[eid]
            print(f"      {eid}: {len(df):,} secciones · censo {int(df['censo'].sum()):,}")

        cis_df, cis_meta = self.cis.load_microdata()
        print(f"[2/6] Conector CIS MRP: {cis_meta['mode']} (entrevistas={cis_meta['n_respondents']})")

        mcfg = self.cfg["modeling"]
        seed = int(mcfg["random_seed"])
        camp_hl = int(mcfg["campaign_poll_halflife_days"])
        camp_win = int(mcfg["campaign_poll_window_days"])
        live_hl = int(mcfg["live_poll_halflife_days"])
        live_win = int(mcfg["live_poll_window_days"])

        print(f"[3/6] Backtesting temporal estricto OOS (2019-A, 2019-N, 2023-J · hl={camp_hl}d, depth={mcfg['ml_max_depth']})...")
        bt_report, learned_weights, calibrated_sd = run_temporal_backtest(
            panels,
            specs_by_id,
            self.polls,
            self.lineage,
            cis_microdata=cis_df,
            seed=seed,
            campaign_halflife=camp_hl,
            campaign_window=camp_win,
            ml_max_iter=int(mcfg["ml_max_iter"]),
            ml_max_depth=int(mcfg["ml_max_depth"]),
            ml_learning_rate=float(mcfg["ml_learning_rate"]),
        )
        print(f"      Pesos óptimos OOS: {learned_weights}")
        for mname, mres in bt_report["summary"].items():
            print(
                f"      {mname:11s} | Sec MAE={mres['section_mae_pp']:.3f} pp | RMSE={mres['section_rmse_pp']:.3f} | "
                f"Prov MAE={mres['province_mae_pp']:.3f} pp | Esc. MAE={mres['seat_mae_major']:.2f} | "
                f"Desasig={mres['seat_misallocated_avg']:.1f} | IC90={mres['ci90_coverage_pct']:.1f}%"
            )

        print("[4/6] Entrenando modelos v2.0 finales sobre 4 transiciones (2016-J..2023-J, ~145k secciones)...")
        forecast_parties: List[str] = self.lineage.forecast_parties
        train_ids = [eid for eid in ("2016J", "2019A", "2019N", "2023J") if eid in panels]
        train_all = pd.concat([panels[eid] for eid in train_ids], ignore_index=True)

        all_actuals = {
            eid: compute_national_actuals(panels[eid], BACKTEST_PARTIES_BY_ELEC.get(eid, forecast_parties))
            for eid in ordered_ids if eid in panels
        }
        train_exp = build_pre_election_expected_map(
            train_ids, specs_by_id, self.polls, all_actuals, ordered_ids,
            half_life_days=camp_hl, window_days=camp_win,
        )

        he_live = self.polls.calibrate_house_effects(all_actuals, ordered_ids)
        for firm, d in self.polls.house_effects_23j.items():
            if firm not in he_live:
                k = float(d.get("n", 1))
                sh = min(0.75, k / (k + 4.0))
                he_live[firm] = {p: round(float(np.clip(float(v) * sh, -2.5, 2.5)), 3) for p, v in d.items() if p != "n"}

        ref_date = self.cfg["live_context"]["reference_date"]
        poll_means, poll_stds, n_live_polls = self.polls.aggregate_for_election(
            "LIVE",
            ref_date,
            forecast_parties,
            house_effects=he_live,
            half_life_days=live_hl,
            window_days=live_win,
            apply_momentum=True,
        )
        digital_sig = self.strata.load_digital_signals()

        live_df = self._build_live_frame(panels["2023J"], panels["2019N"], forecast_parties)

        # Etapa 1: Participación
        turnout_mdl = TurnoutStageModel(random_seed=seed).fit(train_all)
        live_turnout = turnout_mdl.predict(live_df)
        live_df["turnout_delta"] = live_turnout - live_df["prev_turnout"].to_numpy(dtype=np.float64)

        # Etapa 2: Los tres modelos v2.0 del ensemble
        struct_mdl = StructuralBayesianModel(self.lineage).fit(train_all, forecast_parties, train_exp)
        pred_struct = struct_mdl.predict(live_df, forecast_parties, poll_means, poll_stds, live_turnout, digital_sig)

        mrp_mdl = MRPPoststratModel(self.lineage, cis_microdata=cis_df).fit(train_all, forecast_parties)
        pred_mrp = mrp_mdl.predict(live_df, forecast_parties, poll_means, live_turnout)

        ml_mdl = MLGradientBoostModel(
            self.lineage,
            max_iter=int(mcfg["ml_max_iter"]),
            max_depth=int(mcfg["ml_max_depth"]),
            learning_rate=float(mcfg["ml_learning_rate"]),
            random_seed=seed,
        ).fit(train_all, forecast_parties, train_exp)
        pred_ml = ml_mdl.predict(live_df, forecast_parties, poll_means, live_turnout)

        pred_ens = blend_predictions({"structural": pred_struct, "mrp": pred_mrp, "ml": pred_ml}, learned_weights)

        print("[5/6] Calculando Monte Carlo correlacionado (5.000 corridas, 52 prov.), SHAP y MRP...")
        prov_votes, prov_valid, prov_turnout = aggregate_sections_to_provinces(live_df, pred_ens, live_turnout, forecast_parties)
        mc = run_correlated_monte_carlo(
            prov_votes,
            prov_valid,
            forecast_parties,
            party_error_sd=calibrated_sd,
            n_draws=int(mcfg["monte_carlo_draws"]),
            seed=seed,
            seats_by_prov=OFFICIAL_SEATS_2023,
        )

        for code, pinfo in mc["provinces"].items():
            pinfo["turnout"] = round(prov_turnout.get(code, 70.0), 1)

        val_mask = live_df["mun_code"] == "46250"
        val_sub = live_df.loc[val_mask]
        val_pred = pred_ens.loc[val_mask]
        val_t = live_turnout[val_mask.to_numpy()]
        val_sections_pred: Dict[str, dict] = {}
        val_parties = ["PP", "PSOE", "VOX", "SUMAR", "PODEMOS", "SALF"]

        for idx_row, (_, row) in enumerate(val_sub.iterrows()):
            tc = str(row["tract_code"])
            sh = {p: round(float(val_pred.iloc[idx_row][p]), 1) for p in val_parties if p in val_pred.columns}
            ranked = sorted(sh.items(), key=lambda x: x[1], reverse=True)
            top_p, top_v = ranked[0]
            sec_v = ranked[1][1] if len(ranked) > 1 else 0.0
            margin = max(0.0, top_v - sec_v)
            uncert = round(float(100.0 / (1.0 + np.exp(margin / 4.2))), 1)
            val_sections_pred[tc] = {
                "winner": top_p,
                "margin": round(margin, 1),
                "uncertainty": uncert,
                "turnout": round(float(val_t[idx_row]), 1),
                "shares": sh,
            }

        shap_exp = ml_mdl.compute_shap_explainability(live_df, pred_ens, ["PP", "PSOE", "VOX", "SUMAR", "PODEMOS", "SALF", "ERC", "JUNTS", "BILDU", "PNV"])
        voter_profiles = mrp_mdl.compute_voter_profiles(live_df, pred_ens, live_turnout, ["PP", "PSOE", "VOX", "SUMAR", "PODEMOS", "SALF", "ERC", "JUNTS", "BILDU", "PNV"])
        ts_series = self.polls.build_daily_forecast_series(forecast_parties, he_live, half_life_days=live_hl)
        mob_sim = self._build_mobilization_matrix(live_df, pred_ens, live_turnout, forecast_parties)

        nat_turnout = float(np.average(live_turnout, weights=np.maximum(live_df["censo"].to_numpy(dtype=np.float64), 1.0)))

        val_w_live = np.maximum(live_df["censo"].to_numpy(dtype=np.float64) * (live_turnout / 100.0), 1.0)
        comp_live = {}
        for cname, cpred in (("structural", pred_struct), ("mrp", pred_mrp), ("ml", pred_ml), ("ensemble", pred_ens)):
            comp_live[cname] = {
                p: round(float(np.average(cpred[p].to_numpy(), weights=val_w_live)), 2)
                for p in ["PP", "PSOE", "VOX", "SUMAR", "PODEMOS", "SALF"]
            }

        elapsed = round(time.perf_counter() - t0, 2)
        bundle = {
            "meta": {
                "version": self.cfg["version"],
                "election_type": self.cfg["election_type"],
                "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "reference_date": ref_date,
                "elapsed_sec": elapsed,
                "n_sections_live": int(len(live_df)),
                "n_train_rows": int(len(train_all)),
                "n_elections_train": len(ordered_ids),
                "n_polls_live": int(n_live_polls),
                "cis_mrp": cis_meta,
                "optional_layers": self.strata.optional_layers_loaded,
                "crosswalk_stats": crosswalk_stats,
                "veda_electoral": self.cfg["veda_electoral"],
            },
            "national": {
                "turnout_mean": round(nat_turnout, 1),
                "turnout_p5": round(max(45.0, nat_turnout - 3.6), 1),
                "turnout_p95": round(min(85.0, nat_turnout + 3.6), 1),
                "parties": mc["party_summaries"],
                "by_component": comp_live,
                "probabilities": mc["probabilities"],
                "blocks": mc["blocks"],
            },
            "provinces": mc["provinces"],
            "valencia_sections": val_sections_pred,
            "backtest": bt_report,
            "explainability": shap_exp,
            "voter_profiles": voter_profiles,
            "forecast_timeseries": ts_series,
            "mobilization_simulator": mob_sim,
        }

        print(f"[6/6] Exportando bundle predictivo ({elapsed}s) y validando 29-N 2026 OOS...")
        out_bundle = (self.engine_dir / self.cfg["paths"]["output_bundle"]).resolve()
        out_bundle.parent.mkdir(parents=True, exist_ok=True)
        out_bundle.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

        # Adjuntar evaluación prospectiva real del 29-N 2026 si existe el escrutinio oficial
        r29_path = (self.engine_dir / self.cfg["paths"].get("results_29n_json", "data/processed/resultados_29n_2026.json")).resolve()
        se_path = (self.engine_dir / "../web/data/spain_elections.json").resolve()
        if r29_path.exists() and se_path.exists():
            v29 = evaluate_29n_out_of_sample(out_bundle, se_path, r29_path, write_into_bundle=True)
            bt_report["validation_29n"] = v29
            print(
                f"      29-N 2026 OOS | Ciego 16m: {v29['blind_jul25']['winner_hits']}/52 prov · "
                f"Pre-veda Nov-26: Ens MAE={v29['preveda_nov26']['ensemble']['seat_mae_major']} esc "
                f"(Prov {v29['preveda_nov26']['ensemble']['province_mae_pp']} pp) vs Base MAE={v29['preveda_nov26']['baseline']['seat_mae_major']} esc"
            )

        out_bt = (self.engine_dir / self.cfg["paths"]["output_backtest"]).resolve()
        out_bt.parent.mkdir(parents=True, exist_ok=True)
        out_bt.write_text(json.dumps(bt_report, ensure_ascii=False, indent=2), encoding="utf-8")

        size_kb = out_bundle.stat().st_size / 1024.0
        print(f"      OK {out_bundle} ({size_kb:.1f} KB)")
        return bundle
