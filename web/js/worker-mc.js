/**
 * ESCRUTINIO · Web Worker de Simulación Monte Carlo Electoral (5.000–10.000 elecciones)
 * Ejecuta simulaciones correlacionadas sobre las 52 circunscripciones con reparto D'Hondt real,
 * capturando:
 *  - Error correlacionado nacional entre bloques (derecha vs. izquierda)
 *  - Error específico de cada partido (volatilidad histórica de encuestas en España)
 *  - Ruido provincial heterocedástico (swing diferencial territorial)
 *  - Proyección espacial exacta a 52 provincias (23-J para PP/PSOE/VOX/Sumar/Regionales,
 *    10-N 2019 UP para Podemos y patrón 23-J VOX para SALF).
 */

import { allocateDistrict } from './math.js';

// Generador PRNG Mulberry32 rápido y reproducible + Box-Muller Gaussiano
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
    base23,
    base19,
    pollingErrorScale = 1.0,
    method = 'dhondt',
    threshold = 3.0
  } = event.data;

  const t0 = performance.now();
  const rng = makeRng((Date.now() ^ (runId * 2654435761)) >>> 0);

  const parties = ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS', 'SALF', 'ERC', 'JUNTS', 'BILDU', 'PNV', 'BNG', 'CC', 'UPN'];
  const nP = parties.length;
  const nProv = provinces.length;

  // Precomputar bases nacionales y distribución espacial provincial (peso que suma 1 por partido)
  const natBase = {};
  const provWeights = {}; // party -> Float64Array(nProv) de votos base normalizados por provincia
  const provSeats = new Int32Array(nProv);
  const provValid = new Float64Array(nProv);

  let totalValid23 = 0;
  for (let i = 0; i < nProv; i++) {
    const code = provinces[i].code;
    provSeats[i] = provinces[i].seats;
    provValid[i] = base23[code]?.val || 1;
    totalValid23 += provValid[i];
  }

  for (const p of parties) {
    const arr = new Float64Array(nProv);
    let sum = 0;
    for (let i = 0; i < nProv; i++) {
      const code = provinces[i].code;
      const e23 = base23[code]?.v || {};
      const e19 = base19[code]?.v || {};
      let v = 0;
      if (p === 'PODEMOS') {
        // Distribución territorial histórica de Unidas Podemos (10-N 2019) mezclada con Sumar 23-J
        v = (e19.UP || 0) * 0.7 + (e23.SUMAR || 0) * 0.3;
      } else if (p === 'SALF') {
        // Distribución proxy de voto disruptivo derecha (VOX 23-J + peso urbano censo)
        v = (e23.VOX || 0) * 0.75 + (provValid[i] * 0.025);
      } else {
        v = e23[p] || 0;
      }
      arr[i] = v;
      sum += v;
    }
    natBase[p] = sum;
    provWeights[p] = arr;
  }

  // Estructuras de resultados acumulados
  const seatSamples = {};
  for (const p of parties) seatSamples[p] = new Int16Array(iterations);

  // Probabilidades de bloques / mayorías (mayoría absoluta = 176)
  let countPPVOX = 0;
  let countPPAlone = 0;
  let countPPVOXSALF = 0;
  let countLeftSimple = 0;     // PSOE + SUMAR + PODEMOS >= 176
  let countPluri = 0;          // PSOE + SUMAR + PODEMOS + ERC + BILDU + PNV + BNG >= 176
  let countPluriJunts = 0;     // + JUNTS >= 176
  let countPPFirst = 0;
  let countPSOEFirst = 0;

  const ppVoxSamples = new Int16Array(iterations);
  const pluriSamples = new Int16Array(iterations);

  // Incertidumbre empírica por partido (en puntos porcentuales, calibrada sobre MAE histórico español ~1.6–2.4 pp en partidos grandes)
  const baseSigma = {
    PP: 2.35, PSOE: 2.25, VOX: 1.75, SUMAR: 1.25, PODEMOS: 1.10, SALF: 0.95,
    ERC: 0.42, JUNTS: 0.42, BILDU: 0.32, PNV: 0.28, BNG: 0.28, CC: 0.14, UPN: 0.10
  };

  const isRight = new Set(['PP', 'VOX', 'SALF']);
  const isLeft = new Set(['PSOE', 'SUMAR', 'PODEMOS']);

  const simShares = new Float64Array(nP);

  for (let it = 0; it < iterations; it++) {
    // 1. Shock común de bloque (correlación entre partidos del mismo bloque + giro izquierda-derecha)
    const blockSwing = rng.randn() * 1.15 * pollingErrorScale; // + favorece derecha, - favorece izquierda
    const rightTransfer = rng.randn() * 0.95 * pollingErrorScale; // trasvase interno PP <-> VOX
    const leftTransfer = rng.randn() * 0.75 * pollingErrorScale;  // trasvase interno PSOE <-> Sumar/Podemos

    let sumS = 0;
    for (let j = 0; j < nP; j++) {
      const p = parties[j];
      const mu = means[p] || 0;
      if (mu <= 0.02) {
        simShares[j] = 0;
        continue;
      }
      const empiricalSD = Math.max(baseSigma[p] || 0.3, (stds[p] || 0) * 1.1) * pollingErrorScale;
      let delta = rng.randn() * empiricalSD * 0.78;

      if (p === 'PP') delta += blockSwing * 0.68 + rightTransfer * 0.55;
      else if (p === 'VOX') delta += blockSwing * 0.32 - rightTransfer * 0.50;
      else if (p === 'SALF') delta += blockSwing * 0.14 - rightTransfer * 0.15;
      else if (p === 'PSOE') delta -= blockSwing * 0.68 - leftTransfer * 0.50;
      else if (p === 'SUMAR') delta -= blockSwing * 0.22 + leftTransfer * 0.32;
      else if (p === 'PODEMOS') delta -= blockSwing * 0.18 + leftTransfer * 0.24;
      else if (isRight.has(p)) delta += blockSwing * 0.1;
      else if (isLeft.has(p)) delta -= blockSwing * 0.1;

      const s = Math.max(0.05, mu + delta);
      simShares[j] = s;
      sumS += s;
    }

    // Normalizar suavemente si la suma de partidos principales excede 97.5% (dejando ~2.5% a Otros/Blancos)
    const cap = 97.5;
    if (sumS > cap) {
      const scale = cap / sumS;
      for (let j = 0; j < nP; j++) simShares[j] *= scale;
    }

    // 2. Proyectar a las 52 provincias con ruido provincial y repartir escaños
    const totals = new Int16Array(nP);

    for (let i = 0; i < nProv; i++) {
      const votesObj = {};
      for (let j = 0; j < nP; j++) {
        const p = parties[j];
        const baseV = provWeights[p][i];
        if (baseV <= 0 || simShares[j] <= 0 || natBase[p] <= 0) continue;
        // Votos proyectados = (simShare/100 * totalValid23) * (baseV / natBase[p]) * ruido provincial
        const provNoise = 1 + rng.randn() * 0.048;
        const proj = (simShares[j] / 100) * totalValid23 * (baseV / natBase[p]) * Math.max(0.75, provNoise);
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

    // 3. Registrar iteración
    for (let j = 0; j < nP; j++) {
      seatSamples[parties[j]][it] = totals[j];
    }

    const sPP = totals[0], sPSOE = totals[1], sVOX = totals[2],
          sSUM = totals[3], sPOD = totals[4], sSALF = totals[5],
          sERC = totals[6], sJUNTS = totals[7], sBILDU = totals[8],
          sPNV = totals[9], sBNG = totals[10];

    const ppVox = sPP + sVOX;
    const pluri = sPSOE + sSUM + sPOD + sERC + sBILDU + sPNV + sBNG;
    ppVoxSamples[it] = ppVox;
    pluriSamples[it] = pluri;

    if (sPP >= 176) countPPAlone++;
    if (ppVox >= 176) countPPVOX++;
    if (ppVox + sSALF >= 176) countPPVOXSALF++;
    if (sPSOE + sSUM + sPOD >= 176) countLeftSimple++;
    if (pluri >= 176) countPluri++;
    if (pluri + sJUNTS >= 176) countPluriJunts++;
    if (sPP > sPSOE) countPPFirst++;
    else if (sPSOE > sPP) countPSOEFirst++;
  }

  // 4. Resumir distribuciones, percentiles (p5, p25, p50, p75, p95) e histogramas
  const partySummaries = parties.map((p) => {
    const arr = Array.from(seatSamples[p]).sort((a, b) => a - b);
    const meanSeats = arr.reduce((a, b) => a + b, 0) / iterations;
    const pct = (q) => arr[Math.min(iterations - 1, Math.floor(q * iterations))];

    // Histograma compacto
    const minS = arr[0];
    const maxS = arr[iterations - 1];
    const hist = {};
    for (let i = 0; i < iterations; i++) {
      const v = arr[i];
      hist[v] = (hist[v] || 0) + 1;
    }

    return {
      party: p,
      voteMean: means[p] || 0,
      mean: meanSeats,
      p5: pct(0.05),
      p25: pct(0.25),
      p50: pct(0.50),
      p75: pct(0.75),
      p95: pct(0.95),
      min: minS,
      max: maxS,
      hist
    };
  });

  // Histogramas de bloques (PP+VOX y Bloque Plurinacional sin Junts)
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
