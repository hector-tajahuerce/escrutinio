/**
 * ESCRUTINIO · Web Worker de Simulación Monte Carlo Electoral v2.1 (base 29-N 2026)
 * Ejecuta 5.000 simulaciones correlacionadas sobre las 52 provincias con reparto D'Hondt oficial.
 */

import { allocateDistrict } from './math.js';

function makeRng(seed) {
  let a = seed >>> 0;
  let spare = null;
  function rand() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function randn() {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = 0, v = 0;
    while (u <= 1e-12) u = rand();
    v = rand();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    spare = mag * Math.sin(2.0 * Math.PI * v);
    return mag * Math.cos(2.0 * Math.PI * v);
  }
  return { rand, randn };
}

self.onmessage = (event) => {
  const {
    runId,
    iterations = 5000,
    means,
    stds,
    provinces,
    base26,
    base23,
    base19,
    pollingErrorScale = 1.0,
    method = 'dhondt',
    threshold = 3.0
  } = event.data;

  const t0 = performance.now();
  const rng = makeRng((Date.now() ^ (runId * 2654435761)) >>> 0);

  const primary = base26 || base23;
  const parties = ['PP', 'PSOE', 'VOX', 'FA', 'ERC', 'BILDU', 'JUNTS', 'ADELANTE', 'COMPROMIS', 'BNG', 'PNV', 'CC', 'UPN', 'SALF', 'PODEMOS'];
  const nP = parties.length;
  const nProv = provinces.length;

  const natBase = {};
  const provWeights = {};
  const provSeats = new Int32Array(nProv);
  const provValid = new Float64Array(nProv);

  let totalValidBase = 0;
  for (let i = 0; i < nProv; i++) {
    const code = provinces[i].code;
    provSeats[i] = provinces[i].seats;
    provValid[i] = primary[code]?.val || 1;
    totalValidBase += provValid[i];
  }

  for (const p of parties) {
    const arr = new Float64Array(nProv);
    let sum = 0;
    for (let i = 0; i < nProv; i++) {
      const code = provinces[i].code;
      const ePrim = primary[code]?.v || {};
      const e23 = base23?.[code]?.v || {};
      const e19 = base19?.[code]?.v || {};
      let v = ePrim[p] || 0;
      if (v <= 0 && !base26) {
        if (p === 'PODEMOS') v = (e19.UP || 0) * 0.7 + (e23.SUMAR || 0) * 0.3;
        else if (p === 'SALF') v = (e23.VOX || 0) * 0.75 + (provValid[i] * 0.025);
        else if (p === 'FA') v = e23.SUMAR || 0;
      }
      arr[i] = v;
      sum += v;
    }
    natBase[p] = sum;
    provWeights[p] = arr;
  }

  const seatSamples = {};
  for (const p of parties) seatSamples[p] = new Int16Array(iterations);

  let countPPVOX = 0;
  let countPPAlone = 0;
  let countPPVOXSALF = 0;
  let countLeftSimple = 0;
  let countPluri = 0;
  let countPluriJunts = 0;
  let countPPFirst = 0;
  let countPSOEFirst = 0;

  const ppVoxSamples = new Int16Array(iterations);
  const pluriSamples = new Int16Array(iterations);

  const baseSigma = {
    PP: 2.15, PSOE: 2.10, VOX: 1.60, FA: 0.95, ADELANTE: 0.45, COMPROMIS: 0.35,
    PODEMOS: 0.40, SALF: 0.65, ERC: 0.42, JUNTS: 0.40, BILDU: 0.32,
    PNV: 0.28, BNG: 0.28, CC: 0.16, UPN: 0.12
  };

  const simShares = new Float64Array(nP);

  for (let it = 0; it < iterations; it++) {
    const blockSwing = rng.randn() * 1.15 * pollingErrorScale;
    const rightTransfer = rng.randn() * 0.90 * pollingErrorScale;
    const leftTransfer = rng.randn() * 0.70 * pollingErrorScale;

    let sumS = 0;
    for (let j = 0; j < nP; j++) {
      const p = parties[j];
      const mu = means[p] || 0;
      if (mu <= 0.02) {
        simShares[j] = 0;
        continue;
      }
      const empiricalSD = Math.max(baseSigma[p] || 0.3, (stds[p] || 0) * 1.0) * pollingErrorScale;
      let delta = rng.randn() * empiricalSD * 0.78;

      if (p === 'PP') delta += blockSwing * 0.65 + rightTransfer * 0.55;
      else if (p === 'VOX') delta += blockSwing * 0.35 - rightTransfer * 0.50;
      else if (p === 'SALF') delta += blockSwing * 0.14 - rightTransfer * 0.15;
      else if (p === 'PSOE') delta -= blockSwing * 0.65 - leftTransfer * 0.45;
      else if (p === 'FA') delta -= blockSwing * 0.22 + leftTransfer * 0.30;
      else if (p === 'ADELANTE' || p === 'COMPROMIS') delta -= blockSwing * 0.08 + leftTransfer * 0.14;
      else if (p === 'PODEMOS') delta -= blockSwing * 0.12 + leftTransfer * 0.16;

      const s = Math.max(0.03, mu + delta);
      simShares[j] = s;
      sumS += s;
    }

    const cap = 97.5;
    if (sumS > cap) {
      const scale = cap / sumS;
      for (let j = 0; j < nP; j++) simShares[j] *= scale;
    }

    const totals = new Int16Array(nP);
    for (let i = 0; i < nProv; i++) {
      const votesObj = {};
      for (let j = 0; j < nP; j++) {
        const p = parties[j];
        const baseV = provWeights[p][i];
        if (baseV <= 0 || simShares[j] <= 0 || natBase[p] <= 0) continue;
        const provNoise = 1 + rng.randn() * 0.045;
        const proj = (simShares[j] / 100) * totalValidBase * (baseV / natBase[p]) * Math.max(0.75, provNoise);
        votesObj[p] = proj;
      }

      const alloc = allocateDistrict(votesObj, provSeats[i], {
        method,
        threshold,
        validTotal: provValid[i]
      });

      for (let j = 0; j < nP; j++) {
        const s = alloc[parties[j]];
        if (s) totals[j] += s;
      }
    }

    for (let j = 0; j < nP; j++) {
      seatSamples[parties[j]][it] = totals[j];
    }

    // Indices: 0:PP, 1:PSOE, 2:VOX, 3:FA, 4:ERC, 5:BILDU, 6:JUNTS, 7:ADELANTE, 8:COMPROMIS, 9:BNG, 10:PNV, 11:CC, 12:UPN, 13:SALF, 14:PODEMOS
    const sPP = totals[0], sPSOE = totals[1], sVOX = totals[2],
          sFA = totals[3], sERC = totals[4], sBILDU = totals[5],
          sJUNTS = totals[6], sADEL = totals[7], sCOMP = totals[8],
          sBNG = totals[9], sPNV = totals[10], sSALF = totals[13], sPOD = totals[14];

    const ppVox = sPP + sVOX;
    const leftAlt = sFA + sADEL + sCOMP + sPOD;
    const pluri = sPSOE + leftAlt + sERC + sBILDU + sPNV + sBNG;
    ppVoxSamples[it] = ppVox;
    pluriSamples[it] = pluri;

    if (sPP >= 176) countPPAlone++;
    if (ppVox >= 176) countPPVOX++;
    if (ppVox + sSALF >= 176) countPPVOXSALF++;
    if (sPSOE + leftAlt >= 176) countLeftSimple++;
    if (pluri >= 176) countPluri++;
    if (pluri + sJUNTS >= 176) countPluriJunts++;
    if (sPP > sPSOE) countPPFirst++;
    else if (sPSOE > sPP) countPSOEFirst++;
  }

  const partySummaries = parties.map((p) => {
    const arr = Array.from(seatSamples[p]).sort((a, b) => a - b);
    const meanSeats = arr.reduce((a, b) => a + b, 0) / iterations;
    const pct = (q) => arr[Math.min(iterations - 1, Math.floor(q * iterations))];
    return {
      party: p,
      voteMean: means[p] || 0,
      mean: meanSeats,
      p5: pct(0.05),
      p25: pct(0.25),
      p50: pct(0.50),
      p75: pct(0.75),
      p95: pct(0.95)
    };
  });

  const buildBlockHist = (typed) => {
    const arr = Array.from(typed).sort((a, b) => a - b);
    const bins = {};
    for (const v of arr) {
      const b = Math.floor(v / 2) * 2;
      bins[b] = (bins[b] || 0) + 1;
    }
    return {
      mean: arr.reduce((a, b) => a + b, 0) / iterations,
      p5: arr[Math.floor(0.05 * iterations)],
      p50: arr[Math.floor(0.50 * iterations)],
      p95: arr[Math.floor(0.95 * iterations)],
      bins
    };
  };

  self.postMessage({
    runId,
    iterations,
    elapsedMs: Math.round(performance.now() - t0),
    partySummaries,
    blocks: {
      ppVox: buildBlockHist(ppVoxSamples),
      pluri: buildBlockHist(pluriSamples)
    },
    probabilities: {
      ppAlone: (countPPAlone / iterations) * 100,
      ppVox: (countPPVOX / iterations) * 100,
      ppVoxSalf: (countPPVOXSALF / iterations) * 100,
      leftSimple: (countLeftSimple / iterations) * 100,
      pluriNoJunts: (countPluri / iterations) * 100,
      pluriWithJunts: (countPluriJunts / iterations) * 100,
      ppFirst: (countPPFirst / iterations) * 100,
      psoeFirst: (countPSOEFirst / iterations) * 100
    }
  });
};
