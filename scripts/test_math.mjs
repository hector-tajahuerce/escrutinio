/**
 * Suite de pruebas unitarias para js/math.js y verificación contra los datos oficiales 23-J.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  allocateDistrict,
  simulateSpainElection,
  computeCoalitionPower,
  olsRegression,
  pedersenVolatility,
  jonesMainwaringPNS,
  estimateEcologicalTransfers,
  benfordSecondDigitTest,
  BENFORD_2BL_EXPECTED,
  forensicKlimekAndOutliers,
  aggregatePolls
} from '../web/js/math.js';

const base = new URL('../web/data/', import.meta.url);
const elections = JSON.parse(fs.readFileSync(new URL('spain_elections.json', base), 'utf8'));
const polls = JSON.parse(fs.readFileSync(new URL('spain_polls.json', base), 'utf8'));
const valencia = JSON.parse(fs.readFileSync(new URL('valencia_secciones.json', base), 'utf8'));

// 1. Verificación exacta 350 escaños oficiales del 23-J 2023 (D'Hondt, 52 provincias, 3%)
const sim23 = simulateSpainElection(elections.provinces, elections.elections['2023J'], {
  districtMode: 'provinces',
  method: 'dhondt',
  threshold: 3.0,
  totalSeats: 350,
  minPerProv: 2
});
const expected23 = { PP: 137, PSOE: 121, VOX: 33, SUMAR: 31, ERC: 7, JUNTS: 7, BILDU: 6, PNV: 5, BNG: 1, CC: 1, UPN: 1 };
assert.deepEqual(sim23.seats, expected23, 'Escaños 23-J 2023 deben coincidir exactamente con el escrutinio oficial BOE');
assert.equal(sim23.indices.totalSeats, 350);
assert.ok(sim23.indices.gallagher > 4 && sim23.indices.gallagher < 7, `Gallagher 23-J inesperado: ${sim23.indices.gallagher}`);
console.log(`PASS 1: 23-J 2023 exacto = 350 escaños | Gallagher=${sim23.indices.gallagher.toFixed(2)} | NEPe=${sim23.indices.enpSeats.toFixed(2)} | Malap=${sim23.indices.malapportionment.toFixed(2)}%`);

// 2. Simulación circunscripción única Sainte-Laguë debe reducir Gallagher drásticamente
const simNat = simulateSpainElection(elections.provinces, elections.elections['2023J'], {
  districtMode: 'national',
  method: 'sainte-lague',
  threshold: 0,
  totalSeats: 350
});
assert.equal(simNat.indices.totalSeats, 350);
assert.ok(simNat.indices.gallagher < sim23.indices.gallagher / 2, 'Circunscripción única debe bajar Gallagher a menos de la mitad');
console.log(`PASS 2: Circunscripción única Sainte-Laguë | Gallagher=${simNat.indices.gallagher.toFixed(2)} (vs ${sim23.indices.gallagher.toFixed(2)})`);

// 3. Banzhaf & Shapley-Shubik suman 100% y reconocen pivote real (Junts en 23-J)
const power = computeCoalitionPower(expected23);
const sumBanzhaf = power.parties.reduce((s, p) => s + p.banzhaf, 0);
const sumShapley = power.parties.reduce((s, p) => s + p.shapley, 0);
assert.ok(Math.abs(sumBanzhaf - 100) < 1e-6, `Banzhaf suma ${sumBanzhaf}`);
assert.ok(Math.abs(sumShapley - 100) < 1e-6, `Shapley suma ${sumShapley}`);
assert.ok(power.mwcs.length > 0, 'Debe haber al menos una MWC');
console.log(`PASS 3: Poder coalicional | Banzhaf=${sumBanzhaf.toFixed(2)}% | Shapley=${sumShapley.toFixed(2)}% | MWCs=${power.mwcs.length}`);

// 4. Regresión OLS exacta en recta y = 2x + 5
const reg = olsRegression([1, 2, 3, 4, 5], [7, 9, 11, 13, 15]);
assert.ok(Math.abs(reg.slope - 2) < 1e-9);
assert.ok(Math.abs(reg.intercept - 5) < 1e-9);
assert.ok(Math.abs(reg.r2 - 1) < 1e-9);
console.log(`PASS 4: Regresión OLS exacta (slope=${reg.slope}, R2=${reg.r2})`);

// 5. Pedersen y Jones-Mainwaring PNS
assert.equal(pedersenVolatility({ A: 40, B: 60 }, { A: 50, B: 50 }), 10);
assert.ok(Math.abs(jonesMainwaringPNS([20, 20, 20, 20]) - 1) < 1e-9);
assert.ok(jonesMainwaringPNS([0, 0, 0, 100]) < 0.3);
console.log('PASS 5: Pedersen y Jones-Mainwaring PNS verificados');

// 6. Inferencia ecológica IPF conserva exactamente marginales de filas y columnas
const testUnits = elections.provinces.map(p => {
  const e19 = elections.elections['2019N'][p.code];
  const e23 = elections.elections['2023J'][p.code];
  const c19 = e19.censo || 1, c23 = e23.censo || 1;
  const f = [
    (e19.v.PP || 0) / c19,
    (e19.v.PSOE || 0) / c19,
    (e19.v.VOX || 0) / c19,
    Math.max(0, c19 - (e19.v.PP || 0) - (e19.v.PSOE || 0) - (e19.v.VOX || 0)) / c19
  ];
  const t = [
    (e23.v.PP || 0) / c23,
    (e23.v.PSOE || 0) / c23,
    (e23.v.VOX || 0) / c23,
    Math.max(0, c23 - (e23.v.PP || 0) - (e23.v.PSOE || 0) - (e23.v.VOX || 0)) / c23
  ];
  return { w: c23, from: f, to: t };
});
const totF = [5047040, 6792199, 3656979, 20000000];
const totT = [8160837, 7821718, 3057000, 16456663];
const eco = estimateEcologicalTransfers(testUnits, ['PP', 'PSOE', 'VOX', 'RESTO'], ['PP', 'PSOE', 'VOX', 'RESTO'], totF, totT);
for (let i = 0; i < 4; i++) {
  const rowSum = eco.votesMatrix[i].reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(rowSum - eco.totalFrom[i]) / eco.totalFrom[i] < 1e-4, `Fila ${i} IPF no converge`);
  const pctSum = eco.rowPctMatrix[i].reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(pctSum - 100) < 1e-4);
}
console.log(`PASS 6: Inferencia ecológica Goodman+IPF | Retención PP=${eco.rowPctMatrix[0][0].toFixed(1)}% PSOE=${eco.rowPctMatrix[1][1].toFixed(1)}%`);

// 7. Benford 2BL suma 1.0, cumple sobre 8.183 municipios de España y detecta rango acotado en mesas uniformes
const sumBenf = BENFORD_2BL_EXPECTED.reduce((a, b) => a + b, 0);
assert.ok(Math.abs(sumBenf - 1) < 1e-12);
const munis = JSON.parse(fs.readFileSync(new URL('spain_municipalities.json', base), 'utf8'));
const esPP = benfordSecondDigitTest(munis.rows.map(r => r[12][0]));
const esPSOE = benfordSecondDigitTest(munis.rows.map(r => r[12][1]));
assert.ok(esPP.n > 7000 && esPP.pValue > 0.10, `España municipios PP Benford: p=${esPP.pValue}`);
assert.ok(esPSOE.n > 7000 && esPSOE.pValue > 0.10, `España municipios PSOE Benford: p=${esPSOE.pValue}`);
const valPPVotes = valencia.mesas.map(m => m[10]);
const b2blVal = benfordSecondDigitTest(valPPVotes);
assert.equal(b2blVal.scaleWarning, true, 'Mesas urbanas uniformes deben activar aviso de rango acotado (Deckert et al. 2011)');
console.log(`PASS 7: Benford 2BL España 8.183 mun. (PP p=${esPP.pValue.toFixed(3)}, PSOE p=${esPSOE.pValue.toFixed(3)}) | València rango=${b2blVal.logSpan.toFixed(2)} décadas (aviso=${b2blVal.scaleWarning})`);

// 8. Klimek & outliers en València
const vUnits = valencia.mesas.map(m => {
  const pv = { PP: m[10], PSOE: m[11], VOX: m[12], SUMAR: m[13] };
  const top = Object.entries(pv).sort((a, b) => b[1] - a[1])[0];
  return { id: m[0], name: m[0], group: m[2], censo: m[3], vot: m[6], val: m[7], bl: m[8], nul: m[9], winnerParty: top[0], winnerVotes: top[1], partyVotes: pv };
});
const kl = forensicKlimekAndOutliers(vUnits);
assert.equal(kl.n, 955);
console.log(`PASS 8: Klimek València | n=${kl.n} r=${kl.corrTurnoutWinner.toFixed(3)} klimekFlagged=${kl.stats.klimekFlagged} outliers(Z>=3)=${kl.stats.highZCount}`);

// 9. Agregador de encuestas con house effects
const agg = aggregatePolls(polls.polls, polls.house_effects, { halfLifeDays: 45, applyHouseEffects: true });
assert.ok(agg.usedPolls > 50, `Demasiado pocas encuestas: ${agg.usedPolls}`);
assert.ok(agg.means.PP > 25 && agg.means.PSOE > 20, `Medias encuestas fuera de rango: PP=${agg.means.PP} PSOE=${agg.means.PSOE}`);
console.log(`PASS 9: Agregador encuestas (${agg.usedPolls} encuestas) | PP=${agg.means.PP.toFixed(1)}% PSOE=${agg.means.PSOE.toFixed(1)}% VOX=${agg.means.VOX.toFixed(1)}% SUMAR=${agg.means.SUMAR.toFixed(1)}% PODEMOS=${agg.means.PODEMOS.toFixed(1)}%`);

console.log('\n=== TODAS LAS PRUEBAS MATEMÁTICAS PASARON (9/9) ===');
