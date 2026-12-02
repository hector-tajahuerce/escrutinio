/**
 * ESCRUTINIO · Motor matemático, econométrico, de teoría de juegos y auditoría forense
 * Módulo puro (sin DOM), verificable con Node.js y usable dentro de Web Workers.
 */

import { partyMeta } from './constants.js';

/* ============================================================================
 * 1. REPARTO DE ESCAÑOS E INGENIERÍA ELECTORAL
 * ========================================================================== */

/**
 * Reparte `seats` escaños en una circunscripción según fórmula electoral.
 * @param {Record<string, number>} votes - Mapa partido -> votos válidos a candidatura
 * @param {number} seats - Magnitud de la circunscripción (M)
 * @param {object} opts
 * @param {'dhondt'|'sainte-lague'|'sainte-lague-mod'|'hare'|'droop'|'fptp'} opts.method
 * @param {number} opts.threshold - Barrera legal en porcentaje (p. ej. 3.0 para 3%), sobre `validTotal`
 * @param {number} [opts.validTotal] - Votos válidos totales (incluidos blancos, art. 163.1.a LOREG)
 * @param {string[]} [opts.excludeParties] - Partidos excluidos (p. ej. ['OTROS'])
 * @returns {Record<string, number>} Mapa partido -> escaños
 */
export function allocateDistrict(votes, seats, opts = {}) {
  const {
    method = 'dhondt',
    threshold = 3.0,
    validTotal = null,
    excludeParties = ['OTROS']
  } = opts;

  const excl = new Set(excludeParties);
  const sumCand = Object.values(votes).reduce((a, b) => a + (b > 0 ? b : 0), 0);
  const denom = validTotal && validTotal > 0 ? validTotal : sumCand;
  if (seats <= 0 || denom <= 0) return {};

  const minVotes = (threshold / 100) * denom;
  const eligible = [];
  for (const [party, v] of Object.entries(votes)) {
    if (excl.has(party)) continue;
    if (v > 0 && v >= minVotes) eligible.push([party, v]);
  }
  if (eligible.length === 0) {
    // Si nadie supera la barrera, asignar a las candidaturas con votos (evita 0 escaños)
    for (const [party, v] of Object.entries(votes)) {
      if (!excl.has(party) && v > 0) eligible.push([party, v]);
    }
    if (eligible.length === 0) return {};
  }

  const out = {};
  for (const [p] of eligible) out[p] = 0;

  if (method === 'fptp') {
    // Mayoritario simple: todos los escaños de la circunscripción a la lista más votada
    eligible.sort((a, b) => b[1] - a[1]);
    out[eligible[0][0]] = seats;
    return pruneZeros(out);
  }

  if (method === 'hare' || method === 'droop') {
    const eligTotal = eligible.reduce((s, [, v]) => s + v, 0);
    const quota = method === 'hare'
      ? eligTotal / seats
      : Math.floor(eligTotal / (seats + 1)) + 1;

    let assigned = 0;
    const remainders = [];
    for (const [p, v] of eligible) {
      const q = Math.floor(v / quota);
      out[p] = q;
      assigned += q;
      remainders.push([p, v - q * quota, v]);
    }
    remainders.sort((a, b) => (b[1] - a[1]) || (b[2] - a[2]));
    let idx = 0;
    while (assigned < seats && idx < remainders.length) {
      out[remainders[idx][0]] += 1;
      assigned += 1;
      idx += 1;
    }
    return pruneZeros(out);
  }

  // Métodos de divisores: D'Hondt, Sainte-Laguë puro, Sainte-Laguë modificado (1.4)
  const divisorFn = method === 'sainte-lague'
    ? (s) => 2 * s + 1
    : method === 'sainte-lague-mod'
      ? (s) => (s === 0 ? 1.4 : 2 * s + 1)
      : (s) => s + 1;

  for (let k = 0; k < seats; k++) {
    let bestP = null;
    let bestQ = -1;
    let bestVotes = -1;
    for (const [p, v] of eligible) {
      const q = v / divisorFn(out[p]);
      if (q > bestQ + 1e-12 || (Math.abs(q - bestQ) <= 1e-12 && v > bestVotes)) {
        bestQ = q;
        bestP = p;
        bestVotes = v;
      }
    }
    if (bestP) out[bestP] += 1;
  }

  return pruneZeros(out);
}

function pruneZeros(obj) {
  const res = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v > 0) res[k] = v;
  }
  return res;
}

/**
 * Reasigna escaños totales entre circunscripciones (modelo LOREG: mínimo por provincia + resto Hare por población).
 */
export function apportionDistrictSeats(districts, totalSeats, minPerDistrict = 2) {
  const smallOnes = new Set(['51', '52']); // Ceuta y Melilla: 1 escaño fijo constitucional
  const seats = {};
  let fixed = 0;

  for (const d of districts) {
    if (smallOnes.has(d.code)) {
      seats[d.code] = 1;
      fixed += 1;
    } else {
      const base = Math.min(minPerDistrict, Math.max(1, Math.floor(totalSeats / districts.length)));
      seats[d.code] = base;
      fixed += base;
    }
  }

  const remaining = Math.max(0, totalSeats - fixed);
  const eligible = districts.filter(d => !smallOnes.has(d.code));
  const totalPop = eligible.reduce((s, d) => s + (d.pop || 1), 0);

  if (remaining > 0 && totalPop > 0) {
    const quota = totalPop / remaining;
    let assigned = 0;
    const rem = [];
    for (const d of eligible) {
      const exact = (d.pop || 1) / quota;
      const whole = Math.floor(exact);
      seats[d.code] += whole;
      assigned += whole;
      rem.push([d.code, exact - whole]);
    }
    rem.sort((a, b) => b[1] - a[1]);
    for (let i = 0; i < remaining - assigned && i < rem.length; i++) {
      seats[rem[i][0]] += 1;
    }
  }
  return seats;
}

/**
 * Simula una elección completa en España bajo distintos regímenes electorales.
 * @param {Array} provinces - Lista de 52 provincias con `{ code, name, ccaa, seats, socio: { pop } }`
 * @param {Record<string, { censo, vot, val, bl, nul, v }>} electionData - Datos por código provincia
 * @param {object} config
 * @param {'provinces'|'ccaa'|'national'} config.districtMode
 * @param {'dhondt'|'sainte-lague'|'sainte-lague-mod'|'hare'|'droop'|'fptp'} config.method
 * @param {number} config.threshold - Barrera legal (%)
 * @param {number} config.totalSeats - Escaños totales del Congreso (300–450, por defecto 350)
 * @param {number} [config.minPerProv] - Mínimo por provincia (art. 162 LOREG = 2; 0 o 1 para reforma)
 */
