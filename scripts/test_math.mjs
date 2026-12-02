/**
 * Suite de pruebas matemáticas del motor web de predicción (D'Hondt, coaliciones y encuestas).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  allocateDistrict,
  simulateSpainElection,
  computeCoalitionPower,
  aggregatePolls,
  allocateLesCorts,
  computeDistrictLastSeatMargin
} from '../web/js/math.js';

const base = new URL('../web/data/', import.meta.url);
const elections = JSON.parse(fs.readFileSync(new URL('spain_elections.json', base), 'utf8'));
const polls = JSON.parse(fs.readFileSync(new URL('spain_polls.json', base), 'utf8'));
const bundle = JSON.parse(fs.readFileSync(new URL('forecast_bundle.json', base), 'utf8'));

// 1. Verificación exacta 350 escaños oficiales del 23-J 2023 (D'Hondt, 52 provincias, barrera 3%)
const provs23 = elections.provinces.map(p => ({ ...p, seats: p.seats_2023 ?? p.seats }));
const sim23 = simulateSpainElection(provs23, elections.elections['2023J'], {
  districtMode: 'provinces',
  method: 'dhondt',
  threshold: 3.0,
  totalSeats: 350,
  minPerProv: 2
});
const expected23 = { PP: 137, PSOE: 121, VOX: 33, SUMAR: 31, ERC: 7, JUNTS: 7, BILDU: 6, PNV: 5, BNG: 1, CC: 1, UPN: 1 };
assert.deepEqual(sim23.seats, expected23);
assert.equal(sim23.indices.totalSeats, 350);

// 1B. Verificación exacta 350 escaños oficiales del 29-N 2026
const sim26 = simulateSpainElection(elections.provinces, elections.elections['2026N'], {
  districtMode: 'provinces',
  method: 'dhondt',
  threshold: 3.0,
  totalSeats: 350,
  minPerProv: 2
});
const expected26 = { PP: 132, PSOE: 116, VOX: 52, ERC: 11, FA: 10, BILDU: 7, JUNTS: 5, ADELANTE: 4, BNG: 3, COMPROMIS: 3, PNV: 3, CC: 2, UPN: 2 };
assert.deepEqual(sim26.seats, expected26);
assert.equal(sim26.indices.totalSeats, 350);
console.log('PASS 1: Reparto D\'Hondt 52 provincias verificado (350 escaños exactos 23-J y 29-N 2026)');

// 2. Banzhaf & Shapley-Shubik sobre el Congreso previsto por el Ensemble
const predSeats = Object.fromEntries(bundle.national.parties.filter(p => p.seats_p50 > 0).map(p => [p.party, p.seats_p50]));
const power = computeCoalitionPower(predSeats, 176);
const sumB = power.parties.reduce((s, p) => s + p.banzhaf, 0);
const sumS = power.parties.reduce((s, p) => s + p.shapley, 0);
assert.ok(Math.abs(sumB - 100) < 1e-6);
assert.ok(Math.abs(sumS - 100) < 1e-6);
assert.ok(power.mwcs.length > 0);
console.log(`PASS 2: Poder coalicional sobre pronóstico Ensemble | MWCs=${power.mwcs.length}`);

// 3. Agregador de encuestas con house effects empíricos
const agg = aggregatePolls(polls.polls, polls.house_effects, { halfLifeDays: 45, applyHouseEffects: true });
assert.ok(agg.usedPolls > 50);
assert.ok(agg.means.PP > 25 && agg.means.PSOE > 20);
console.log(`PASS 3: Agregador de encuestas (${agg.usedPolls} sondeos) | PP=${agg.means.PP.toFixed(1)}% PSOE=${agg.means.PSOE.toFixed(1)}%`);

// 4. Integridad del bundle predictivo Python (las 8 salidas + ensemble bate al baseline OOS)
assert.ok(bundle.backtest.summary.ensemble.section_mae_pp < bundle.backtest.summary.baseline.section_mae_pp);
assert.ok(bundle.forecast_timeseries.length >= 20);
assert.ok(Object.keys(bundle.provinces).length === 52);
assert.ok(Object.keys(bundle.valencia_sections).length >= 580);
assert.ok(Object.keys(bundle.explainability).length >= 5);
assert.ok(Object.keys(bundle.voter_profiles).length >= 5);
console.log(`PASS 4: forecast_bundle.json íntegro (Ensemble ${bundle.backtest.summary.ensemble.section_mae_pp} pp < Baseline ${bundle.backtest.summary.baseline.section_mae_pp} pp)`);

// 5. Les Corts Valencianes (99 esc., barrera 5% autonómica) + último escaño D'Hondt
const cv = JSON.parse(fs.readFileSync(new URL('cv_corts.json', base), 'utf8'));
const cv23Provs = cv.elections['2023'].provinces;
const cvAlloc23 = allocateLesCorts(
  { '03': cv23Provs['03'].v, '12': cv23Provs['12'].v, '46': cv23Provs['46'].v },
  { '03': cv23Provs['03'].val, '12': cv23Provs['12'].val, '46': cv23Provs['46'].val },
  { thresholdPct: 5.0 }
);
assert.deepEqual(cvAlloc23.totals, { PP: 40, PSOE: 31, COMPROMIS: 15, VOX: 13 });
assert.ok(cv.municipalities.length >= 540);
const m28 = computeDistrictLastSeatMargin(bundle.provinces['28'].shares, 38, { thresholdPct: 3.0, validTotal: 100 });
assert.ok(m28 && m28.winner && m28.challenger && m28.ppNeeded >= 0);
console.log(`PASS 5: Les Corts CV (99 esc. exactos 2023, ${cv.municipalities.length} municipios, ${cv.polls.length} encuestas) + último escaño verificados`);

// 6. Parlamento Europeo (61 esc. exactos 9-J 2024) + Comarcas/OOS CV + SEPE 2025 activo
const eu = JSON.parse(fs.readFileSync(new URL('eu_parliament.json', base), 'utf8'));
const eu24Alloc = allocateDistrict(eu.elections['2024E'].votes, 61, { method: 'dhondt', threshold: 0, validTotal: eu.elections['2024E'].valid_votes });
assert.deepEqual(eu24Alloc, { PP: 22, PSOE: 20, VOX: 6, AHORA_REP: 3, SUMAR: 3, SALF: 3, PODEMOS: 2, JUNTS: 1, CEUS: 1 });
assert.ok(cv.backtest && cv.backtest.province_mae_pp < 2.0 && cv.comarcas.length >= 30);
const layers = JSON.parse(fs.readFileSync(new URL('layers_meta.json', base), 'utf8'));
assert.ok(layers.sepe.active && layers.sepe.n_municipalities > 8000);
console.log(`PASS 6: Europarl 61 (9-J 2024 exacto), CV OOS (${cv.backtest.province_mae_pp} pp, ${cv.comarcas.length} comarcas) y SEPE (${layers.sepe.n_municipalities} mun.) verificados`);

console.log('\n=== TODAS LAS PRUEBAS DEL MOTOR PREDICTIVO PASARON (6/6) ===');