export function simulateSpainElection(provinces, electionData, config = {}) {
  const {
    districtMode = 'provinces',
    method = 'dhondt',
    threshold = 3.0,
    totalSeats = 350,
    minPerProv = 2
  } = config;

  // 1. Determinar escaños por provincia (si 350 y min=2, usar distribución oficial exacta 23-J)
  const useOfficial = (totalSeats === 350 && minPerProv === 2);
  const provSeats = useOfficial
    ? Object.fromEntries(provinces.map(p => [p.code, p.seats]))
    : apportionDistrictSeats(
        provinces.map(p => ({ code: p.code, pop: p.socio?.pop || electionData[p.code]?.censo || 1 })),
        totalSeats,
        minPerProv
      );

  // 2. Agrupar circunscripciones según modo
  let districts = [];
  if (districtMode === 'provinces') {
    districts = provinces.map(p => {
      const e = electionData[p.code] || { censo: 0, vot: 0, val: 0, v: {} };
      return {
        id: p.code,
        name: p.name,
        ccaa: p.ccaa,
        seats: provSeats[p.code] || p.seats,
        censo: e.censo || 0,
        vot: e.vot || 0,
        val: e.val || 0,
        votes: { ...(e.v || {}) }
      };
    });
  } else if (districtMode === 'ccaa') {
    const map = new Map();
    for (const p of provinces) {
      const e = electionData[p.code] || { censo: 0, vot: 0, val: 0, v: {} };
      if (!map.has(p.ccaa)) {
        map.set(p.ccaa, { id: p.ccaa, name: p.ccaa, ccaa: p.ccaa, seats: 0, censo: 0, vot: 0, val: 0, votes: {} });
      }
      const g = map.get(p.ccaa);
      g.seats += provSeats[p.code] || p.seats;
      g.censo += e.censo || 0;
      g.vot += e.vot || 0;
      g.val += e.val || 0;
      for (const [party, v] of Object.entries(e.v || {})) {
        g.votes[party] = (g.votes[party] || 0) + v;
      }
    }
    districts = [...map.values()];
  } else {
    // Circunscripción única nacional
    const nat = { id: 'ES', name: 'España (Circunscripción única)', ccaa: 'España', seats: totalSeats, censo: 0, vot: 0, val: 0, votes: {} };
    for (const p of provinces) {
      const e = electionData[p.code] || { censo: 0, vot: 0, val: 0, v: {} };
      nat.censo += e.censo || 0;
      nat.vot += e.vot || 0;
      nat.val += e.val || 0;
      for (const [party, v] of Object.entries(e.v || {})) {
        nat.votes[party] = (nat.votes[party] || 0) + v;
      }
    }
    districts = [nat];
  }

  // 3. Repartir en cada circunscripción y agregar
  const totalVotes = {};
  const totalSeatMap = {};
  let sumVal = 0;
  let sumCenso = 0;
  let sumVot = 0;

  const districtResults = districts.map(d => {
    const alloc = allocateDistrict(d.votes, d.seats, { method, threshold, validTotal: d.val });
    sumVal += d.val;
    sumCenso += d.censo;
    sumVot += d.vot;
    for (const [party, v] of Object.entries(d.votes)) {
      totalVotes[party] = (totalVotes[party] || 0) + v;
    }
    for (const [party, s] of Object.entries(alloc)) {
      totalSeatMap[party] = (totalSeatMap[party] || 0) + s;
    }
    return { ...d, allocated: alloc };
  });

  // 4. Métricas de proporcionalidad, fragmentación y sesgo territorial
  const indices = computeElectoralIndices(totalVotes, totalSeatMap, sumVal, districts);

  return {
    config: { districtMode, method, threshold, totalSeats, minPerProv },
    seats: totalSeatMap,
    votes: totalVotes,
    totalValid: sumVal,
    totalVoters: sumVot,
    totalCenso: sumCenso,
    turnout: sumCenso > 0 ? (sumVot / sumCenso) * 100 : 0,
    districts: districtResults,
    indices
  };
}

/**
 * Calcula Gallagher (LSq), Loosemore-Hanby (LH), Rae, Laakso-Taagepera (NEPv, NEPe),
 * Índice de Malapportionment (Samuels & Snyder) y votos perdidos (% sin representación).
 */
export function computeElectoralIndices(votesMap, seatsMap, totalValid, districts = []) {
  const totalSeats = Object.values(seatsMap).reduce((a, b) => a + b, 0);
  const candVotes = Object.values(votesMap).reduce((a, b) => a + b, 0);
  const denom = totalValid > 0 ? totalValid : candVotes;

  const allParties = new Set([...Object.keys(votesMap), ...Object.keys(seatsMap)]);
  let sumSqDiff = 0;
  let sumAbsDiff = 0;
  let sumV2 = 0;
  let sumS2 = 0;
  let wastedVotes = 0;
  let nActive = 0;

  for (const p of allParties) {
    const v = votesMap[p] || 0;
    const s = seatsMap[p] || 0;
    const vp = denom > 0 ? (v / denom) * 100 : 0;
    const sp = totalSeats > 0 ? (s / totalSeats) * 100 : 0;
    const diff = vp - sp;
    sumSqDiff += diff * diff;
    sumAbsDiff += Math.abs(diff);

    const vf = candVotes > 0 ? v / candVotes : 0;
    const sf = totalSeats > 0 ? s / totalSeats : 0;
    sumV2 += vf * vf;
    sumS2 += sf * sf;

    if (s === 0 && v > 0) wastedVotes += v;
    if (vp >= 0.5 || s > 0) nActive++;
  }

  const gallagher = Math.sqrt(0.5 * sumSqDiff);
  const loosemoreHanby = 0.5 * sumAbsDiff;
  const rae = nActive > 0 ? sumAbsDiff / nActive : 0;
  const enpVotes = sumV2 > 0 ? 1 / sumV2 : 0;
  const enpSeats = sumS2 > 0 ? 1 / sumS2 : 0;
  const wastedPct = denom > 0 ? (wastedVotes / denom) * 100 : 0;

  // Malapportionment (Samuels & Snyder, 2001): 0.5 * sum |s_i - p_i| across districts
  let malapportionment = 0;
  if (districts.length > 1 && totalSeats > 0) {
    const totC = districts.reduce((a, d) => a + (d.censo || 0), 0);
    if (totC > 0) {
      let acc = 0;
      for (const d of districts) {
        acc += Math.abs((d.seats / totalSeats) - ((d.censo || 0) / totC));
      }
      malapportionment = 0.5 * acc * 100;
    }
  }

  return {
    gallagher,
    loosemoreHanby,
    rae,
    enpVotes,
    enpSeats,
    wastedPct,
    malapportionment,
    totalSeats,
    majority: Math.floor(totalSeats / 2) + 1
  };
}

/* ============================================================================
 * 2. TEORÍA DE JUEGOS PARLAMENTARIA (BANZHAF, SHAPLEY-SHUBIK, MWC)
 * ========================================================================== */

/**
 * Calcula índices exactos de poder de Banzhaf y Shapley-Shubik, además de todas
 * las Coaliciones Mínimas Ganadoras (MWC) y su cohesión ideológica 2D (LR × Territorial).
 * Exacto para n <= 16 partidos parlamentarios (España tiene 9–13 habitualmente).
 * @param {Record<string, number>} seatsMap
 * @param {number} [quota] - Mayoría absoluta (por defecto floor(total/2) + 1)
 */
export function computeCoalitionPower(seatsMap, quota = null) {
  const entries = Object.entries(seatsMap)
    .filter(([, s]) => s > 0)
    .sort((a, b) => b[1] - a[1]);

  const total = entries.reduce((acc, [, s]) => acc + s, 0);
  const q = quota ?? (Math.floor(total / 2) + 1);
  const n = entries.length;

  if (n === 0 || total === 0) {
    return { quota: q, total, parties: [], mwcs: [] };
  }

  // Si excede 16 partidos (p. ej. CSV exótico), quedarnos con los 16 mayores para cálculo exacto
  const list = entries.slice(0, 16);
  const m = list.length;
  const w = list.map(([, s]) => s);

  // Precomputar factoriales para Shapley-Shubik
  const fact = new Float64Array(m + 1);
  fact[0] = 1;
  for (let i = 1; i <= m; i++) fact[i] = fact[i - 1] * i;
  const totalPerms = fact[m];

  const swings = new Float64Array(m);
  const shapley = new Float64Array(m);
  const mwcs = [];

  const totalMasks = 1 << m;
  const maskSums = new Int32Array(totalMasks);
  const popCount = new Uint8Array(totalMasks);

  for (let mask = 1; mask < totalMasks; mask++) {
    const lsb = mask & -mask;
    const bit = Math.clz32(lsb) ^ 31;
    maskSums[mask] = maskSums[mask ^ lsb] + w[bit];
    popCount[mask] = popCount[mask ^ lsb] + 1;
  }

  for (let mask = 1; mask < totalMasks; mask++) {
    const sum = maskSums[mask];
    if (sum < q) continue;

    const k = popCount[mask];
    let isMWC = true;

    for (let i = 0; i < m; i++) {
      if ((mask & (1 << i)) === 0) continue;
      if (sum - w[i] < q) {
        // Partido i es crítico (swing) en esta coalición ganadora
        swings[i] += 1;
        // Contribución a Shapley-Shubik: (k - 1)! * (m - k)! / m!
        shapley[i] += (fact[k - 1] * fact[m - k]) / totalPerms;
      } else {
        // Existe un miembro redundante -> no es mínima ganadora
        isMWC = false;
      }
    }

    if (isMWC) {
      const members = [];
      for (let i = 0; i < m; i++) {
        if (mask & (1 << i)) members.push(list[i][0]);
      }
      const cohesion = coalitionIdeologyMetrics(members, seatsMap);
      mwcs.push({
        members,
        seats: sum,
        surplus: sum - q,
        size: members.length,
        ...cohesion
      });
    }
  }

  let totalSwings = 0;
  for (let i = 0; i < m; i++) totalSwings += swings[i];

  const parties = list.map(([code, seats], i) => ({
    code,
    seats,
    seatShare: (seats / total) * 100,
    banzhaf: totalSwings > 0 ? (swings[i] / totalSwings) * 100 : 0,
    shapley: shapley[i] * 100,
    swings: swings[i]
  }));

  // Ordenar MWC por viabilidad ideológica 2D (menor dispersión ponderada y menos partidos)
  mwcs.sort((a, b) => (a.spread2d - b.spread2d) || (a.size - b.size));

  return {
    quota: q,
    total,
    parties,
    mwcs
  };
}

/**
 * Métricas espaciales 2D (Eje Izquierda-Derecha [1..10] × Eje Territorial [1..10]).
 */
export function coalitionIdeologyMetrics(members, seatsMap) {
  let sumW = 0;
  let wLR = 0;
  let wTerr = 0;
  let minLR = 10, maxLR = 0, minT = 10, maxT = 0;

  for (const code of members) {
    const meta = partyMeta(code);
    const s = seatsMap[code] || 1;
    sumW += s;
    wLR += meta.lr * s;
    wTerr += meta.terr * s;
    if (meta.lr < minLR) minLR = meta.lr;
    if (meta.lr > maxLR) maxLR = meta.lr;
    if (meta.terr < minT) minT = meta.terr;
    if (meta.terr > maxT) maxT = meta.terr;
  }

  const centerLR = sumW > 0 ? wLR / sumW : 5;
  const centerTerr = sumW > 0 ? wTerr / sumW : 5;

  // Distancia euclídea máxima entre dos socios (diámetro ideológico)
  let maxDist = 0;
  for (let i = 0; i < members.length; i++) {
    const a = partyMeta(members[i]);
    for (let j = i + 1; j < members.length; j++) {
      const b = partyMeta(members[j]);
      const d = Math.hypot(a.lr - b.lr, (a.terr - b.terr) * 0.75);
      if (d > maxDist) maxDist = d;
    }
  }

  return {
    centerLR,
    centerTerr,
    rangeLR: maxLR - minLR,
    rangeTerr: maxT - minT,
    spread2d: maxDist
  };
}

/* ============================================================================
 * 3. ESTADÍSTICA, REGRESIÓN LINEAL OLS, VOLATILIDAD Y NACIONALIZACIÓN
 * ========================================================================== */

/**
 * Regresión lineal OLS (opcionalmente ponderada por w_i).
 * Devuelve pendiente, intercepto, Pearson r, R², p-valor aproximado (t-student).
 */
export function olsRegression(xs, ys, weights = null) {
  const n = Math.min(xs.length, ys.length);
  const pts = [];
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i];
    const w = weights ? weights[i] : 1;
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && w > 0) {
      pts.push([x, y, w]);
    }
  }
  const m = pts.length;
  if (m < 3) {
    return { n: m, slope: 0, intercept: 0, r: 0, r2: 0, pValue: 1, meanX: 0, meanY: 0 };
  }

  let sumW = 0, sumWX = 0, sumWY = 0;
  for (const [x, y, w] of pts) {
    sumW += w;
    sumWX += w * x;
    sumWY += w * y;
  }
  const meanX = sumWX / sumW;
  const meanY = sumWY / sumW;

  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y, w] of pts) {
    const dx = x - meanX;
    const dy = y - meanY;
    sxx += w * dx * dx;
    syy += w * dy * dy;
    sxy += w * dx * dy;
  }

  if (sxx <= 1e-12 || syy <= 1e-12) {
    return { n: m, slope: 0, intercept: meanY, r: 0, r2: 0, pValue: 1, meanX, meanY };
  }

  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  const r = Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
  const r2 = r * r;

  // Test t bilateral para r (df = m - 2)
  const df = m - 2;
  const tStat = Math.abs(r) >= 0.999999 ? 100 : Math.abs(r) * Math.sqrt(df / Math.max(1e-12, 1 - r2));
  const pValue = twoTailedTPValue(tStat, df);

  return { n: m, slope, intercept, r, r2, pValue, meanX, meanY };
}

/**
 * Aproximación precisa de p-valor bilateral para distribución t de Student (suficiente para df >= 2).
 */
export function twoTailedTPValue(t, df) {
  const x = df / (df + t * t);
  return regularizedIncompleteBeta(x, df / 2, 0.5);
}

/**
 * Índice de Volatilidad Electoral de Pedersen (1979): 0.5 * sum |p_{i,t} - p_{i,t-1}| (en puntos porcentuales).
 */
export function pedersenVolatility(sharesA, sharesB) {
  const keys = new Set([...Object.keys(sharesA), ...Object.keys(sharesB)]);
  let acc = 0;
  for (const k of keys) {
    acc += Math.abs((sharesB[k] || 0) - (sharesA[k] || 0));
  }
  return 0.5 * acc;
}

/**
 * Índice de Nacionalización de Partidos de Jones & Mainwaring (2003):
 * PNS = 1 - Gini(cuotas provinciales del partido).
 * PNS = 1 significa presencia perfectamente uniforme en las 52 provincias; cercano a 0 = partido regional.
 */
export function jonesMainwaringPNS(provShares) {
  const vals = provShares.map(v => Math.max(0, v || 0)).sort((a, b) => a - b);
  const n = vals.length;
  if (n === 0) return 0;
  const sum = vals.reduce((a, b) => a + b, 0);
  if (sum <= 1e-12) return 0;

  let weighted = 0;
  for (let i = 0; i < n; i++) {
    weighted += (i + 1) * vals[i];
  }
  const gini = (2 * weighted) / (n * sum) - (n + 1) / n;
  return Math.max(0, Math.min(1, 1 - gini));
}

/**
 * Índice de Nacionalización del Sistema de Partidos (PSNS):
 * media ponderada por cuota nacional de voto de los PNS individuales.
 */
export function systemNationalizationPSNS(electionByProv, parties) {
  const provCodes = Object.keys(electionByProv);
  const natVotes = {};
  let totalValid = 0;

  for (const code of provCodes) {
    const e = electionByProv[code];
    totalValid += e.val || 0;
    for (const [p, v] of Object.entries(e.v || {})) {
      natVotes[p] = (natVotes[p] || 0) + v;
    }
  }

  const byParty = [];
  let psns = 0;
  let shareCovered = 0;

  for (const p of parties) {
    const natShare = totalValid > 0 ? (natVotes[p] || 0) / totalValid : 0;
    if (natShare <= 0.0005) continue;
    const provShares = provCodes.map(code => {
      const e = electionByProv[code];
      return e.val > 0 ? ((e.v?.[p] || 0) / e.val) * 100 : 0;
    });
    const pns = jonesMainwaringPNS(provShares);
    byParty.push({ party: p, share: natShare * 100, pns });
    psns += natShare * pns;
    shareCovered += natShare;
  }

  byParty.sort((a, b) => b.share - a.share);
  return {
    psns: shareCovered > 0 ? psns / shareCovered : 0,
    byParty
  };
}

/* ============================================================================
 * 4. INFERENCIA ECOLÓGICA (GOODMAN PONDERADO + IPF RESTRINGIDO)
 * ========================================================================== */

/**
 * Estima una matriz de transferencias de voto entre la elección origen (T0) y destino (T1)
 * combinando:
 *   (1) Prior informado por regresión ecológica ponderada de Goodman (mínimos cuadrados
 *       sobre diferencias territoriales en los n municipios/provincias, acotado en [0, 1]),
 *       con anclaje de retención orgánica entre marcas homólogas (PP->PP, PSOE->PSOE, etc.).
 *   (2) Iterative Proportional Fitting (IPF / raking de Deming-Stephan) que garantiza
 *       consistencia exacta con los totales marginales reales de T0 y T1 (conservación exacta
 *       de votos: filas suman votos reales T0 y columnas suman votos reales T1).
 *
 * @param {Array<{ w: number, from: number[], to: number[] }>} units - Unidades territoriales (proporciones 0..1 que suman 1)
 * @param {string[]} fromLabels - Categorías origen (incluye 'ABST')
 * @param {string[]} toLabels - Categorías destino (incluye 'ABST')
 * @param {number[]} totalFrom - Totales absolutos reales en T0 (suman censo total)
 * @param {number[]} totalTo - Totales absolutos reales en T1 (escalados a igual base de censo)
 * @param {Record<string, string[]>} [continuityMap] - Mapeo de afinidad natural origen -> destinos principales
 */
export function estimateEcologicalTransfers(units, fromLabels, toLabels, totalFrom, totalTo, continuityMap = {}) {
  const R = fromLabels.length;
  const C = toLabels.length;

  // Normalizar totalTo a la misma suma exacta que totalFrom (censo medio) para conservación perfecta
  const sumF = totalFrom.reduce((a, b) => a + b, 0);
  const sumT = totalTo.reduce((a, b) => a + b, 0);
  const targetFrom = totalFrom.map(v => Math.max(1, v));
  const targetTo = totalTo.map(v => Math.max(1, sumT > 0 ? (v * sumF) / sumT : 1));

  // Paso 1: Regresión ecológica ponderada (X^T W X) B = X^T W Y con regularización Ridge suave
  const XtWX = Array.from({ length: R }, () => new Float64Array(R));
  const XtWY = Array.from({ length: R }, () => new Float64Array(C));

  let totalW = 0;
  for (const u of units) {
    const w = u.w || 1;
    totalW += w;
    for (let i = 0; i < R; i++) {
      const xi = u.from[i] || 0;
      for (let j = i; j < R; j++) {
        XtWX[i][j] += w * xi * (u.from[j] || 0);
      }
      for (let k = 0; k < C; k++) {
        XtWY[i][k] += w * xi * (u.to[k] || 0);
      }
    }
  }
  for (let i = 0; i < R; i++) {
    for (let j = 0; j < i; j++) XtWX[i][j] = XtWX[j][i];
  }

  // Regularización Ridge proporcional a totalW para estabilizar colinealidad de partidos pequeños
  const lambda = totalW * 0.0025;
  for (let i = 0; i < R; i++) XtWX[i][i] += lambda;

  // Resolver sistema lineal para cada columna destino k mediante eliminación gaussiana con pivoteo parcial
  const rawB = Array.from({ length: R }, () => new Float64Array(C));
  for (let k = 0; k < C; k++) {
    const rhs = new Float64Array(R);
    for (let i = 0; i < R; i++) rhs[i] = XtWY[i][k];
    const sol = solveLinearSystem(XtWX, rhs);
    for (let i = 0; i < R; i++) rawB[i][k] = sol[i];
  }

  // Paso 2: Construir matriz semilla no-negativa combinando Goodman acotado + continuidad estructural
  const M = Array.from({ length: R }, () => new Float64Array(C));
  for (let i = 0; i < R; i++) {
    const fName = fromLabels[i];
    const affinity = new Set(continuityMap[fName] || [fName]);
    let rowSum = 0;
    for (let j = 0; j < C; j++) {
      const tName = toLabels[j];
      const goodmanClamped = Math.max(0.004, Math.min(0.95, rawB[i][j]));
      const prior = affinity.has(tName) ? 0.55 : 0.03;
      // Mezcla 65% señal empírica Goodman + 35% prior estructural suave
      const p = 0.65 * goodmanClamped + 0.35 * prior;
      M[i][j] = p * targetFrom[i];
      rowSum += M[i][j];
    }
    if (rowSum > 0) {
      for (let j = 0; j < C; j++) M[i][j] = (M[i][j] / rowSum) * targetFrom[i];
    }
  }

  // Paso 3: Iterative Proportional Fitting (raking) hasta convergencia (< 1e-4 relativo)
  for (let iter = 0; iter < 120; iter++) {
    let maxErr = 0;
    // Escalar filas
    for (let i = 0; i < R; i++) {
      let s = 0;
      for (let j = 0; j < C; j++) s += M[i][j];
      if (s > 0) {
        const f = targetFrom[i] / s;
        maxErr = Math.max(maxErr, Math.abs(f - 1));
        for (let j = 0; j < C; j++) M[i][j] *= f;
      }
    }
    // Escalar columnas
    for (let j = 0; j < C; j++) {
      let s = 0;
      for (let i = 0; i < R; i++) s += M[i][j];
      if (s > 0) {
        const f = targetTo[j] / s;
        maxErr = Math.max(maxErr, Math.abs(f - 1));
        for (let i = 0; i < R; i++) M[i][j] *= f;
      }
    }
    if (maxErr < 1e-5) break;
  }

  // Calcular matriz de porcentajes por fila (retención / fuga) y matriz de votos absolutos
  const votesMatrix = M.map(row => Array.from(row));
  const rowPctMatrix = votesMatrix.map((row, i) => {
    const s = row.reduce((a, b) => a + b, 0) || 1;
    return row.map(v => (v / s) * 100);
  });

  return {
    fromLabels,
    toLabels,
    votesMatrix,
    rowPctMatrix,
    totalFrom: targetFrom,
    totalTo: targetTo
  };
}

function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => {
    const r = new Float64Array(n + 1);
    for (let j = 0; j < n; j++) r[j] = row[j];
    r[n] = b[i];
    return r;
  });

  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivot = r;
      }
    }
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-12) continue;
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / diag;
      for (let j = col; j <= n; j++) {
        M[r][j] -= factor * M[col][j];
      }
    }
  }

  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
    x[i] = Math.abs(M[i][i]) > 1e-12 ? s / M[i][i] : 0;
  }
  return x;
}

/* ============================================================================
 * 5. AUDITORÍA FORENSE ELECTORAL (BENFORD 2BL, KLIMEK, Z-SCORE)
 * ========================================================================== */

/**
 * Distribución teórica exacta de la Ley de Benford para el segundo dígito (2BL, Mebane 2006).
 * P(d2 = k) = sum_{d1=1}^{9} log10(1 + 1 / (10*d1 + k)) para k = 0..9.
 */
export const BENFORD_2BL_EXPECTED = Array.from({ length: 10 }, (_, d2) => {
  let p = 0;
  for (let d1 = 1; d1 <= 9; d1++) {
    p += Math.log10(1 + 1 / (10 * d1 + d2));
  }
  return p;
});

/**
 * Ejecuta el test de Benford del segundo dígito (2BL) sobre recuentos de votos (>= 10).
 * Devuelve frecuencias observadas, esperadas, estadístico χ² (df = 9), p-valor y media del 2.º dígito
 * (teórica = 4.1874, usada por Mebane para detectar anomalías sutiles).
 */
export function benfordSecondDigitTest(counts) {
  const observed = new Array(10).fill(0);
  let n = 0;
  let digitSum = 0;
  let minVal = Infinity;
  let maxVal = 0;

  for (const val of counts) {
    const num = Math.floor(Math.abs(val || 0));
    if (num < 10) continue; // Benford 2BL requiere al menos 2 dígitos
    if (num < minVal) minVal = num;
    if (num > maxVal) maxVal = num;
    const str = String(num);
    const d2 = str.charCodeAt(1) - 48;
    if (d2 >= 0 && d2 <= 9) {
      observed[d2] += 1;
      digitSum += d2;
      n += 1;
    }
  }

  if (n === 0) {
    return {
      n: 0, chi2: 0, pValue: 1, meanDigit: 0, expectedMean: 4.1874, logSpan: 0, scaleWarning: false,
      observedPct: new Array(10).fill(0),
      expectedPct: BENFORD_2BL_EXPECTED.map(p => p * 100),
      observed, expected: new Array(10).fill(0),
      status: 'sin_datos'
    };
  }

  let chi2 = 0;
  const expected = BENFORD_2BL_EXPECTED.map(p => p * n);
  for (let d = 0; d < 10; d++) {
    const diff = observed[d] - expected[d];
    chi2 += (diff * diff) / expected[d];
  }

  const pValue = chiSquarePValue(chi2, 9);
  const meanDigit = digitSum / n;
  const expectedMean = BENFORD_2BL_EXPECTED.reduce((s, p, d) => s + p * d, 0);
  const logSpan = maxVal > minVal ? Math.log10(maxVal / Math.max(1, minVal)) : 0;
  const scaleWarning = logSpan < 1.8;

  let status = 'conforme';
  if (pValue < 0.01) status = scaleWarning ? 'rango_acotado' : 'alerta';
  else if (pValue < 0.05) status = scaleWarning ? 'rango_acotado' : 'revision';

  return {
    n,
    chi2,
    pValue,
    meanDigit,
    expectedMean,
    logSpan,
    scaleWarning,
    observed,
    expected,
    observedPct: observed.map(c => (c / n) * 100),
    expectedPct: BENFORD_2BL_EXPECTED.map(p => p * 100),
    status
  };
}

/**
 * Análisis forense Klimek et al. (PNAS 2012) + Z-scores territoriales de participación,
 * voto nulo/blanco y concentración del ganador en mesas/municipios.
 * @param {Array<{ id, name, group, censo, vot, val, bl, nul, winnerVotes, winnerParty, partyVotes }>} units
 */
export function forensicKlimekAndOutliers(units) {
  const validUnits = units.filter(u => u.censo >= 20 && u.vot > 0 && u.val > 0);
  if (validUnits.length === 0) {
    return { n: 0, points: [], outliers: [], corrTurnoutWinner: 0, stats: {} };
  }

  // Agrupar por distrito/provincia para z-scores contextuales (evita confundir renta/territorio con fraude)
  const byGroup = new Map();
  const points = validUnits.map(u => {
    const turnout = Math.min(100, (u.vot / u.censo) * 100);
    const winnerShare = Math.min(100, (u.winnerVotes / u.val) * 100);
    const nullPct = (u.nul / Math.max(1, u.vot)) * 100;
    const pt = { ...u, turnout, winnerShare, nullPct };
    const gKey = u.group || 'ALL';
    if (!byGroup.has(gKey)) byGroup.set(gKey, []);
    byGroup.get(gKey).push(pt);
    return pt;
  });

  // Calcular medias y desviaciones típicas por grupo y globales
  const groupStats = new Map();
  for (const [gKey, arr] of byGroup.entries()) {
    const mT = mean(arr.map(x => x.turnout));
    const sT = std(arr.map(x => x.turnout), mT) || 1;
    const mW = mean(arr.map(x => x.winnerShare));
    const sW = std(arr.map(x => x.winnerShare), mW) || 1;
    const mN = mean(arr.map(x => x.nullPct));
    const sN = std(arr.map(x => x.nullPct), mN) || 0.5;
    groupStats.set(gKey, { mT, sT, mW, sW, mN, sN, count: arr.length });
  }

  const gAllT = mean(points.map(x => x.turnout));
  const gAllST = std(points.map(x => x.turnout), gAllT) || 1;
  const gAllW = mean(points.map(x => x.winnerShare));
  const gAllSW = std(points.map(x => x.winnerShare), gAllW) || 1;

  for (const pt of points) {
    const gs = groupStats.get(pt.group || 'ALL');
    const useGroup = gs && gs.count >= 8;
    const mT = useGroup ? gs.mT : gAllT;
    const sT = useGroup ? gs.sT : gAllST;
    const mW = useGroup ? gs.mW : gAllW;
    const sW = useGroup ? gs.sW : gAllSW;

    pt.zTurnout = (pt.turnout - mT) / sT;
    pt.zWinner = (pt.winnerShare - mW) / sW;
    pt.zNull = gs ? (pt.nullPct - gs.mN) / gs.sN : 0;
    // Índice compuesto de atipicidad estadística (distancia euclídea de z-scores)
    pt.anomalyScore = Math.hypot(pt.zTurnout, pt.zWinner, Math.max(0, pt.zNull) * 0.6);
    // Zona de esquina superior derecha de Klimek (participación > 90% y ganador > 75%)
    pt.klimekCorner = pt.turnout > 90 && pt.winnerShare > 75;
  }

  const reg = olsRegression(
    points.map(p => p.turnout),
    points.map(p => p.winnerShare)
  );

  const outliers = [...points]
    .sort((a, b) => b.anomalyScore - a.anomalyScore)
    .slice(0, 60);

  const klimekFlagged = points.filter(p => p.klimekCorner).length;
  const highZCount = points.filter(p => p.anomalyScore >= 3.0).length;

  return {
    n: points.length,
    points,
    outliers,
    corrTurnoutWinner: reg.r,
    regKlimek: reg,
    stats: {
      meanTurnout: gAllT,
      stdTurnout: gAllST,
      meanWinner: gAllW,
      stdWinner: gAllSW,
      klimekFlagged,
      klimekPct: (klimekFlagged / points.length) * 100,
      highZCount
    }
  };
}

/* ============================================================================
 * 6. TARGETING TERRITORIAL (SCORE COMPUESTO)
 * ========================================================================== */

/**
 * Calcula un Targeting Score [0..100] para priorización de campaña en una unidad territorial
 * (provincia, municipio o sección censal) para un partido objetivo.
 * Combina 3 dimensiones normalizadas:
 *   - Competitividad / Margen bisagra (peso 0.45): máxima cerca de 0 pp entre 1.º y 2.º o respecto al partido objetivo.
 *   - Movilización potencial / Abstención (peso 0.30): mayor abstención relativa respecto a la media.
 *   - Peso demográfico logarítmico (peso 0.25): tamaño del censo para priorizar impacto electoral real.
 */
export function computeTargetingScores(units, focusParty = 'PP') {
  if (!units.length) return [];

  const censos = units.map(u => Math.max(1, u.censo || 1));
  const maxLogC = Math.max(...censos.map(c => Math.log10(c + 10)));
  const minLogC = Math.min(...censos.map(c => Math.log10(c + 10)));
  const spanLogC = Math.max(0.1, maxLogC - minLogC);

  const absts = units.map(u => 100 - (u.turnout || 0));
  const minAbst = Math.min(...absts);
  const spanAbst = Math.max(1, Math.max(...absts) - minAbst);

  return units.map((u, idx) => {
    const shares = Object.entries(u.shares || {}).sort((a, b) => b[1] - a[1]);
    const top1 = shares[0] || ['—', 0];
    const top2 = shares[1] || ['—', 0];
    const focusShare = u.shares?.[focusParty] || 0;

    // Margen relevante: si el partido objetivo es 1.º, distancia al 2.º; si no, distancia al 1.º
    const marginToLead = top1[0] === focusParty
      ? (top1[1] - top2[1])
      : (top1[1] - focusShare);

    // Competitividad máxima en margen 0 pp, decae suavemente con exp(-margin/12)
    const compScore = Math.exp(-Math.abs(marginToLead) / 14) * 100;
    const mobScore = ((absts[idx] - minAbst) / spanAbst) * 100;
    const sizeScore = ((Math.log10(censos[idx] + 10) - minLogC) / spanLogC) * 100;

    const score = 0.45 * compScore + 0.30 * mobScore + 0.25 * sizeScore;

    let profile = 'Consolidado';
    if (Math.abs(marginToLead) <= 5.5) profile = 'Bisagra prioritaria';
    else if (top1[0] === focusParty && marginToLead <= 10) profile = 'Voto en riesgo';
    else if (absts[idx] >= 33 && focusShare >= 18) profile = 'Abstención movilizable';
    else if (top1[0] !== focusParty && marginToLead <= 12) profile = 'Objetivo de conquista';

    return {
      ...u,
      marginToLead,
      compScore,
      mobScore,
      sizeScore,
      targetScore: score,
      profile
    };
  });
}

/* ============================================================================
 * 7. FUNCIONES ESPECIALES ESTADÍSTICAS (GAMMA, BETA INCOMPLETA, CHI²)
 * ========================================================================== */

function mean(arr) {
  if (!arr.length) return 0;
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}

function std(arr, m) {
  if (arr.length < 2) return 0;
  let s = 0;
  for (let i = 0; i < arr.length; i++) {
    const d = arr[i] - m;
    s += d * d;
  }
  return Math.sqrt(s / (arr.length - 1));
}

function logGamma(z) {
  // Aproximación de Lanczos (precisión ~1e-12)
  const p = [
    676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012,
    9.9843695780195716e-6, 1.5056327351493116e-7
  ];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  z -= 1;
  let x = 0.99999999999980993;
  for (let i = 0; i < p.length; i++) x += p[i] / (z + i + 1);
  const t = z + p.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

/**
 * p-valor de la cola superior de la distribución chi-cuadrado: Q(df/2, x/2).
 */
export function chiSquarePValue(x, df) {
  if (x <= 0) return 1;
  const a = df / 2;
  const xx = x / 2;
  if (xx < a + 1) {
    // Serie para P(a, xx) -> Q = 1 - P
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let n = 1; n <= 120; n++) {
      ap += 1;
      del *= xx / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-10) break;
    }
    const P = sum * Math.exp(-xx + a * Math.log(xx) - logGamma(a));
    return Math.max(0, Math.min(1, 1 - P));
  } else {
    // Fracción continua de Lentz para Q(a, xx)
    let b = xx + 1 - a;
    let c = 1 / 1e-30;
    let d = 1 / b;
    let h = d;
    for (let i = 1; i <= 120; i++) {
      const an = -i * (i - a);
      b += 2;
      d = an * d + b;
      if (Math.abs(d) < 1e-30) d = 1e-30;
      c = b + an / c;
      if (Math.abs(c) < 1e-30) c = 1e-30;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 1e-10) break;
    }
    const Q = Math.exp(-xx + a * Math.log(xx) - logGamma(a)) * h;
    return Math.max(0, Math.min(1, Q));
  }
}

function regularizedIncompleteBeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

function betacf(a, b, x) {
  const MAXIT = 120;
  const EPS = 3e-10;
  const FPMIN = 1e-30;
  let qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/* ============================================================================
 * 8. AGREGADOR DE ENCUESTAS CON DECAIMIENTO EXPONENCIAL Y HOUSE EFFECTS
 * ========================================================================== */

/**
 * Agrega encuestas reales ponderando por tamaño muestral sqrt(n), decaimiento exponencial
 * (semivida `halfLifeDays`) y corrección opcional de sesgo empírico por encuestadora
 * calibrado contra los resultados reales del 23-J 2023.
 */
export function aggregatePolls(polls, houseEffects, opts = {}) {
  const {
    halfLifeDays = 45,
    applyHouseEffects = true,
    excludeCIS = false,
    windowDays = 180,
    customAdjust = {}
  } = opts;

  if (!polls || !polls.length) return { means: {}, stds: {}, usedPolls: 0, latestDate: null, series: [] };

  const latestDateStr = polls[0].date;
  const latestMs = Date.parse(latestDateStr);
  const dayMs = 86400000;
  const lambda = Math.LN2 / Math.max(5, halfLifeDays);

  const filtered = polls.filter(p => {
    const age = (latestMs - Date.parse(p.date)) / dayMs;
    if (age < 0 || age > windowDays) return false;
    if (excludeCIS && p.firm.startsWith('CIS')) return false;
    return true;
  });

  const parties = ['PP', 'PSOE', 'VOX', 'FA', 'COMPROMIS', 'ADELANTE', 'SUMAR', 'PODEMOS', 'SALF', 'ERC', 'JUNTS', 'BILDU', 'PNV', 'BNG', 'CC', 'UPN'];
  const means = {};
  const stds = {};
  const sampleCounts = {};

  for (const party of parties) {
    let sumW = 0;
    let sumWV = 0;
    const vals = [];
    const ws = [];

    for (const p of filtered) {
      let raw = p.v?.[party];
      if (raw == null || raw <= 0) continue; // Ignora 0.0 cuando la encuestadora no desglosa partidos autonómicos

      // Corrección empírica de sesgo por casa (calibración pre-23J)
      // Nota: houseEffects[firm][party] = media(encuesta - resultado_23J), así que restamos el sesgo (atenuado al 65% por shrinkage bayesiano)
      if (applyHouseEffects && houseEffects?.[p.firm]?.[party] != null) {
        const he = houseEffects[p.firm];
        const shrinkage = Math.min(0.75, (he.n || 1) / ((he.n || 1) + 5));
        raw = Math.max(0.1, raw - he[party] * shrinkage);
      }

      const age = Math.max(0, (latestMs - Date.parse(p.date)) / dayMs);
      const wTime = Math.exp(-lambda * age);
      const wSample = Math.sqrt(Math.max(400, Math.min(6000, p.n || 1000)) / 1000);
      const w = wTime * wSample;

      sumW += w;
      sumWV += w * raw;
      vals.push(raw);
      ws.push(w);
    }

    const adj = customAdjust[party] || 0;
    const m = sumW > 0 ? Math.max(0, sumWV / sumW + adj) : 0;
    means[party] = m;
    sampleCounts[party] = vals.length;

    // Desviación típica ponderada entre encuestas + incertidumbre histórica de error de encuesta
    if (vals.length >= 2 && sumW > 0) {
      let varAcc = 0;
      for (let i = 0; i < vals.length; i++) {
        const d = vals[i] - (sumWV / sumW);
        varAcc += ws[i] * d * d;
      }
      stds[party] = Math.sqrt(varAcc / sumW);
    } else {
      stds[party] = m * 0.08;
    }
  }

  return {
    means,
    stds,
    sampleCounts,
    usedPolls: filtered.length,
    latestDate: latestDateStr,
    filtered
  };
}

/* ============================================================================
 * 10. LES CORTS VALENCIANES (99 ESC., BARRERA 5 % AUTONÓMICA) Y ÚLTIMO ESCAÑO
 * ========================================================================== */

export const CV_CORTS_SEATS = { '03': 35, '12': 24, '46': 40 };

/**
 * Reparte los 99 escaños de Les Corts aplicando la barrera del 5 % sobre los votos válidos
 * del conjunto de la Comunitat Valenciana antes del D'Hondt provincial (35 / 24 / 40).
 */
export function allocateLesCorts(provVotes, provValid, opts = {}) {
  const {
    seatsByProv = CV_CORTS_SEATS,
    thresholdPct = 5.0,
    method = 'dhondt'
  } = opts;

  const totalValid = Object.keys(seatsByProv).reduce((acc, c) => acc + (provValid?.[c] || 0), 0);
  if (totalValid <= 0) return { totals: {}, byProv: {}, eligible: [], regionalShares: {} };

  const regVotes = {};
  for (const c of Object.keys(seatsByProv)) {
    for (const [p, v] of Object.entries(provVotes?.[c] || {})) {
      if (p === 'OTROS' || v <= 0) continue;
      regVotes[p] = (regVotes[p] || 0) + v;
    }
  }

  const regionalShares = {};
  const eligible = new Set();
  for (const [p, v] of Object.entries(regVotes)) {
    const sh = (v / totalValid) * 100;
    regionalShares[p] = sh;
    if (sh >= thresholdPct) eligible.add(p);
  }

  const byProv = {};
  const totals = {};
  for (const [c, mSeats] of Object.entries(seatsByProv)) {
    const filtered = {};
    for (const [p, v] of Object.entries(provVotes?.[c] || {})) {
      if (eligible.has(p) && v > 0) filtered[p] = v;
    }
    const dist = allocateDistrict(filtered, mSeats, { method, threshold: 0, validTotal: provValid?.[c] });
    byProv[c] = dist;
    for (const [p, s] of Object.entries(dist)) {
      totals[p] = (totals[p] || 0) + s;
    }
  }

  return { totals, byProv, eligible: [...eligible].sort(), regionalShares };
}

/**
 * Calcula los votos y puntos porcentuales exactos necesarios para voltear el último escaño D'Hondt
 * de una circunscripción (cociente #M ganador vs cociente #(M+1) primer perdedor).
 */
export function computeDistrictLastSeatMargin(votesObj, seats, opts = {}) {
  const { thresholdPct = 3.0, validTotal = null, exclude = ['OTROS'] } = opts;
  const excl = new Set(exclude);
  const sumV = Object.values(votesObj || {}).reduce((a, b) => a + (b > 0 ? b : 0), 0);
  const denom = (validTotal != null && validTotal > 0) ? validTotal : sumV;
  if (seats <= 0 || denom <= 0) return null;

  const minVotes = (thresholdPct / 100) * denom;
  const elig = Object.entries(votesObj || {})
    .filter(([p, v]) => !excl.has(p) && v >= minVotes && v > 0);
  if (!elig.length) return null;

  const quots = [];
  for (const [p, v] of elig) {
    for (let d = 1; d <= seats + 1; d++) {
      quots.push({ party: p, q: v / d, v, div: d });
    }
  }
  quots.sort((a, b) => b.q - a.q || b.v - a.v);
  if (quots.length <= seats) return null;

  const lastWon = quots[seats - 1];
  const firstLost = quots[seats];
  const votesNeeded = Math.max(0, lastWon.q * firstLost.div - firstLost.v);
  return {
    winner: lastWon.party,
    winnerSeatNum: lastWon.div,
    challenger: firstLost.party,
    challengerNextSeat: firstLost.div,
    votesNeeded,
    ppNeeded: (votesNeeded / denom) * 100
  };
}
