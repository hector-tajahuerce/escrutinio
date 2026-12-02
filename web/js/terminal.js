/**
 * ESCRUTINIO // TTY v3.0 · Terminal Electoral Interactiva (Congreso 350 + Les Corts CV 99)
 * 100 % ASCII / Unicode / Braille por defecto · simulación viva por provincia · último escaño · umbral 5 %.
 */

import {
  PARTIES, partyColor, partyLabel, partyMeta, CCAA_SHORT,
  formatInt, formatDec, formatPct, formatSigned
} from './constants.js?v=5';
import {
  allocateDistrict, allocateLesCorts, computeDistrictLastSeatMargin,
  computeElectoralIndices, computeCoalitionPower,
  coalitionIdeologyMetrics, pedersenVolatility, aggregatePolls, CV_CORTS_SEATS
} from './math.js?v=5';
import {
  renderHemicycle, renderForecastSeriesChart, renderMCHistogram, renderShapChart
} from './charts.js?v=5';
import { renderSpainMap, renderValenciaMap } from './maps.js?v=5';
import {
  renderAsciiHemicycle, renderAsciiSpainMap, renderAsciiValenciaMap,
  renderAsciiBrailleSeries, renderAsciiHistogram, renderAsciiShap,
  renderAsciiBarMeter, renderAsciiThresholdCurve
} from './ascii-charts.js?v=6';

/* ============================================================================
 * ESTADO GLOBAL
 * ========================================================================== */

const state = {
  scope: 'congreso',      // 'congreso' | 'cv'
  bundle: null,
  elections: null,
  polls: null,
  topo: null,
  valencia: null,
  cv: null,

  // Escenario activo (Congreso)
  simSwings: {},
  simMob: {},
  simMethod: 'dhondt',
  simThreshold: 3.0,
  simExcludeCIS: false,
  simHouseEffects: true,
  simResult: null,
  simWorker: null,
  simRunId: 0,

  // Escenario activo (Les Corts CV)
  cvSwings: {},
  cvThreshold: 5.0,
  cvMcResult: null,

  // Terminal UX
  history: [],
  histCursor: -1,
  draftInput: '',
  layout: 'split',
  renderMode: 'ascii',
  ctrlBPrefix: false
};

const COMMAND_LIST = [
  'forecast', 'scope', 'map', 'prov', 'provs', 'marginal',
  'mun', 'umbral5', 'swing', 'mob', 'mc', 'pact',
  'series', 'polls', 'shap', 'backtest', 'diff', 'dhondt',
  'share', 'render', 'layout', 'export', 'reset',
  'clear', 'history', 'help', 'ls', 'cat', 'legacy'
];

const PARTY_CODES = [
  'PP', 'PSOE', 'VOX', 'FA', 'COMPROMIS', 'ERC', 'BILDU', 'JUNTS',
  'ADELANTE', 'BNG', 'PNV', 'CC', 'UPN', 'SALF', 'PODEMOS', 'SUMAR'
];

const STRATA_IDS = ['jovenes', 'mayores_65', 'renta_baja', 'renta_alta', 'rural', 'urbano'];

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/* ============================================================================
 * UTILIDADES
 * ========================================================================== */

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normStr(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function partyBadge(code) {
  return `<span class="party-tag"><i class="party-swatch" style="background:${partyColor(code)}"></i>${esc(partyLabel(code))}</span>`;
}

function cmdButton(cmd, label = null) {
  return `<button type="button" class="cmd-link" data-run="${esc(cmd)}">${esc(label || cmd)}</button>`;
}

function sparkline(values) {
  const chars = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
  const nums = values.filter(v => typeof v === 'number' && !Number.isNaN(v));
  if (!nums.length) return '—';
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  return nums.map(v => chars[Math.min(7, Math.max(0, Math.round(((v - min) / span) * 7)))]).join('');
}

function hasActiveScenario() {
  if (state.scope === 'cv') {
    return Object.values(state.cvSwings).some(v => Math.abs(v) > 1e-6) || Math.abs(state.cvThreshold - 5.0) > 1e-6;
  }
  const hasSwing = Object.values(state.simSwings).some(v => Math.abs(v) > 1e-6);
  const hasMob = Object.values(state.simMob).some(v => Math.abs(v) > 1e-6);
  return hasSwing || hasMob || state.simMethod !== 'dhondt' || Math.abs(state.simThreshold - 3.0) > 1e-6 || state.simExcludeCIS || !state.simHouseEffects;
}

function updateChromeState() {
  const isCv = state.scope === 'cv';
  const active = hasActiveScenario();

  $('#pr-scope').textContent = isCv ? '[cv]' : '';
  $('#pr-branch').textContent = active ? '(sim*)' : '';
  $('#sim-badge').hidden = !active;
  $('#tty-pane-name').textContent = isCv ? 'tty · les-corts-cv' : 'tty · congreso';

  $('#btn-scope-congreso').classList.toggle('is-active', !isCv);
  $('#btn-scope-congreso').setAttribute('aria-pressed', String(!isCv));
  $('#btn-scope-cv').classList.toggle('is-active', isCv);
  $('#btn-scope-cv').setAttribute('aria-pressed', String(isCv));

  if (isCv && state.cv) {
    $('#meta-scope').textContent = `LES CORTS 99 · UMBRAL ${formatDec(state.cvThreshold, 0)}%`;
    $('#meta-polls').textContent = `${state.cv.polls.length} POLLS · ${state.cv.municipalities.length} MUN`;
  } else if (state.polls) {
    $('#meta-scope').textContent = 'CONGRESO 350 · 29-N 2026';
    $('#meta-polls').textContent = `${state.polls.polls.length} POLLS`;
  }

  // Adaptar pestañas del viewport al ámbito activo
  const tabsEl = $('#vis-tabs');
  if (tabsEl) {
    tabsEl.innerHTML = isCv
      ? `
        <button type="button" class="vis-tab" data-run="forecast">hemi</button>
        <button type="button" class="vis-tab" data-run="mc">mc</button>
        <button type="button" class="vis-tab" data-run="umbral5 PODEMOS">umbral5</button>
        <button type="button" class="vis-tab" data-run="marginal">marg</button>
        <button type="button" class="vis-tab" data-run="map valencia">vlc</button>
      `
      : `
        <button type="button" class="vis-tab" data-run="forecast">hemi</button>
        <button type="button" class="vis-tab" data-run="map">map</button>
        <button type="button" class="vis-tab" data-run="marginal">marg</button>
        <button type="button" class="vis-tab" data-run="series">series</button>
        <button type="button" class="vis-tab" data-run="mc">mc</button>
        <button type="button" class="vis-tab" data-run="shap PP">shap</button>
      `;
  }
}

function updateClock() {
  const el = $('#tmux-clock');
  if (!el) return;
  el.textContent = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

function setLayout(mode) {
  if (!['split', 'full', 'visual'].includes(mode)) return;
  state.layout = mode;
  $('#tmux-shell').dataset.layout = mode;
  $$('[data-layout-cmd]').forEach(btn => {
    const isAct = btn.dataset.layoutCmd === mode;
    btn.classList.toggle('is-active', isAct);
    btn.setAttribute('aria-pressed', String(isAct));
  });
}

function setVisHeader(title, tabKey = null) {
  $('#vis-title').textContent = title;
  $$('.vis-tab').forEach(btn => {
    btn.classList.toggle('is-active', tabKey && btn.textContent.trim() === tabKey);
  });
}

function scrollTtyBottom() {
  const sc = $('#tty-scroll');
  if (sc) sc.scrollTop = sc.scrollHeight;
}

function focusInput() {
  const inp = $('#tty-input');
  if (inp && state.layout !== 'visual') inp.focus();
}

function appendEntry(rawCmd, htmlBody) {
  const out = $('#tty-output');
  const entry = document.createElement('div');
  entry.className = 'tty-entry';

  if (rawCmd !== null) {
    const scopeTag = state.scope === 'cv' ? '[cv]' : '';
    const branch = hasActiveScenario() ? '(sim*)' : '';
    const echo = document.createElement('div');
    echo.className = 'tty-cmd-echo';
    echo.innerHTML = `
      <span class="prompt-prefix" aria-hidden="true">
        <span class="pr-user">escrutinio</span><span class="pr-scope">${scopeTag}</span><span class="pr-branch">${branch}</span><span class="pr-sig">&gt;</span>
      </span>
      <span class="tty-cmd-text">${esc(rawCmd)}</span>
    `;
    entry.appendChild(echo);
  }

  if (htmlBody) {
    const body = document.createElement('div');
    body.className = 'tty-block';
    body.innerHTML = htmlBody;
    entry.appendChild(body);
  }

  out.appendChild(entry);
  scrollTtyBottom();
  return entry;
}

/* ============================================================================
 * MOTOR DE ESCENARIOS VIVOS (CONGRESO 52 PROV. + LES CORTS CV)
 * ========================================================================== */

function computeMobilizationAdjustedMeans(baseMeans) {
  const strata = state.bundle?.mobilization_simulator?.strata || [];
  const baseT = state.bundle?.national?.turnout_mean || 79.5;
  let extraV = 0;
  const added = {};

  for (const s of strata) {
    const d = state.simMob[s.id] || 0;
    if (d === 0) continue;
    const dv = (s.censo_share_pct / 100) * d;
    extraV += dv;
    for (const [p, sh] of Object.entries(s.party_shares || {})) {
      added[p] = (added[p] || 0) + dv * (sh / 100);
    }
  }
  if (Math.abs(extraV) < 1e-6) return { means: { ...baseMeans }, turnoutDelta: 0 };

  const newT = Math.max(40, Math.min(88, baseT + extraV));
  const out = {};
  for (const [p, sh] of Object.entries(baseMeans)) {
    const nextV = Math.max(0.02, baseT * (sh / 100) + (added[p] || 0));
    out[p] = (nextV / newT) * 100;
  }
  return { means: out, turnoutDelta: newT - baseT };
}

function computeScenarioMeans() {
  const baseMeans = Object.fromEntries(state.bundle.national.parties.map(p => [p.party, p.vote_mean]));
  let filterDiffs = {};
  if (state.simExcludeCIS || !state.simHouseEffects) {
    const curAgg = aggregatePolls(state.polls.polls, state.polls.house_effects, {
      halfLifeDays: 30, applyHouseEffects: state.simHouseEffects, excludeCIS: state.simExcludeCIS, windowDays: 90
    });
    const refAgg = aggregatePolls(state.polls.polls, state.polls.house_effects, {
      halfLifeDays: 30, applyHouseEffects: true, excludeCIS: false, windowDays: 90
    });
    for (const p of Object.keys(baseMeans)) {
      if (curAgg.means[p] != null && refAgg.means[p] != null) {
        filterDiffs[p] = curAgg.means[p] - refAgg.means[p];
      }
    }
  }

  const shifted = {};
  for (const [p, v] of Object.entries(baseMeans)) {
    shifted[p] = Math.max(0.03, v + (filterDiffs[p] || 0) + (state.simSwings[p] || 0));
  }
  return computeMobilizationAdjustedMeans(shifted);
}

/**
 * Recalcula dinámicamente las 52 provincias del Congreso cuando hay swing/mob/reglas activas,
 * para que `map`, `map diff`, `prov`, `provs` y `marginal` reflejen siempre el escenario vivo.
 */
function getLiveCongresoProvinces() {
  const baseProvs = state.bundle.provinces;
  const active = state.scope === 'congreso' && hasActiveScenario();
  const baseMeans = Object.fromEntries(state.bundle.national.parties.map(p => [p.party, p.vote_mean]));
  const { means: simMeans } = active ? computeScenarioMeans() : { means: baseMeans };
  const e26 = state.elections.elections['2026N'] || state.elections.elections['2023J'];

  const out = {};
  for (const prov of state.elections.provinces) {
    const bp = baseProvs[prov.code];
    const baseShares = bp?.shares || {};
    const validBase = e26?.[prov.code]?.val || 100000;

    if (!active) {
      const votesEst = {};
      for (const [p, sh] of Object.entries(baseShares)) votesEst[p] = (sh / 100) * validBase;
      const alloc = allocateDistrict(votesEst, prov.seats, { method: 'dhondt', threshold: 3.0, validTotal: validBase });
      const ranked = Object.entries(baseShares).sort((a, b) => b[1] - a[1]);
      out[prov.code] = {
        shares: baseShares,
        votesEst,
        validTotal: validBase,
        seats: alloc,
        baseSeats: bp?.seats || {},
        winner: bp?.winner || ranked[0]?.[0] || 'PP',
        baseWinner: bp?.winner || ranked[0]?.[0] || 'PP',
        flipped: false,
        margin: ranked.length >= 2 ? ranked[0][1] - ranked[1][1] : 0,
        turnout: bp?.turnout ?? 79.5,
        uncertainty: bp?.uncertainty ?? 0
      };
      continue;
    }

    // Proyección proporcional de los choques nacionales sobre los shares provinciales
    const nextShares = {};
    let sumS = 0;
    for (const [p, sh] of Object.entries(baseShares)) {
      const bm = baseMeans[p] || 0;
      const sm = simMeans[p] ?? bm;
      const factor = bm > 0.1 ? sm / bm : 1.0;
      const v = Math.max(0.02, sh * factor);
      nextShares[p] = v;
      sumS += v;
    }
    if (sumS > 98.0) {
      const k = 98.0 / sumS;
      for (const p of Object.keys(nextShares)) nextShares[p] *= k;
    }

    const votesEst = {};
    for (const [p, sh] of Object.entries(nextShares)) votesEst[p] = (sh / 100) * validBase;
    const alloc = allocateDistrict(votesEst, prov.seats, {
      method: state.simMethod,
      threshold: state.simThreshold,
      validTotal: validBase
    });
    const ranked = Object.entries(nextShares).sort((a, b) => b[1] - a[1]);
    const winner = ranked[0]?.[0] || 'PP';
    const baseWinner = bp?.winner || winner;

    out[prov.code] = {
      shares: nextShares,
      votesEst,
      validTotal: validBase,
      seats: alloc,
      baseSeats: bp?.seats || {},
      winner,
      baseWinner,
      flipped: winner !== baseWinner,
      margin: ranked.length >= 2 ? ranked[0][1] - ranked[1][1] : 0,
      turnout: bp?.turnout ?? 79.5,
      uncertainty: bp?.uncertainty ?? 0
    };
  }
  return out;
}

/**
 * Calcula estado vivo de Les Corts Valencianes (99 escaños, umbral 5 % autonómico).
 */
function getLiveCvState(customOverride = null) {
  const cv = state.cv;
  if (!cv) return null;
  const baseMeans = cv.forecast.means;
  const e23Provs = cv.elections['2023'].provinces;
  const totalValid23 = Object.keys(CV_CORTS_SEATS).reduce((a, c) => a + e23Provs[c].val, 0);

  const means = {};
  for (const [p, v] of Object.entries(baseMeans)) {
    const shock = customOverride ? (customOverride[p] ?? 0) : (state.cvSwings[p] || 0);
    means[p] = Math.max(0.1, customOverride && customOverride.__abs?.[p] != null ? customOverride.__abs[p] : v + shock);
  }
  // Normalizar suavemente si pasa de 97%
  const sumM = Object.values(means).reduce((a, b) => a + b, 0);
  if (sumM > 97.5) {
    const locked = customOverride?.__locked;
    if (locked && means[locked] != null) {
      const rest = sumM - means[locked];
      const scale = (97.5 - means[locked]) / Math.max(1, rest);
      for (const p of Object.keys(means)) if (p !== locked) means[p] *= scale;
    } else {
      const scale = 97.5 / sumM;
      for (const p of Object.keys(means)) means[p] *= scale;
    }
  }

  const natBaseV = {};
  for (const p of Object.keys(means)) {
    let s = 0;
    for (const c of Object.keys(CV_CORTS_SEATS)) {
      let v23 = e23Provs[c].v[p] || 0;
      if (p === 'SALF' && v23 === 0) v23 = e23Provs[c].v.VOX || 0;
      s += v23;
    }
    natBaseV[p] = s;
  }

  const provVotes = {};
  const provValid = {};
  for (const c of Object.keys(CV_CORTS_SEATS)) {
    provValid[c] = e23Provs[c].val;
    provVotes[c] = {};
    for (const [p, sh] of Object.entries(means)) {
      if (natBaseV[p] <= 0) continue;
      let v23 = e23Provs[c].v[p] || 0;
      if (p === 'SALF' && v23 === 0) v23 = e23Provs[c].v.VOX || 0;
      provVotes[c][p] = (sh / 100) * totalValid23 * (v23 / natBaseV[p]);
    }
  }

  const alloc = allocateLesCorts(provVotes, provValid, { thresholdPct: state.cvThreshold });
  return {
    means,
    provVotes,
    provValid,
    seats: alloc.totals,
    byProv: alloc.byProv,
    eligible: alloc.eligible,
    regionalShares: alloc.regionalShares
  };
}

/**
 * Motor Monte Carlo probabilístico específico para Les Corts Valencianes (99 esc., umbral 5 % autonómico).
 * Ejecuta N simulaciones correlacionadas sobre Alacant (35), Castelló (24) y València (40) en ~30 ms.
 */
function runCvMonteCarlo(iterations = 3000) {
  const t0 = performance.now();
  const base = getLiveCvState();
  if (!base) return null;

  const parties = ['PP', 'PSOE', 'VOX', 'COMPROMIS', 'PODEMOS', 'SALF'];
  const provCodes = ['03', '12', '46'];
  const e23Provs = state.cv.elections['2023'].provinces;
  const totalValid23 = provCodes.reduce((a, c) => a + e23Provs[c].val, 0);

  const natBaseV = {};
  for (const p of parties) {
    natBaseV[p] = provCodes.reduce((a, c) => {
      let v23 = e23Provs[c].v[p] || 0;
      if (p === 'SALF' && v23 === 0) v23 = e23Provs[c].v.VOX || 0;
      return a + v23;
    }, 0);
  }

  // Incertidumbre empírica por partido (encuestas autonómicas + distancia electoral)
  const sdMap = { PP: 2.6, PSOE: 2.5, VOX: 2.1, COMPROMIS: 1.9, PODEMOS: 1.3, SALF: 0.9 };

  let spare = null;
  const randn = () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let u = 0; while (u <= 1e-12) u = Math.random();
    const mag = Math.sqrt(-2 * Math.log(u));
    const v = Math.random();
    spare = mag * Math.sin(2 * Math.PI * v);
    return mag * Math.cos(2 * Math.PI * v);
  };

  const samples = Object.fromEntries(parties.map(p => [p, new Int16Array(iterations)]));
  const enterCounts = Object.fromEntries(parties.map(p => [p, 0]));
  const ppVoxArr = new Int16Array(iterations);
  const izqArr = new Int16Array(iterations);
  let cPPAlone = 0, cPPVOX = 0, cIzq = 0, cPsoeComp = 0, cPPFirst = 0;

  for (let it = 0; it < iterations; it++) {
    const blockSw = randn() * 1.45;
    const rightTr = randn() * 1.1;
    const leftTr = randn() * 1.0;

    const sh = {};
    let sumS = 0;
    for (const p of parties) {
      const mu = base.means[p] || 0;
      if (mu <= 0.05) { sh[p] = 0; continue; }
      let d = randn() * (sdMap[p] || 1.2) * 0.72;
      if (p === 'PP') d += blockSw * 0.6 + rightTr * 0.6;
      else if (p === 'VOX') d += blockSw * 0.4 - rightTr * 0.6;
      else if (p === 'PSOE') d -= blockSw * 0.55 - leftTr * 0.45;
      else if (p === 'COMPROMIS') d -= blockSw * 0.35 + leftTr * 0.35;
      else if (p === 'PODEMOS') d -= blockSw * 0.15 + leftTr * 0.25;
      const val = Math.max(0.1, mu + d);
      sh[p] = val;
      sumS += val;
    }
    if (sumS > 97.5) {
      const k = 97.5 / sumS;
      for (const p of parties) sh[p] *= k;
    }

    const pVotes = {};
    const pValid = {};
    for (const c of provCodes) {
      pValid[c] = e23Provs[c].val;
      pVotes[c] = {};
      for (const p of parties) {
        if (sh[p] <= 0 || natBaseV[p] <= 0) continue;
        let v23 = e23Provs[c].v[p] || 0;
        if (p === 'SALF' && v23 === 0) v23 = e23Provs[c].v.VOX || 0;
        const pNoise = Math.max(0.82, 1 + randn() * 0.035);
        pVotes[c][p] = (sh[p] / 100) * totalValid23 * (v23 / natBaseV[p]) * pNoise;
      }
    }

    const alloc = allocateLesCorts(pVotes, pValid, { thresholdPct: state.cvThreshold });
    for (const p of parties) {
      const s = alloc.totals[p] || 0;
      samples[p][it] = s;
      if (s > 0) enterCounts[p]++;
    }

    const sPP = alloc.totals.PP || 0;
    const sPSOE = alloc.totals.PSOE || 0;
    const sVOX = alloc.totals.VOX || 0;
    const sCOMP = alloc.totals.COMPROMIS || 0;
    const sPOD = alloc.totals.PODEMOS || 0;
    const ppVox = sPP + sVOX;
    const izq = sPSOE + sCOMP + sPOD;
    ppVoxArr[it] = ppVox;
    izqArr[it] = izq;

    if (sPP >= 50) cPPAlone++;
    if (ppVox >= 50) cPPVOX++;
    if (izq >= 50) cIzq++;
    if (sPSOE + sCOMP >= 50) cPsoeComp++;
    if (sPP > sPSOE) cPPFirst++;
  }

  const buildHist = (typed) => {
    const arr = Array.from(typed).sort((a, b) => a - b);
    const bins = {};
    for (const v of arr) bins[v] = (bins[v] || 0) + 1;
    return {
      mean: arr.reduce((a, b) => a + b, 0) / iterations,
      p5: arr[Math.floor(0.05 * iterations)],
      p50: arr[Math.floor(0.50 * iterations)],
      p95: arr[Math.floor(0.95 * iterations)],
      bins
    };
  };

  const partySummaries = parties
    .filter(p => (base.means[p] || 0) > 0.05)
    .map(p => {
      const arr = Array.from(samples[p]).sort((a, b) => a - b);
      const q = (f) => arr[Math.min(iterations - 1, Math.floor(f * iterations))];
      return {
        party: p,
        voteMean: base.means[p] || 0,
        pointSeats: base.seats[p] || 0,
        byProv: { '03': base.byProv['03']?.[p] || 0, '12': base.byProv['12']?.[p] || 0, '46': base.byProv['46']?.[p] || 0 },
        mean: arr.reduce((a, b) => a + b, 0) / iterations,
        p5: q(0.05), p50: q(0.50), p95: q(0.95),
        probEnter: (enterCounts[p] / iterations) * 100
      };
    })
    .sort((a, b) => b.pointSeats - a.pointSeats || b.voteMean - a.voteMean);

  state.cvMcResult = {
    iterations,
    elapsedMs: Math.round(performance.now() - t0),
    partySummaries,
    blocks: { ppVox: buildHist(ppVoxArr), izq: buildHist(izqArr) },
    probabilities: {
      ppAlone: (cPPAlone / iterations) * 100,
      ppVox: (cPPVOX / iterations) * 100,
      izq: (cIzq / iterations) * 100,
      psoeComp: (cPsoeComp / iterations) * 100,
      ppFirst: (cPPFirst / iterations) * 100,
      podemosEnter: (enterCounts.PODEMOS / iterations) * 100
    }
  };
  return state.cvMcResult;
}

function getActiveNationalData() {
  const b = state.bundle;
  if (state.simResult && hasActiveScenario()) {
    const rows = state.simResult.partySummaries
      .filter(r => r.voteMean > 0.05 || r.p95 > 0)
      .map(r => ({
        party: r.party,
        vote_mean: r.voteMean,
        seats_mean: r.mean,
        seats_p5: r.p5,
        seats_p25: r.p25,
        seats_p50: r.p50,
        seats_p75: r.p75,
        seats_p95: r.p95
      }))
      .sort((a, b2) => b2.seats_p50 - a.seats_p50 || b2.vote_mean - a.vote_mean);

    const p = state.simResult.probabilities;
    return {
      isSim: true,
      parties: rows,
      blocks: { pp_vox: state.simResult.blocks.ppVox, pluri: state.simResult.blocks.pluri },
      probabilities: {
        pp_alone: p.ppAlone, pp_vox: p.ppVox, pp_vox_salf: p.ppVoxSalf,
        left_simple: p.leftSimple, pluri_no_junts: p.pluriNoJunts,
        pluri_with_junts: p.pluriWithJunts, pp_first: p.ppFirst, psoe_first: p.psoeFirst
      },
      iterations: state.simResult.iterations,
      elapsedMs: state.simResult.elapsedMs
    };
  }

  return {
    isSim: false,
    parties: b.national.parties,
    blocks: b.national.blocks,
    probabilities: b.national.probabilities,
    iterations: 5000,
    elapsedMs: null
  };
}

function getActiveSeatsMap() {
  if (state.scope === 'cv') {
    return getLiveCvState()?.seats || {};
  }
  const nat = getActiveNationalData();
  const seats = {};
  const activeRows = nat.parties.filter(r => r.seats_p50 > 0);
  let sum = 0;
  for (const row of activeRows) {
    seats[row.party] = row.seats_p50;
    sum += row.seats_p50;
  }
  while (sum !== 350 && activeRows.length) {
    if (sum > 350) {
      let best = null, bestOver = -Infinity;
      for (const r of activeRows) {
        if ((seats[r.party] || 0) <= 1) continue;
        const over = seats[r.party] - (r.seats_mean ?? seats[r.party]);
        if (over > bestOver) { bestOver = over; best = r.party; }
      }
      if (!best) break;
      seats[best] -= 1; sum -= 1;
    } else {
      let best = null, bestUnder = -Infinity;
      for (const r of activeRows) {
        const under = (r.seats_mean ?? seats[r.party]) - seats[r.party];
        if (under > bestUnder) { bestUnder = under; best = r.party; }
      }
      if (!best) break;
      seats[best] += 1; sum += 1;
    }
  }
  return seats;
}

/* ============================================================================
 * MONTE CARLO BLINDADO (WEB WORKER + TIMEOUT + FALLBACK SÍNCRONO)
 * ========================================================================== */

function runSyncMonteCarloFallback(iterations = 1200) {
  const t0 = performance.now();
  const { means, turnoutDelta } = computeScenarioMeans();
  const baseStds = state.bundle.backtest?.calibrated_party_sd || {};
  const provs = state.elections.provinces;
  const primary = state.elections.elections['2026N'] || state.elections.elections['2023J'];
  const parties = ['PP', 'PSOE', 'VOX', 'FA', 'ERC', 'BILDU', 'JUNTS', 'ADELANTE', 'COMPROMIS', 'BNG', 'PNV', 'CC', 'UPN', 'SALF', 'PODEMOS'];

  const totalValid = provs.reduce((a, p) => a + (primary[p.code]?.val || 1), 0);
  const natBase = {};
  for (const pt of parties) {
    natBase[pt] = provs.reduce((a, p) => a + (primary[p.code]?.v?.[pt] || 0), 0);
  }

  let spare = null;
  const randn = () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let u = 0; while (u <= 1e-12) u = Math.random();
    const mag = Math.sqrt(-2 * Math.log(u));
    const v = Math.random();
    spare = mag * Math.sin(2 * Math.PI * v);
    return mag * Math.cos(2 * Math.PI * v);
  };

  const samples = Object.fromEntries(parties.map(p => [p, new Int16Array(iterations)]));
  const ppVoxArr = new Int16Array(iterations);
  const pluriArr = new Int16Array(iterations);
  let cPPAlone = 0, cPPVOX = 0, cPPVOXSALF = 0, cLeft = 0, cPluri = 0, cPluriJ = 0, cPP1 = 0, cPSOE1 = 0;

  for (let it = 0; it < iterations; it++) {
    const bSw = randn() * 1.1;
    const sh = {};
    for (const p of parties) {
      const mu = means[p] || 0;
      if (mu <= 0.02) { sh[p] = 0; continue; }
      const sd = Math.max(0.3, baseStds[p] || 1.2);
      let d = randn() * sd * 0.78;
      if (p === 'PP') d += bSw * 0.65;
      else if (p === 'VOX') d += bSw * 0.35;
      else if (p === 'PSOE') d -= bSw * 0.65;
      else if (p === 'FA') d -= bSw * 0.22;
      sh[p] = Math.max(0.03, mu + d);
    }

    const tot = {};
    for (const pr of provs) {
      const vObj = {};
      const pv = primary[pr.code]?.v || {};
      for (const p of parties) {
        const bv = pv[p] || 0;
        if (bv <= 0 || sh[p] <= 0 || natBase[p] <= 0) continue;
        vObj[p] = (sh[p] / 100) * totalValid * (bv / natBase[p]);
      }
      const alloc = allocateDistrict(vObj, pr.seats, { method: state.simMethod, threshold: state.simThreshold, validTotal: primary[pr.code]?.val });
      for (const [p, s] of Object.entries(alloc)) tot[p] = (tot[p] || 0) + s;
    }

    for (const p of parties) samples[p][it] = tot[p] || 0;
    const sPP = tot.PP || 0, sPSOE = tot.PSOE || 0, sVOX = tot.VOX || 0;
    const leftAlt = (tot.FA || 0) + (tot.ADELANTE || 0) + (tot.COMPROMIS || 0) + (tot.PODEMOS || 0);
    const ppVox = sPP + sVOX;
    const pluri = sPSOE + leftAlt + (tot.ERC || 0) + (tot.BILDU || 0) + (tot.PNV || 0) + (tot.BNG || 0);
    ppVoxArr[it] = ppVox; pluriArr[it] = pluri;
    if (sPP >= 176) cPPAlone++;
    if (ppVox >= 176) cPPVOX++;
    if (ppVox + (tot.SALF || 0) >= 176) cPPVOXSALF++;
    if (sPSOE + leftAlt >= 176) cLeft++;
    if (pluri >= 176) cPluri++;
    if (pluri + (tot.JUNTS || 0) >= 176) cPluriJ++;
    if (sPP > sPSOE) cPP1++; else if (sPSOE > sPP) cPSOE1++;
  }

  const hist = (typed) => {
    const arr = Array.from(typed).sort((a, b) => a - b);
    const bins = {};
    for (const v of arr) { const b = Math.floor(v / 2) * 2; bins[b] = (bins[b] || 0) + 1; }
    return { mean: arr.reduce((a, b) => a + b, 0) / iterations, p5: arr[Math.floor(0.05 * iterations)], p50: arr[Math.floor(0.5 * iterations)], p95: arr[Math.floor(0.95 * iterations)], bins };
  };

  return {
    iterations,
    elapsedMs: Math.round(performance.now() - t0),
    turnoutDelta,
    partySummaries: parties.map(p => {
      const arr = Array.from(samples[p]).sort((a, b) => a - b);
      const q = (f) => arr[Math.min(iterations - 1, Math.floor(f * iterations))];
      return { party: p, voteMean: means[p] || 0, mean: arr.reduce((a, b) => a + b, 0) / iterations, p5: q(0.05), p25: q(0.25), p50: q(0.5), p75: q(0.75), p95: q(0.95) };
    }),
    blocks: { ppVox: hist(ppVoxArr), pluri: hist(pluriArr) },
    probabilities: {
      ppAlone: (cPPAlone / iterations) * 100, ppVox: (cPPVOX / iterations) * 100,
      ppVoxSalf: (cPPVOXSALF / iterations) * 100, leftSimple: (cLeft / iterations) * 100,
      pluriNoJunts: (cPluri / iterations) * 100, pluriWithJunts: (cPluriJ / iterations) * 100,
      ppFirst: (cPP1 / iterations) * 100, psoeFirst: (cPSOE1 / iterations) * 100
    }
  };
}

function initWorker() {
  try {
    state.simWorker = new Worker(new URL('./worker-mc.js?v=5', import.meta.url), { type: 'module' });
    state.simWorker.onerror = () => { state.simWorker = null; };
  } catch {
    state.simWorker = null;
  }
}

function runMonteCarlo(iterations = 5000) {
  return new Promise((resolve) => {
    const { means, turnoutDelta } = computeScenarioMeans();
    if (!state.simWorker) initWorker();
    if (!state.simWorker) {
      state.simResult = runSyncMonteCarloFallback(Math.min(iterations, 1500));
      resolve(state.simResult);
      return;
    }

    const baseStds = state.bundle.backtest?.calibrated_party_sd || {};
    state.simRunId += 1;
    const targetId = state.simRunId;
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      state.simWorker?.removeEventListener('message', onMsg);
      state.simWorker?.removeEventListener('error', onErr);
    };

    const fallback = () => {
      if (settled) return;
      settled = true;
      cleanup();
      state.simWorker = null;
      state.simResult = runSyncMonteCarloFallback(Math.min(iterations, 1500));
      resolve(state.simResult);
    };

    const onMsg = (e) => {
      if (e.data.runId !== targetId || settled) return;
      settled = true;
      cleanup();
      state.simResult = { ...e.data, turnoutDelta };
      resolve(state.simResult);
    };
    const onErr = () => fallback();
    const timer = setTimeout(fallback, 4500);

    state.simWorker.addEventListener('message', onMsg);
    state.simWorker.addEventListener('error', onErr);

    state.simWorker.postMessage({
      runId: targetId,
      iterations,
      means,
      stds: baseStds,
      provinces: state.elections.provinces,
      base26: state.elections.elections['2026N'],
      base23: state.elections.elections['2023J'],
      base19: state.elections.elections['2019N'],
      pollingErrorScale: 1.0,
      method: state.simMethod,
      threshold: state.simThreshold
    });
  });
}

/* ============================================================================
 * VIEWPORT VISUAL (CONGRESO + LES CORTS CV)
 * ========================================================================== */

function renderViewportHemicycle(opts = {}) {
  if (state.scope === 'cv') {
    renderViewportCvHemicycle(opts);
    return;
  }

  const nat = getActiveNationalData();
  const seats = getActiveSeatsMap();
  const ppVox = nat.blocks.pp_vox;
  const pluri = nat.blocks.pluri;
  const probs = nat.probabilities;
  const isAscii = state.renderMode === 'ascii';

  setVisHeader(opts.title || (nat.isSim ? 'hemicycle · sim*' : 'hemicycle · congreso-350'), opts.tab ?? 'hemi');

  const majBlockHtml = isAscii
    ? renderAsciiBarMeter([
        { label: 'PP + VOX', val: ppVox.p50, max: 350, majorityVal: 176, color: '#3b8eea', bold: true, text: `<strong>${ppVox.p50}</strong> <span class="c-muted">(${formatDec(probs.pp_vox, 0)}%)</span>` },
        { label: 'Plurinacional', val: pluri.p50, max: 350, majorityVal: 176, color: '#e0484d', text: `<strong>${pluri.p50}</strong> <span class="c-muted">(${formatDec(probs.pluri_no_junts, 0)}%)</span>` }
      ])
    : `<div class="block-meter">
         <div class="block-row"><span>PP + VOX</span><div class="block-track"><div class="block-fill" style="width:${(ppVox.p50 / 350 * 100).toFixed(1)}%;background:#3b8eea"></div><div class="block-maj-line"></div></div><span class="num"><strong>${ppVox.p50}</strong></span></div>
         <div class="block-row"><span>Plurinacional</span><div class="block-track"><div class="block-fill" style="width:${(pluri.p50 / 350 * 100).toFixed(1)}%;background:#e0484d"></div><div class="block-maj-line"></div></div><span class="num"><strong>${pluri.p50}</strong></span></div>
       </div>`;

  $('#vis-stage').innerHTML = `
    <div class="vis-kpi-row vis-kpi-row-2">
      <div class="vis-kpi">
        <div class="vis-kpi-label">PP + VOX</div>
        <div class="vis-kpi-val">${ppVox.p50} <span class="c-muted" style="font-size:11px">(${formatDec(probs.pp_vox, 0)}%)</span></div>
      </div>
      <div class="vis-kpi">
        <div class="vis-kpi-label">Plurinacional</div>
        <div class="vis-kpi-val">${pluri.p50} <span class="c-muted" style="font-size:11px">(${formatDec(probs.pluri_no_junts, 0)}%)</span></div>
      </div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">${esc(opts.cardTitle || 'Congreso · 350 escaños')}</span>
        <span class="vis-card-sub">${nat.isSim ? 'SIM*' : '29-N'}</span>
      </div>
      <div id="vis-hemi-mount"></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Mayoría 176</span></div>
      ${majBlockHtml}
    </div>
  `;

  if (isAscii) renderAsciiHemicycle($('#vis-hemi-mount'), seats, { totalSeats: 350, highlightSet: opts.highlightSet || null });
  else renderHemicycle($('#vis-hemi-mount'), seats, 350);
}

function renderViewportCvHemicycle(opts = {}) {
  const cvState = getLiveCvState();
  if (!cvState) return;
  const mc = state.cvMcResult || runCvMonteCarlo(3000);
  const seats = cvState.seats;
  const ppVox = (seats.PP || 0) + (seats.VOX || 0);
  const izq = (seats.PSOE || 0) + (seats.COMPROMIS || 0) + (seats.PODEMOS || 0);
  const isAscii = state.renderMode === 'ascii';

  setVisHeader(opts.title || 'les-corts · 99 esc.', opts.tab ?? 'hemi');

  const majHtml = renderAsciiBarMeter([
    { label: 'PP + VOX', val: ppVox, max: 99, majorityVal: 50, color: '#3b8eea', bold: ppVox >= 50, text: `<strong>${ppVox}</strong> <span class="c-muted">(${formatDec(mc.probabilities.ppVox, 0)}%)</span>` },
    { label: 'Izquierda', val: izq, max: 99, majorityVal: 50, color: '#e0484d', bold: izq >= 50, text: `<strong>${izq}</strong> <span class="c-muted">(${formatDec(mc.probabilities.izq, 0)}%)</span>` }
  ]);

  $('#vis-stage').innerHTML = `
    <div class="vis-kpi-row vis-kpi-row-2">
      <div class="vis-kpi">
        <div class="vis-kpi-label">PP + VOX</div>
        <div class="vis-kpi-val ${ppVox >= 50 ? 'c-green' : ''}">${ppVox} <span class="c-muted" style="font-size:11px">(${formatDec(mc.probabilities.ppVox, 0)}%)</span></div>
      </div>
      <div class="vis-kpi">
        <div class="vis-kpi-label">Izquierda</div>
        <div class="vis-kpi-val ${izq >= 50 ? 'c-green' : ''}">${izq} <span class="c-muted" style="font-size:11px">(${formatDec(mc.probabilities.izq, 0)}%)</span></div>
      </div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">${esc(opts.cardTitle || 'Les Corts 2027 · 99 escaños')}</span>
        <span class="vis-card-sub">umbral ${formatDec(state.cvThreshold, 1)}% · ${formatInt(mc.iterations)} MC</span>
      </div>
      <div id="vis-hemi-mount"></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Mayoría 50 · 35 ALC / 24 CS / 40 VLC</span></div>
      ${majHtml}
    </div>
  `;

  if (isAscii) renderAsciiHemicycle($('#vis-hemi-mount'), seats, { totalSeats: 99, highlightSet: opts.highlightSet || null });
  else renderHemicycle($('#vis-hemi-mount'), seats, 99);
}

function buildSpainMapUnits() {
  const live = getLiveCongresoProvinces();
  return state.elections.provinces.map(p => {
    const pred = live[p.code];
    return {
      id: p.code,
      name: p.name,
      sub: `${CCAA_SHORT[p.ccaa] || p.ccaa} · ${p.seats} esc.`,
      seatsTotal: p.seats,
      turnout: pred.turnout,
      shares: pred.shares,
      winner: pred.winner,
      baseWinner: pred.baseWinner,
      flipped: pred.flipped,
      margin: pred.margin,
      targetScore: pred.uncertainty,
      profile: pred.uncertainty >= 25 ? 'Disputada' : (pred.uncertainty >= 10 ? 'Competida' : 'Consolidada'),
      socio: p.socio || {}
    };
  });
}

function renderViewportSpainMap(opts = {}) {
  const { mode = 'winner', focusParty = 'PP', selectedId = null, provDetailHtml = '' } = opts;
  const isAscii = state.renderMode === 'ascii';
  const simTag = hasActiveScenario() ? ' · SIM*' : '';
  const labelMode = mode === 'party' ? partyLabel(focusParty) : mode;
  setVisHeader(`map · ${labelMode}${simTag}`, 'map');

  $('#vis-stage').innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">España · 52 provincias (${esc(labelMode)}${simTag})</span>
        <span class="vis-card-sub">clic → prov</span>
      </div>
      ${isAscii ? `<div id="vis-map-mount"></div>` : `
        <div class="map-stage"><div id="vis-map-mount"></div><div class="map-tooltip" id="vis-map-tooltip" hidden></div></div>
        <div class="map-legend" id="vis-map-legend"></div>
      `}
    </div>
    ${provDetailHtml ? `<div class="vis-card">${provDetailHtml}</div>` : ''}
  `;

  const units = buildSpainMapUnits();
  const onSelect = (code) => {
    const prov = state.elections.provinces.find(p => p.code === code);
    if (prov) executeCommand(`prov ${prov.name}`);
  };
  if (isAscii) renderAsciiSpainMap($('#vis-map-mount'), state.topo, units, { mode, focusParty, selectedId, onSelect });
  else renderSpainMap($('#vis-map-mount'), $('#vis-map-legend'), state.topo, units, { mode: mode === 'diff' ? 'winner' : mode, focusParty, selectedId, tooltipEl: $('#vis-map-tooltip'), onSelect });
}

function renderViewportValenciaMap(opts = {}) {
  const { mode = 'winner', focusParty = 'PP' } = opts;
  const isAscii = state.renderMode === 'ascii';
  setVisHeader('valencia · 584 secc.', state.scope === 'cv' ? 'vlc' : 'map');

  $('#vis-stage').innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">València · 584 secciones INE</span>
        <span class="vis-card-sub">${mode === 'party' ? partyLabel(focusParty) : 'ganador'}</span>
      </div>
      ${isAscii ? `<div id="vis-val-mount"></div>` : `
        <div class="map-stage"><div id="vis-val-mount"></div><div class="map-tooltip" id="vis-val-tooltip" hidden></div></div>
        <div class="map-legend" id="vis-val-legend"></div>
      `}
    </div>
  `;

  const b = state.bundle;
  const units = state.valencia.sections.map(s => {
    const pred = b.valencia_sections?.[s.t];
    const sh = pred?.shares || {};
    const ranked = Object.entries(sh).sort((a, b2) => b2[1] - a[1]);
    return {
      id: s.t, name: `Sección ${s.d}-${s.s}`, sub: `${s.dn} · ${s.t}`,
      turnout: pred?.turnout ?? 79, shares: sh, winner: pred?.winner || ranked[0]?.[0] || 'PP',
      margin: pred?.margin ?? 0, targetScore: pred?.uncertainty ?? 0, socio: s.socio || {}
    };
  });

  const onSelect = (secId) => {
    const u = units.find(x => x.id === secId);
    if (!u) return;
    const top = Object.entries(u.shares).sort((a, b2) => b2[1] - a[1]).slice(0, 4);
    appendEntry(`# ${u.name} (${u.sub})`, `<p class="tty-line">${top.map(([p, v]) => `${partyBadge(p)} <strong>${formatDec(v, 1)}%</strong>`).join(' · ')}${u.socio?.renta_hh ? ` · renta ${formatInt(u.socio.renta_hh)} €` : ''}</p>`);
  };

  if (isAscii) renderAsciiValenciaMap($('#vis-val-mount'), state.valencia, units, { mode, focusParty, onSelect });
  else renderValenciaMap($('#vis-val-mount'), $('#vis-val-legend'), state.valencia, units, { mode, focusParty, tooltipEl: $('#vis-val-tooltip'), onSelect });
}

function renderViewportSeries(parties = ['PP', 'PSOE', 'VOX', 'FA', 'SUMAR', 'SALF']) {
  const isAscii = state.renderMode === 'ascii';
  setVisHeader('series · 2023–2026', 'series');
  $('#vis-stage').innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Tendencia 2023–2026</span>
        <span class="vis-card-sub">${state.polls.polls.length} encuestas</span>
      </div>
      <div id="vis-series-mount"></div>
    </div>
  `;
  if (isAscii) renderAsciiBrailleSeries($('#vis-series-mount'), state.bundle.forecast_timeseries, parties);
  else renderForecastSeriesChart($('#vis-series-mount'), state.bundle.forecast_timeseries, parties);
}

function renderViewportMC() {
  const nat = getActiveNationalData();
  const isAscii = state.renderMode === 'ascii';
  setVisHeader(`mc · ${formatInt(nat.iterations)}`, 'mc');
  $('#vis-stage').innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Monte Carlo (${formatInt(nat.iterations)} sims)</span>
        <span class="vis-card-sub">${state.simMethod} · ${formatDec(state.simThreshold, 1)}%</span>
      </div>
      <div id="vis-mc-ppvox"></div>
      <div style="height:8px"></div>
      <div id="vis-mc-pluri"></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Hemiciclo p50</span></div>
      <div id="vis-mc-hemi"></div>
    </div>
  `;
  if (isAscii) {
    renderAsciiHistogram($('#vis-mc-ppvox'), nat.blocks.pp_vox, { title: 'PP + VOX', color: '#58a6ff', majorityLine: 176 });
    renderAsciiHistogram($('#vis-mc-pluri'), nat.blocks.pluri, { title: 'Plurinacional', color: '#e0484d', majorityLine: 176 });
    renderAsciiHemicycle($('#vis-mc-hemi'), getActiveSeatsMap(), { totalSeats: 350 });
  } else {
    renderMCHistogram($('#vis-mc-ppvox'), nat.blocks.pp_vox, { title: 'PP + VOX', color: '#3b8eea', majorityLine: 176 });
    renderMCHistogram($('#vis-mc-pluri'), nat.blocks.pluri, { title: 'Plurinacional', color: '#e0484d', majorityLine: 176 });
    renderHemicycle($('#vis-mc-hemi'), getActiveSeatsMap(), 350);
  }
}

function renderViewportShap(partyCode) {
  const items = state.bundle.explainability?.[partyCode] || [];
  const prof = state.bundle.voter_profiles?.[partyCode];
  const isAscii = state.renderMode === 'ascii';
  setVisHeader(`shap · ${partyCode}`, 'shap');

  const pCol = partyColor(partyCode);
  const profBar = (label, val) => {
    const n = Math.round((Math.min(100, val) / 100) * 10);
    return `<div class="profile-ascii-row"><span class="c-soft">${esc(label.padEnd(11, ' '))}</span> <span style="color:${pCol}">${'█'.repeat(n)}</span><span class="c-dim">${'░'.repeat(10 - n)}</span> ${formatDec(val, 1)}%</div>`;
  };

  $('#vis-stage').innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">SHAP · ${esc(partyLabel(partyCode))}</span>
        <span class="vis-card-sub">36.512 secciones INE</span>
      </div>
      <div id="vis-shap-mount"></div>
    </div>
    ${prof ? `
      <div class="vis-card">
        <div class="vis-card-head">
          <span class="vis-card-title">Perfil MRP</span>
          <span class="vis-card-sub">${formatInt(prof.renta_media_hogar)} € · ${formatDec(prof.edad_media, 1)} años</span>
        </div>
        <div class="profile-grid">
          <div class="profile-block"><div class="profile-head">Edad</div>${profBar('18–34', prof.edad.jovenes_18_34)}${profBar('35–64', prof.edad.adultos_35_64)}${profBar('≥ 65', prof.edad.mayores_65)}</div>
          <div class="profile-block"><div class="profile-head">Renta</div>${profBar('Baja', prof.renta.baja)}${profBar('Media', prof.renta.media)}${profBar('Alta', prof.renta.alta)}</div>
          <div class="profile-block"><div class="profile-head">Hábitat</div>${profBar('Rural', prof.habitat.rural)}${profBar('Interm.', prof.habitat.intermedio)}${profBar('Ciudad', prof.habitat.gran_ciudad)}</div>
          <div class="profile-block"><div class="profile-head">Estudios</div>${profBar('Superior', prof.estudios.superiores)}${profBar('Resto', prof.estudios.sin_superiores)}</div>
        </div>
      </div>
    ` : ''}
  `;
  if (isAscii) renderAsciiShap($('#vis-shap-mount'), items, partyCode);
  else renderShapChart($('#vis-shap-mount'), items, partyCode);
}

function renderViewportBacktest() {
  const bt = state.bundle.backtest;
  const v29 = bt.validation_29n;
  setVisHeader('backtest · oos');

  const models = ['baseline', 'structural', 'mrp', 'ml', 'ensemble'];
  const rowsHtml = v29.rows.slice(0, 8).map(r => {
    const err = r.jul25_seats - r.real_seats;
    const cls = Math.abs(err) <= 3 ? 'c-green' : (Math.abs(err) <= 6 ? 'c-amber' : 'c-red');
    return `<tr><td>${partyBadge(r.code)}</td><td class="num c-bold">${r.real_seats}</td><td class="num">${r.jul25_seats}</td><td class="num ${cls}">${err > 0 ? '+' : ''}${err}</td></tr>`;
  }).join('');

  $('#vis-stage').innerHTML = `
    <div class="vis-kpi-row">
      <div class="vis-kpi"><div class="vis-kpi-label">MAE Prov. OOS</div><div class="vis-kpi-val c-green">${formatDec(bt.summary.ensemble.province_mae_pp, 2)} pp</div></div>
      <div class="vis-kpi"><div class="vis-kpi-label">IC 90%</div><div class="vis-kpi-val">${formatDec(bt.summary.ensemble.ci90_coverage_pct, 1)}%</div></div>
      <div class="vis-kpi"><div class="vis-kpi-label">29-N Ciego</div><div class="vis-kpi-val c-blue">${v29.blind_jul25.winner_hits}/52</div></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">MAE Provincial por modelo</span></div>
      ${renderAsciiBarMeter(models.map(k => ({
        label: k.toUpperCase(), val: bt.summary[k].province_mae_pp, max: 2.5,
        color: k === 'ensemble' ? '#3fb950' : '#58a6ff', bold: k === 'ensemble',
        text: `${formatDec(bt.summary[k].province_mae_pp, 2)} pp`
      })))}
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Validación 29-N (Real vs Prev.)</span></div>
      <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">Real</th><th class="num">Prev</th><th class="num">Δ</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>
    </div>
  `;
}

/* ============================================================================
 * COMANDOS PRINCIPALES
 * ========================================================================== */

function cmdScope(raw, args) {
  const target = normStr(args[0] || '');
  if (target === 'cv' || target === 'corts' || target === 'valencia') {
    if (!state.cv) {
      appendEntry(raw, `<p class="tty-err">Dataset Les Corts (cv_corts.json) no cargado.</p>`);
      return;
    }
    state.scope = 'cv';
    updateChromeState();
    cmdForecast(raw);
  } else if (target === 'congreso' || target === 'es' || target === 'espana') {
    state.scope = 'congreso';
    updateChromeState();
    cmdForecast(raw);
  } else {
    appendEntry(raw, `<p class="tty-line">Ámbito actual: <strong>${state.scope}</strong> · usa ${cmdButton('scope congreso')} o ${cmdButton('scope cv')}</p>`);
  }
}

function cmdForecast(raw) {
  if (state.scope === 'cv') {
    cmdForecastCv(raw);
    return;
  }

  const nat = getActiveNationalData();
  const seatsMap = getActiveSeatsMap();
  const votesMap = Object.fromEntries(nat.parties.map(p => [p.party, p.vote_mean]));
  const idx = computeElectoralIndices(votesMap, seatsMap, Object.values(votesMap).reduce((a, b) => a + b, 0) || 100);

  const maxSeats = Math.max(1, ...nat.parties.map(p => p.seats_p50));
  const BAR_W = 14;
  const rows = nat.parties.filter(p => (seatsMap[p.party] || 0) > 0).map(p => {
    const s = seatsMap[p.party] ?? p.seats_p50;
    const filled = Math.round((s / maxSeats) * BAR_W);
    const shock = state.simSwings[p.party];
    const shockTag = shock ? ` <span class="${shock > 0 ? 'c-green' : 'c-red'}">${shock > 0 ? '+' : ''}${formatDec(shock, 1)}</span>` : '';
    return `
      <tr>
        <td><button type="button" class="party-btn" data-run="shap ${esc(p.party)}">${partyBadge(p.party)}</button>${shockTag}</td>
        <td class="num">${formatDec(p.vote_mean, 1)}%</td>
        <td class="num c-bold">${s}</td>
        <td><span style="color:${partyColor(p.party)}">${'█'.repeat(filled)}</span><span class="c-dim">${'░'.repeat(BAR_W - filled)}</span></td>
      </tr>
    `;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head">
      <span>${nat.isSim ? 'SIMULACIÓN · 350 ESC' : 'CONGRESO 350 · BASE 29-N'}</span>
      <span class="tty-sec-meta">ENP ${formatDec(idx.enpSeats, 2)} · LSq ${formatDec(idx.gallagher, 1)}</span>
    </div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Partido</th><th class="num">%</th><th class="num">Esc</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <p class="tty-note">PP+VOX <strong class="${nat.probabilities.pp_vox >= 50 ? 'c-green' : 'c-amber'}">${nat.blocks.pp_vox.p50}</strong> (${formatDec(nat.probabilities.pp_vox, 0)}%) · Pluri <strong>${nat.blocks.pluri.p50}</strong> (${formatDec(nat.probabilities.pluri_no_junts, 0)}%) · May. 176</p>
  `);
  renderViewportHemicycle();
}

function cmdForecastCv(raw) {
  const cv = state.cv;
  const mc = runCvMonteCarlo(3000);
  const e23 = cv.elections['2023'].seats;

  const rows = mc.partySummaries.map(r => {
    const d23 = r.pointSeats - (e23[r.party] || 0);
    const enterNote = r.pointSeats === 0
      ? `<span class="c-amber">P(≥5%) ${formatDec(r.probEnter, 0)}%</span>`
      : `<span class="c-muted">[${r.p5}–${r.p95}]</span>`;
    return `
      <tr>
        <td>${partyBadge(r.party)}</td>
        <td class="num">${formatDec(r.voteMean, 1)}%</td>
        <td class="num c-bold">${r.pointSeats}</td>
        <td class="num ${d23 > 0 ? 'c-green' : (d23 < 0 ? 'c-red' : 'c-muted')}">${d23 > 0 ? '+' : ''}${d23}</td>
        <td class="num">${enterNote}</td>
        <td class="num c-muted">${r.byProv['03']}</td>
        <td class="num c-muted">${r.byProv['12']}</td>
        <td class="num c-muted">${r.byProv['46']}</td>
      </tr>
    `;
  }).join('');

  const p = mc.probabilities;
  appendEntry(raw, `
    <div class="tty-sec-head">
      <span>PREDICCIÓN LES CORTS 2027 · 99 ESC (${formatInt(mc.iterations)} MC)</span>
      <span class="tty-sec-meta">${cv.polls.length} encuestas · umbral ${formatDec(state.cvThreshold, 1)}%</span>
    </div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Partido</th><th class="num">%</th><th class="num">Esc</th><th class="num">vs 23</th><th class="num">IC 90%</th><th class="num">ALC</th><th class="num">CS</th><th class="num">VLC</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <p class="tty-note">P(PP+VOX ≥ 50): <strong class="${p.ppVox >= 50 ? 'c-green' : 'c-amber'}">${formatPct(p.ppVox, 1)}</strong> · P(Izq ≥ 50): <strong>${formatPct(p.izq, 1)}</strong> · P(Podemos ≥ 5%): <strong class="c-amber">${formatPct(p.podemosEnter, 1)}</strong></p>
  `);
  renderViewportCvHemicycle();
}

function cmdMarginal(raw, args) {
  if (state.scope === 'cv') {
    const st = getLiveCvState();
    const list = state.cv.provinces.map(pr => {
      const filtered = {};
      for (const p of st.eligible) if (st.provVotes[pr.code][p] > 0) filtered[p] = st.provVotes[pr.code][p];
      const m = computeDistrictLastSeatMargin(filtered, pr.seats, { thresholdPct: 0, validTotal: st.provValid[pr.code] });
      return { name: pr.name, seats: pr.seats, m };
    }).filter(x => x.m).sort((a, b) => a.m.votesNeeded - b.m.votesNeeded);

    const rows = list.map(x => `
      <tr>
        <td>${esc(x.name)}</td>
        <td class="num">${x.seats}</td>
        <td>${partyBadge(x.m.winner)}</td>
        <td>${partyBadge(x.m.challenger)}</td>
        <td class="num c-amber">${formatInt(x.m.votesNeeded)}</td>
        <td class="num c-muted">+${formatDec(x.m.ppNeeded, 2)} pp</td>
      </tr>
    `).join('');

    appendEntry(raw, `
      <div class="tty-sec-head"><span>ÚLTIMO ESCAÑO EN JUEGO · LES CORTS (3 CIRC.)</span></div>
      <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Provincia</th><th class="num">Esc</th><th>Retiene</th><th>Aspira</th><th class="num">Votos</th><th class="num">Δ pp</th></tr></thead><tbody>${rows}</tbody></table></div>
    `);
    setVisHeader('marginal · les-corts', 'marg');
    $('#vis-stage').innerHTML = `
      <div class="vis-card">
        <div class="vis-card-head"><span class="vis-card-title">Coste del último escaño (votos D'Hondt)</span></div>
        ${renderAsciiBarMeter(list.map(x => ({
          label: x.name.split('/')[0], val: x.m.votesNeeded, max: Math.max(...list.map(y => y.m.votesNeeded)) * 1.1,
          color: partyColor(x.m.challenger), text: `${formatInt(x.m.votesNeeded)} v (${x.m.winner}→${x.m.challenger})`
        })))}
      </div>
    `;
    return;
  }

  // Congreso: 52 provincias ordenadas por último escaño más barato en votos o pp
  const live = getLiveCongresoProvinces();
  const sortByVotes = args.includes('--votes');
  const results = [];
  for (const pr of state.elections.provinces) {
    const ld = live[pr.code];
    const m = computeDistrictLastSeatMargin(ld.votesEst, pr.seats, {
      thresholdPct: state.simThreshold,
      validTotal: ld.validTotal
    });
    if (m) results.push({ prov: pr, m });
  }
  results.sort((a, b) => sortByVotes ? (a.m.votesNeeded - b.m.votesNeeded) : (a.m.ppNeeded - b.m.ppNeeded));
  const top = results.slice(0, 12);

  const rows = top.map(({ prov, m }) => `
    <tr>
      <td>${cmdButton(`prov ${prov.name}`, prov.name)}</td>
      <td class="num">${prov.seats}</td>
      <td>${partyBadge(m.winner)}</td>
      <td>${partyBadge(m.challenger)}</td>
      <td class="num c-amber">${formatInt(m.votesNeeded)}</td>
      <td class="num">+${formatDec(m.ppNeeded, 2)} pp</td>
    </tr>
  `).join('');

  appendEntry(raw, `
    <div class="tty-sec-head">
      <span>ÚLTIMO ESCAÑO EN JUEGO · TOP 12 DE 52 PROV.${hasActiveScenario() ? ' (SIM*)' : ''}</span>
      <span class="tty-sec-meta">orden: ${sortByVotes ? 'votos' : 'pp'} · D'Hondt</span>
    </div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Provincia</th><th class="num">Esc</th><th>Retiene</th><th>Aspira</th><th class="num">Votos</th><th class="num">Δ pp</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `);

  setVisHeader('marginal · 52-prov', 'marg');
  const maxPp = Math.max(1, ...top.map(x => x.m.ppNeeded));
  $('#vis-stage').innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Escaños más baratos de voltear (Δ pp D'Hondt)</span>
        <span class="vis-card-sub">menor = más disputado</span>
      </div>
      ${renderAsciiBarMeter(top.slice(0, 10).map(x => ({
        label: x.prov.name.split('/')[0],
        val: x.m.ppNeeded,
        max: maxPp * 1.05,
        color: partyColor(x.m.challenger),
        text: `+${formatDec(x.m.ppNeeded, 2)}pp (${x.m.winner}→${x.m.challenger})`
      })))}
    </div>
  `;
}

function cmdUmbral5(raw, args) {
  if (!state.cv) {
    appendEntry(raw, `<p class="tty-err">Dataset cv_corts.json no disponible.</p>`);
    return;
  }
  const code = (args[0] || 'PODEMOS').toUpperCase();
  if (!PARTIES[code]) {
    appendEntry(raw, `<p class="tty-err">Partido inválido: ${esc(code)}. Prueba PODEMOS, SALF, VOX o COMPROMIS.</p>`);
    return;
  }

  const steps = [3.0, 3.6, 4.2, 4.6, 4.9, 5.0, 5.2, 5.6, 6.0, 6.5, 7.0];
  const points = steps.map(pct => {
    const st = getLiveCvState({ __abs: { [code]: pct }, __locked: code });
    const seats = st.seats[code] || 0;
    const ppVox = (st.seats.PP || 0) + (st.seats.VOX || 0);
    const leftBlock = (st.seats.PSOE || 0) + (st.seats.COMPROMIS || 0) + (st.seats.PODEMOS || 0);
    return { pct, seats, ppVox, leftBlock };
  });

  const at49 = points.find(p => p.pct === 4.9);
  const at50 = points.find(p => p.pct === 5.0);
  const jump = (at50?.seats || 0) - (at49?.seats || 0);

  appendEntry(raw, `
    <div class="tty-sec-head">
      <span>EFECTO UMBRAL 5 % AUTONÓMICO · ${esc(partyLabel(code).toUpperCase())} (LES CORTS)</span>
      <span class="tty-sec-meta">salto 4,9% → 5,0%: <strong class="c-amber">+${jump} escaños</strong></span>
    </div>
    <p class="tty-line">Con <strong>4,9 %</strong> obtiene <strong>${at49.seats}</strong> esc. (PP+VOX ${at49.ppVox} · Izq ${at49.leftBlock}). Al cruzar el <strong>5,0 %</strong> entra con <strong>${at50.seats}</strong> esc. (PP+VOX ${at50.ppVox} · Izq ${at50.leftBlock}).</p>
  `);

  setVisHeader(`umbral5 · ${code}`, 'umbral5');
  $('#vis-stage').innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Curva de acantilado 5 % · ${esc(partyLabel(code))}</span>
        <span class="vis-card-sub">Les Corts (99 esc. · may. 50)</span>
      </div>
      <div id="vis-u5-mount"></div>
    </div>
  `;
  renderAsciiThresholdCurve($('#vis-u5-mount'), points, code);
}

function cmdMun(raw, args) {
  if (!state.cv) {
    appendEntry(raw, `<p class="tty-err">Dataset de municipios CV no cargado.</p>`);
    return;
  }
  const q = normStr(args.join(' '));
  if (!q) {
    const top5 = [...state.cv.municipalities].sort((a, b) => b.e23.cens - a.e23.cens).slice(0, 8);
    appendEntry(raw, `
      <div class="tty-sec-head"><span>542 MUNICIPIOS CV (ARGOS GVA)</span></div>
      <p class="tty-line">${top5.map(m => cmdButton(`mun ${m.n}`, m.n)).join(' · ')}</p>
    `);
    return;
  }

  const muns = state.cv.municipalities;
  const match = muns.find(m => m.c === q.padStart(5, '0'))
    || muns.find(m => normStr(m.n) === q)
    || muns.find(m => normStr(m.n).startsWith(q))
    || muns.find(m => normStr(m.n).includes(q));

  if (!match) {
    appendEntry(raw, `<p class="tty-err">Municipio no encontrado: "${esc(args.join(' '))}". Prueba ${cmdButton('mun valencia')}, ${cmdButton('mun elx')} o ${cmdButton('mun gandia')}.</p>`);
    return;
  }

  const cvSt = getLiveCvState();
  const reg23 = state.cv.elections['2023'].regional_shares;
  const rows = Object.entries(match.e23.v).map(([p, v23]) => {
    const sh23 = (v23 / Math.max(1, match.e23.val)) * 100;
    const sh19 = match.e19 ? ((match.e19.v[p] || 0) / Math.max(1, match.e19.val)) * 100 : null;
    const factor = (reg23[p] > 0.2 && cvSt.means[p] != null) ? cvSt.means[p] / reg23[p] : 1;
    const proj = Math.min(85, sh23 * factor);
    return `
      <tr>
        <td>${partyBadge(p)}</td>
        <td class="num c-muted">${sh19 != null ? formatDec(sh19, 1) + '%' : '—'}</td>
        <td class="num">${formatDec(sh23, 1)}%</td>
        <td class="num c-muted">${formatInt(v23)}</td>
        <td class="num c-bold">${formatDec(proj, 1)}%</td>
      </tr>
    `;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head">
      <span>${esc(match.n.toUpperCase())} (${match.c}) · ${esc(match.k)}</span>
      <span class="tty-sec-meta">censo ${formatInt(match.e23.cens)} · válidos ${formatInt(match.e23.val)}</span>
    </div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Partido</th><th class="num">2019</th><th class="num">2023</th><th class="num">Votos 23</th><th class="num">Proy. 27</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `);
}

function cmdMap(raw, args) {
  const a0 = normStr(args[0] || '');
  const a1 = (args[1] || '').toUpperCase();

  if (a0 === 'valencia' || a0 === 'vlc') {
    const mode = PARTY_CODES.includes(a1) ? 'party' : 'winner';
    appendEntry(raw, `<p class="c-muted">Mapa censal València (584 secciones INE) cargado en viewport.</p>`);
    renderViewportValenciaMap({ mode, focusParty: mode === 'party' ? a1 : 'PP' });
    return;
  }

  let mode = 'winner', focusParty = 'PP';
  if (a0 === 'diff' || a0 === 'vuelcos') mode = 'diff';
  else if (a0 === 'uncertainty' || a0 === 'riesgo') mode = 'uncertainty';
  else if (a0 === 'party' && PARTY_CODES.includes(a1)) { mode = 'party'; focusParty = a1; }
  else if (PARTY_CODES.includes((args[0] || '').toUpperCase())) { mode = 'party'; focusParty = args[0].toUpperCase(); }

  const units = buildSpainMapUnits();
  const winCount = {};
  for (const u of units) winCount[u.winner] = (winCount[u.winner] || 0) + 1;
  const flips = units.filter(u => u.flipped);

  const closest = (mode === 'diff' && flips.length ? flips : [...units].sort((a, b) => a.margin - b.margin)).slice(0, 6);
  const rows = closest.map(u => `
    <tr>
      <td>${cmdButton(`prov ${u.name}`, u.name)}</td>
      <td class="num">${u.seatsTotal}</td>
      <td>${partyBadge(u.winner)}${u.flipped ? ` <span class="c-amber">←${u.baseWinner}</span>` : ''}</td>
      <td class="num c-amber">+${formatDec(u.margin, 1)} pp</td>
    </tr>
  `).join('');

  appendEntry(raw, `
    <div class="tty-sec-head">
      <span>MAPA 52 PROV.${hasActiveScenario() ? ' (SIM*)' : ''} · ${mode.toUpperCase()}</span>
      <span class="tty-sec-meta">${flips.length ? `${flips.length} vuelco(s)` : Object.entries(winCount).sort((a, b) => b[1] - a[1]).map(([p, c]) => `${p} ${c}`).join(' · ')}</span>
    </div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>${mode === 'diff' && flips.length ? 'Provincias que vuelcan' : 'Más reñidas'}</th><th class="num">Esc</th><th>1º</th><th class="num">Margen</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `);
  renderViewportSpainMap({ mode, focusParty });
}

function cmdProvs(raw, args) {
  let ccaaFilter = '', winFilter = '', sortBy = 'seats';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--ccaa' && args[i + 1]) ccaaFilter = normStr(args[++i]);
    else if (args[i] === '--winner' && args[i + 1]) winFilter = args[++i].toUpperCase();
    else if (args[i] === '--sort' && args[i + 1]) sortBy = normStr(args[++i]);
  }

  let units = buildSpainMapUnits();
  if (ccaaFilter) units = units.filter(u => normStr(u.sub).includes(ccaaFilter));
  if (winFilter) units = units.filter(u => u.winner === winFilter);

  if (sortBy === 'margin') units.sort((a, b) => a.margin - b.margin);
  else if (sortBy === 'renta') units.sort((a, b) => (b.socio.renta_hh || 0) - (a.socio.renta_hh || 0));
  else units.sort((a, b) => b.seatsTotal - a.seatsTotal);

  const slice = units.slice(0, 15);
  const rows = slice.map(u => `
    <tr>
      <td>${cmdButton(`prov ${u.name}`, u.name)}</td>
      <td class="c-muted">${esc(u.sub.split('·')[0].trim())}</td>
      <td class="num c-bold">${u.seatsTotal}</td>
      <td>${partyBadge(u.winner)}</td>
      <td class="num">+${formatDec(u.margin, 1)} pp</td>
      <td class="num c-muted">${formatInt(u.socio.renta_hh)} €</td>
    </tr>
  `).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>PROVINCIAS (${units.length} resultados · orden ${sortBy})</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Provincia</th><th>CCAA</th><th class="num">Esc</th><th>1º</th><th class="num">Margen</th><th class="num">Renta</th></tr></thead><tbody>${rows}</tbody></table></div>
  `);
}

function findProvince(query) {
  const q = normStr(query);
  if (!q) return null;
  const provs = state.elections.provinces;
  const aliases = {
    'barna': '08', 'bcn': '08', 'mad': '28', 'vlc': '46', 'alc': '03', 'cs': '12',
    'vizcaya': '48', 'guipuzcoa': '20', 'alava': '01', 'gerona': '17', 'lerida': '25',
    'orense': '32', 'la coruna': '15', 'baleares': '07', 'tenerife': '38', 'gran canaria': '35'
  };
  if (aliases[q]) return provs.find(p => p.code === aliases[q]);
  return provs.find(p => p.code === q.padStart(2, '0'))
    || provs.find(p => normStr(p.name) === q)
    || provs.find(p => normStr(p.name).includes(q)) || null;
}

function cmdProv(raw, args) {
  const query = args.join(' ').trim();
  if (!query) {
    appendEntry(raw, `<p class="tty-line">Uso: <span class="c-cyan">prov &lt;nombre|código&gt;</span> · ej. ${cmdButton('prov madrid')}, ${cmdButton('prov barcelona')}</p>`);
    return;
  }
  const prov = findProvince(query);
  if (!prov) {
    appendEntry(raw, `<p class="tty-err">Provincia no encontrada: "${esc(query)}".</p>`);
    return;
  }

  const live = getLiveCongresoProvinces()[prov.code];
  const ranked = Object.entries(live.shares).sort((a, b) => b[1] - a[1]);
  const marginInfo = computeDistrictLastSeatMargin(live.votesEst, prov.seats, {
    thresholdPct: state.simThreshold, validTotal: live.validTotal
  });

  const rows = ranked.map(([p, sh]) => {
    const s = live.seats[p] || 0;
    const bS = live.baseSeats[p]?.p50 ?? s;
    const dS = s - bS;
    return `
      <tr>
        <td>${partyBadge(p)}</td>
        <td class="num">${formatDec(sh, 1)}%</td>
        <td class="num c-bold">${s}</td>
        ${hasActiveScenario() ? `<td class="num ${dS > 0 ? 'c-green' : (dS < 0 ? 'c-red' : 'c-muted')}">${dS > 0 ? '+' : ''}${dS}</td>` : `<td class="num c-muted">[${live.baseSeats[p]?.p5 ?? 0}–${live.baseSeats[p]?.p95 ?? 0}]</td>`}
      </tr>
    `;
  }).join('');

  const s = prov.socio || {};
  appendEntry(raw, `
    <div class="tty-sec-head">
      <span>${prov.code} · ${esc(prov.name.toUpperCase())} (${prov.seats} ESC.${hasActiveScenario() ? ' · SIM*' : ''})</span>
      <span class="tty-sec-meta">${esc(CCAA_SHORT[prov.ccaa] || prov.ccaa)} · renta ${formatInt(s.renta_hh)} €</span>
    </div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Partido</th><th class="num">%</th><th class="num">Esc</th><th class="num">${hasActiveScenario() ? 'Δ' : 'IC90'}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${marginInfo ? `<p class="tty-note">Escaño #${prov.seats}: ${partyBadge(marginInfo.winner)} · ${partyBadge(marginInfo.challenger)} a <strong class="c-amber">${formatInt(marginInfo.votesNeeded)} votos (+${formatDec(marginInfo.ppNeeded, 2)} pp)</strong></p>` : ''}
  `);

  renderViewportSpainMap({
    mode: 'winner',
    selectedId: prov.code,
    provDetailHtml: `
      <div class="vis-card-head"><span class="vis-card-title">${esc(prov.name)} · ${prov.seats} esc.</span><span class="vis-card-sub">Part. ${formatPct(live.turnout, 1)}</span></div>
      <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">%</th><th class="num">Esc</th><th class="num">${hasActiveScenario() ? 'Δ' : 'IC90'}</th></tr></thead><tbody>${rows}</tbody></table></div>
    `
  });
}

async function cmdSwing(raw, args) {
  if (!args.length) {
    appendEntry(raw, `<p class="tty-line">Uso: <span class="c-cyan">swing &lt;P&gt; &lt;±pp&gt; [...]</span> · ej. ${cmdButton('swing PP +2 PSOE -1.5')} · ${cmdButton('swing reset')}</p>`);
    return;
  }

  if (state.scope === 'cv') {
    if (normStr(args[0]) === 'reset') {
      state.cvSwings = {};
    } else {
      for (let i = 0; i < args.length; i += 2) {
        const p = (args[i] || '').toUpperCase();
        const v = parseFloat(String(args[i + 1] || '').replace(',', '.'));
        if (!PARTIES[p] || Number.isNaN(v)) {
          appendEntry(raw, `<p class="tty-err">Sintaxis inválida. Ej: <span class="c-cyan">swing PODEMOS +2 PP -1</span></p>`);
          return;
        }
        state.cvSwings[p] = Math.max(-15, Math.min(15, v));
      }
    }
    updateChromeState();
    cmdForecastCv(raw);
    return;
  }

  if (normStr(args[0]) === 'reset') {
    state.simSwings = {};
    updateChromeState();
    if (!hasActiveScenario()) {
      state.simResult = null;
      appendEntry(raw, `<p class="tty-ok">Swing reiniciado al baseline 29-N.</p>`);
      renderViewportHemicycle();
      return;
    }
  } else {
    for (let i = 0; i < args.length; i += 2) {
      const p = (args[i] || '').toUpperCase();
      const v = parseFloat(String(args[i + 1] || '').replace(',', '.'));
      if (!PARTIES[p] || Number.isNaN(v)) {
        appendEntry(raw, `<p class="tty-err">Sintaxis inválida. Ej: <span class="c-cyan">swing PP +2 PSOE -1.5</span></p>`);
        return;
      }
      state.simSwings[p] = Math.max(-15, Math.min(15, v));
    }
    updateChromeState();
  }

  const entry = appendEntry(raw, `<p class="c-muted">Simulando 5.000 Monte Carlo...</p>`);
  const res = await runMonteCarlo(5000);
  const baseByP = Object.fromEntries(state.bundle.national.parties.map(p => [p.party, p]));
  const rows = res.partySummaries
    .filter(r => r.p50 > 0 || (baseByP[r.party]?.seats_p50 || 0) > 0)
    .sort((a, b) => b.p50 - a.p50)
    .map(r => {
      const bSeat = baseByP[r.party]?.seats_p50 || 0;
      const d = r.p50 - bSeat;
      return `<tr><td>${partyBadge(r.party)}</td><td class="num">${formatDec(r.voteMean, 1)}%</td><td class="num c-muted">${bSeat}</td><td class="num c-bold">${r.p50}</td><td class="num ${d > 0 ? 'c-green' : (d < 0 ? 'c-red' : 'c-muted')}">${d > 0 ? '+' : ''}${d}</td></tr>`;
    }).join('');

  entry.querySelector('.tty-block').innerHTML = `
    <div class="tty-sec-head"><span>MONTE CARLO (${formatInt(res.iterations)} · ${res.elapsedMs} ms)</span><span class="tty-sec-meta">PP+VOX ${res.blocks.ppVox.p50} (${formatDec(res.probabilities.ppVox, 0)}%)</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">%</th><th class="num">Base</th><th class="num">Sim</th><th class="num">Δ</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="tty-note">Ver vuelcos: ${cmdButton('map diff')} · ${cmdButton('marginal')} · ${cmdButton('share')}</p>
  `;
  scrollTtyBottom();
  renderViewportMC();
}

async function cmdMob(raw, args) {
  const strata = state.bundle.mobilization_simulator?.strata || [];
  if (!args.length || normStr(args[0]) === 'list') {
    const rows = strata.map(s => `<tr><td class="c-cyan">${s.id}</td><td>${esc(s.label)}</td><td class="num">${formatDec(s.censo_share_pct, 1)}%</td><td class="num">${state.simMob[s.id] ? formatSigned(state.simMob[s.id], 1) : '0.0'}</td></tr>`).join('');
    appendEntry(raw, `<div class="tty-sec-head"><span>MOVILIZACIÓN MRP</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>ID</th><th>Estrato</th><th class="num">Censo</th><th class="num">Δ</th></tr></thead><tbody>${rows}</tbody></table></div>`);
    return;
  }
  if (normStr(args[0]) === 'reset') {
    state.simMob = {};
  } else {
    for (let i = 0; i < args.length; i += 2) {
      const id = normStr(args[i]);
      const v = parseFloat(String(args[i + 1] || '').replace(',', '.'));
      if (!STRATA_IDS.includes(id) || Number.isNaN(v)) {
        appendEntry(raw, `<p class="tty-err">Estrato inválido. Válidos: ${STRATA_IDS.join(', ')}</p>`);
        return;
      }
      state.simMob[id] = Math.max(-20, Math.min(20, v));
    }
  }
  updateChromeState();
  await cmdSwing(raw, ['PP', String(state.simSwings.PP || 0)]);
}

async function cmdMc(raw, args) {
  let iterations = 5000;
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (/^\d+$/.test(tok)) iterations = Math.max(500, Math.min(20000, parseInt(tok, 10)));
    else if (tok === '--method' && args[i + 1]) state.simMethod = normStr(args[++i]).startsWith('sainte') ? 'sainte-lague' : 'dhondt';
    else if (tok === '--threshold' && args[i + 1]) {
      const t = parseFloat(args[++i]);
      if (!Number.isNaN(t)) {
        if (state.scope === 'cv') state.cvThreshold = Math.max(0, Math.min(10, t));
        else state.simThreshold = Math.max(0, Math.min(10, t));
      }
    }
    else if (tok === '--no-cis') state.simExcludeCIS = true;
    else if (tok === '--no-he') state.simHouseEffects = false;
  }
  updateChromeState();

  if (state.scope === 'cv') {
    const mc = runCvMonteCarlo(iterations);
    const p = mc.probabilities;
    appendEntry(raw, `
      <div class="tty-sec-head"><span>MONTE CARLO LES CORTS · ${formatInt(mc.iterations)} (${mc.elapsedMs} ms)</span><span class="tty-sec-meta">umbral ${formatDec(state.cvThreshold, 1)}%</span></div>
      <div class="tty-kv-grid">
        <div class="tty-kv"><span class="c-muted">P(PP+VOX ≥ 50)</span><strong class="${p.ppVox >= 50 ? 'c-green' : 'c-amber'}">${formatPct(p.ppVox, 1)}</strong></div>
        <div class="tty-kv"><span class="c-muted">P(Izquierda ≥ 50)</span><strong>${formatPct(p.izq, 1)}</strong></div>
        <div class="tty-kv"><span class="c-muted">P(Podemos ≥ 5%)</span><strong class="c-amber">${formatPct(p.podemosEnter, 1)}</strong></div>
        <div class="tty-kv"><span class="c-muted">P(PP solo ≥ 50)</span><strong>${formatPct(p.ppAlone, 1)}</strong></div>
      </div>
    `);
    setVisHeader(`mc · les-corts (${formatInt(mc.iterations)})`, 'mc');
    $('#vis-stage').innerHTML = `
      <div class="vis-card">
        <div class="vis-card-head"><span class="vis-card-title">Distribución Monte Carlo · Les Corts (may. 50)</span><span class="vis-card-sub">${formatInt(mc.iterations)} sims</span></div>
        <div id="vis-mc-ppvox"></div>
        <div style="height:8px"></div>
        <div id="vis-mc-pluri"></div>
      </div>
      <div class="vis-card">
        <div class="vis-card-head"><span class="vis-card-title">Hemiciclo Les Corts (99 esc.)</span></div>
        <div id="vis-mc-hemi"></div>
      </div>
    `;
    renderAsciiHistogram($('#vis-mc-ppvox'), mc.blocks.ppVox, { title: 'Bloque PP + VOX', color: '#58a6ff', majorityLine: 50 });
    renderAsciiHistogram($('#vis-mc-pluri'), mc.blocks.izq, { title: 'Bloque Izquierda (PSOE+Comp+Pod)', color: '#e0484d', majorityLine: 50 });
    renderAsciiHemicycle($('#vis-mc-hemi'), getActiveSeatsMap(), { totalSeats: 99 });
    return;
  }

  const entry = appendEntry(raw, `<p class="c-muted">Ejecutando ${formatInt(iterations)} Monte Carlo...</p>`);
  const res = await runMonteCarlo(iterations);
  const p = res.probabilities;
  entry.querySelector('.tty-block').innerHTML = `
    <div class="tty-sec-head"><span>MONTE CARLO · ${formatInt(res.iterations)} (${res.elapsedMs} ms)</span><span class="tty-sec-meta">${state.simMethod} · ${formatDec(state.simThreshold, 1)}%</span></div>
    <div class="tty-kv-grid">
      <div class="tty-kv"><span class="c-muted">PP + VOX ≥ 176</span><strong class="${p.ppVox >= 50 ? 'c-green' : 'c-amber'}">${formatPct(p.ppVox, 1)}</strong></div>
      <div class="tty-kv"><span class="c-muted">Pluri ≥ 176</span><strong>${formatPct(p.pluriNoJunts, 1)}</strong></div>
      <div class="tty-kv"><span class="c-muted">Pluri+Junts ≥ 176</span><strong>${formatPct(p.pluriWithJunts, 1)}</strong></div>
      <div class="tty-kv"><span class="c-muted">PP 1ª fuerza</span><strong>${formatPct(p.ppFirst, 1)}</strong></div>
    </div>
  `;
  scrollTtyBottom();
  renderViewportMC();
}

function cmdPact(raw, args) {
  const isCv = state.scope === 'cv';
  const totalSeats = isCv ? 99 : 350;
  const quota = isCv ? 50 : 176;
  const seats = getActiveSeatsMap();
  const power = computeCoalitionPower(seats, quota);

  if (!args.length) {
    const rows = Object.entries(seats).sort((a, b) => b[1] - a[1]).map(([p, s]) => `
      <tr><td>${partyBadge(p)}</td><td class="num c-bold">${s}</td><td class="num c-cyan">${formatDec((power.shapley[p] || 0) * 100, 1)}%</td><td class="num c-purple">${formatDec((power.banzhaf[p] || 0) * 100, 1)}%</td></tr>
    `).join('');
    appendEntry(raw, `
      <div class="tty-sec-head"><span>PODER DE COALICIÓN · CUOTA ${quota}</span></div>
      <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">Esc</th><th class="num">Shapley</th><th class="num">Banzhaf</th></tr></thead><tbody>${rows}</tbody></table></div>
    `);
    renderViewportHemicycle();
    return;
  }

  const members = [...new Set(args.join('+').split(/[+,\s]+/).map(x => x.trim().toUpperCase()).filter(Boolean))];
  const bad = members.filter(m => !PARTIES[m]);
  if (bad.length) { appendEntry(raw, `<p class="tty-err">Partidos desconocidos: ${esc(bad.join(', '))}</p>`); return; }

  const sumSeats = members.reduce((a, m) => a + (seats[m] || 0), 0);
  const gap = sumSeats - quota;
  const ideo = coalitionIdeologyMetrics(members, seats);
  const ok = sumSeats >= quota;

  appendEntry(raw, `
    <div class="tty-sec-head">
      <span>PACTÓMETRO · ${members.join(' + ')}</span>
      <span class="${ok ? 'c-green' : 'c-red'}">${ok ? `MAYORÍA (+${gap})` : `${gap} vs ${quota}`}</span>
    </div>
    <p class="tty-line">${members.map(m => `${partyBadge(m)} <strong>${seats[m] || 0}</strong>`).join(' + ')} = <strong class="${ok ? 'c-green' : 'c-amber'}">${sumSeats}/${totalSeats}</strong> · LR ${formatDec(ideo.centerLR, 1)} · rango ${formatDec(ideo.rangeLR, 1)}</p>
  `);

  renderViewportHemicycle({
    title: `pact · ${members.join('+')}`,
    cardTitle: `${members.join(' + ')} · ${sumSeats}/${totalSeats} (${ok ? '≥ ' + quota : gap})`,
    highlightSet: new Set(members)
  });
}

function cmdSeries(raw, args) {
  const requested = args.map(a => a.toUpperCase()).filter(a => PARTIES[a]);
  const list = requested.length ? requested : ['PP', 'PSOE', 'VOX', 'FA', 'SUMAR', 'SALF'];
  const ts = state.bundle.forecast_timeseries || [];

  const rows = list.map(p => {
    const vals = ts.map(pt => pt.shares?.[p]).filter(v => v != null && v > 0);
    if (!vals.length) return '';
    const d = vals[vals.length - 1] - vals[0];
    const step = Math.max(1, Math.floor(vals.length / 20));
    return `<tr><td>${partyBadge(p)}</td><td class="num c-muted">${formatDec(vals[0], 1)}%</td><td class="num c-bold">${formatDec(vals[vals.length - 1], 1)}%</td><td class="num ${d >= 0 ? 'c-green' : 'c-red'}">${formatSigned(d, 1)}</td><td style="color:${partyColor(p)}">${sparkline(vals.filter((_, i) => i % step === 0))}</td></tr>`;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>TENDENCIA 2023–2026</span><span class="tty-sec-meta">${ts.length} cortes</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">Ini</th><th class="num">Act</th><th class="num">Δ</th><th>Curva</th></tr></thead><tbody>${rows}</tbody></table></div>
  `);
  renderViewportSeries(list);
}

function cmdPolls(raw, args) {
  let limit = 10, firmFilter = '';
  for (const a of args) {
    if (/^\d+$/.test(a)) limit = Math.max(1, Math.min(35, parseInt(a, 10)));
    else firmFilter = normStr(a);
  }

  const isCv = state.scope === 'cv';
  let list = isCv ? (state.cv?.polls || []) : state.polls.polls;
  if (firmFilter) list = list.filter(p => normStr(p.firm).includes(firmFilter) || normStr(p.media).includes(firmFilter));
  const slice = list.slice(0, limit);

  const rows = slice.map(p => `
    <tr>
      <td class="c-muted">${esc(p.date)}</td>
      <td>${esc(p.firm)}</td>
      <td class="num c-blue">${formatDec(p.v.PP, 1)}</td>
      <td class="num c-red">${formatDec(p.v.PSOE, 1)}</td>
      <td class="num c-green">${formatDec(p.v.VOX, 1)}</td>
      <td class="num">${formatDec(isCv ? p.v.COMPROMIS : (p.v.FA ?? p.v.SUMAR), 1)}</td>
    </tr>
  `).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>ENCUESTAS ${isCv ? 'LES CORTS CV' : 'CONGRESO'} (${list.length})</span></div>
    ${slice.length ? `<div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Fecha</th><th>Casa</th><th class="num">PP</th><th class="num">PSOE</th><th class="num">VOX</th><th class="num">${isCv ? 'COMP' : 'FA/Sum'}</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="tty-err">Sin registros.</p>`}
  `);
  if (!isCv) renderViewportSeries();
  else setVisHeader('polls · cv', 'polls');
}

function cmdShap(raw, args) {
  const code = (args[0] || 'PP').toUpperCase();
  const items = state.bundle.explainability?.[code];
  if (!items) {
    appendEntry(raw, `<p class="tty-err">Sin SHAP para ${esc(code)}. Prueba PP, PSOE, VOX, FA, ERC, JUNTS, BILDU, PNV.</p>`);
    return;
  }
  const rows = items.slice(0, 7).map(it => `
    <tr><td>${esc(it.label)}</td><td class="num c-muted">${formatDec(it.importance_pp, 2)}</td><td class="num ${it.directional_pp >= 0 ? 'c-green' : 'c-red'}">${formatSigned(it.directional_pp, 2)}</td></tr>
  `).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>SHAP · ${esc(partyLabel(code).toUpperCase())}</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Variable INE</th><th class="num">|SHAP|</th><th class="num">p75−p25</th></tr></thead><tbody>${rows}</tbody></table></div>
  `);
  renderViewportShap(code);
}

function cmdBacktest(raw) {
  const bt = state.bundle.backtest;
  const v29 = bt.validation_29n;
  const rows = Object.entries(bt.summary).map(([k, m]) => `
    <tr class="${k === 'ensemble' ? 'is-highlight' : ''}">
      <td class="${k === 'ensemble' ? 'c-bold c-green' : ''}">${k.toUpperCase()}</td>
      <td class="num">${formatDec(m.section_mae_pp, 2)}</td>
      <td class="num">${formatDec(m.province_mae_pp, 2)}</td>
      <td class="num">${formatDec(m.ci90_coverage_pct, 1)}%</td>
    </tr>
  `).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>BACKTEST OOS (2015–2023) · 29-N: ${v29.blind_jul25.winner_hits}/52</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Modelo</th><th class="num">MAE Secc</th><th class="num">MAE Prov</th><th class="num">IC90</th></tr></thead><tbody>${rows}</tbody></table></div>
  `);
  renderViewportBacktest();
}

function cmdDiff(raw, args) {
  const keyRaw = (args[0] || '2023J').toUpperCase();
  const mapKeys = { '23J': '2023J', '2023': '2023J', '2023J': '2023J', '19N': '2019N', '2019N': '2019N', '19A': '2019A', '2019A': '2019A', '16J': '2016', '2016': '2016', '15D': '2015', '2015': '2015', '29N': '2026N', '2026N': '2026N' };
  const targetKey = mapKeys[keyRaw];
  const hist = targetKey ? state.elections.elections[targetKey] : null;
  if (!hist) { appendEntry(raw, `<p class="tty-err">Válidas: 23J, 19N, 19A, 16J, 15D, 29N.</p>`); return; }

  const histVotes = {}, histSeats = {};
  let histTotal = 0;
  for (const prov of state.elections.provinces) {
    const rec = hist[prov.code];
    if (!rec) continue;
    histTotal += rec.val || 0;
    for (const [p, v] of Object.entries(rec.v || {})) histVotes[p] = (histVotes[p] || 0) + v;
    const alloc = allocateDistrict(rec.v || {}, targetKey === '2026N' ? prov.seats : (prov.seats_2023 || prov.seats), { method: 'dhondt', threshold: 3.0, validTotal: rec.val });
    for (const [p, s] of Object.entries(alloc)) histSeats[p] = (histSeats[p] || 0) + s;
  }
  const histShares = Object.fromEntries(Object.entries(histVotes).map(([p, v]) => [p, (v / Math.max(1, histTotal)) * 100]));
  const nat = getActiveNationalData();
  const curShares = Object.fromEntries(nat.parties.map(p => [p.party, p.vote_mean]));
  const curSeats = getActiveSeatsMap();
  const ped = pedersenVolatility(histShares, curShares);

  const allP = [...new Set([...Object.keys(curSeats), ...Object.keys(histSeats)])].sort((a, b) => (curSeats[b] || 0) - (curSeats[a] || 0));
  const rows = allP.map(p => {
    const dS = (curSeats[p] || 0) - (histSeats[p] || 0);
    return `<tr><td>${partyBadge(p)}</td><td class="num c-muted">${histSeats[p] || 0}</td><td class="num c-bold">${curSeats[p] || 0}</td><td class="num ${dS > 0 ? 'c-green' : (dS < 0 ? 'c-red' : 'c-muted')}">${dS > 0 ? '+' : ''}${dS}</td></tr>`;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>DIFF ${targetKey} → ACTUAL</span><span class="tty-sec-meta">Pedersen ${formatDec(ped, 1)}</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">${targetKey}</th><th class="num">Actual</th><th class="num">Δ</th></tr></thead><tbody>${rows}</tbody></table></div>
  `);
}

function cmdDhondt(raw, args) {
  if (args.length < 2) {
    appendEntry(raw, `<p class="tty-line">Uso: <span class="c-cyan">dhondt 38 PP=40 PSOE=25.5 VOX=16.5 FA=12.3</span></p>`);
    return;
  }
  const seats = parseInt(args[0], 10);
  if (Number.isNaN(seats) || seats < 1 || seats > 500) { appendEntry(raw, `<p class="tty-err">Escaños inválidos.</p>`); return; }
  let method = 'dhondt', threshold = 3.0;
  const votes = {};
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--method' && args[i + 1]) method = normStr(args[++i]).startsWith('sainte') ? 'sainte-lague' : 'dhondt';
    else if (args[i] === '--threshold' && args[i + 1]) threshold = parseFloat(args[++i]) || 0;
    else if (args[i].includes('=')) {
      const [k, v] = args[i].split('=');
      const n = parseFloat(v.replace(',', '.'));
      if (k && !Number.isNaN(n) && n >= 0) votes[k.toUpperCase()] = n;
    }
  }
  const total = Object.values(votes).reduce((a, b) => a + b, 0);
  if (total <= 0) { appendEntry(raw, `<p class="tty-err">Faltan pares PARTIDO=VALOR.</p>`); return; }
  const alloc = allocateDistrict(votes, seats, { method, threshold, validTotal: total });
  const rows = Object.entries(votes).sort((a, b) => (alloc[b[0]] || 0) - (alloc[a[0]] || 0)).map(([p, v]) => `<tr><td>${partyBadge(p)}</td><td class="num">${formatDec(v, 1)}</td><td class="num c-bold">${alloc[p] || 0}</td></tr>`).join('');
  appendEntry(raw, `<div class="tty-sec-head"><span>${method.toUpperCase()} · ${seats} ESC (≥${threshold}%)</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">Votos</th><th class="num">Esc</th></tr></thead><tbody>${rows}</tbody></table></div>`);
}

function cmdShare(raw) {
  const params = new URLSearchParams();
  params.set('scope', state.scope);
  const sw = state.scope === 'cv' ? state.cvSwings : state.simSwings;
  const swStr = Object.entries(sw).filter(([, v]) => Math.abs(v) > 1e-6).map(([p, v]) => `${p}:${v}`).join(',');
  if (swStr) params.set('swing', swStr);
  if (state.scope === 'congreso') {
    const mbStr = Object.entries(state.simMob).filter(([, v]) => Math.abs(v) > 1e-6).map(([k, v]) => `${k}:${v}`).join(',');
    if (mbStr) params.set('mob', mbStr);
    if (state.simMethod !== 'dhondt') params.set('method', state.simMethod);
    if (Math.abs(state.simThreshold - 3.0) > 1e-6) params.set('threshold', String(state.simThreshold));
  }
  const hash = '#' + params.toString();
  history.replaceState(null, '', hash);
  const fullUrl = window.location.href;
  navigator.clipboard?.writeText(fullUrl).catch(() => {});
  appendEntry(raw, `<p class="tty-ok">Enlace actualizado (y copiado si el navegador lo permite):</p><p class="c-cyan" style="word-break:break-all">${esc(fullUrl)}</p>`);
}

function cmdExport(raw, args) {
  const fmt = normStr(args[0] || 'json');
  const payload = state.scope === 'cv' ? getLiveCvState() : getActiveNationalData();
  let blob, filename;
  if (fmt === 'csv' && state.scope === 'congreso') {
    const lines = ['party,vote_mean,seats_p50,seats_p5,seats_p95', ...payload.parties.map(r => `${r.party},${r.vote_mean.toFixed(2)},${r.seats_p50},${r.seats_p5},${r.seats_p95}`)];
    blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    filename = 'escrutinio_congreso.csv';
  } else {
    blob = new Blob([JSON.stringify({ scope: state.scope, exported_at: new Date().toISOString(), data: payload }, null, 2)], { type: 'application/json' });
    filename = `escrutinio_${state.scope}.json`;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  appendEntry(raw, `<p class="tty-ok">Exportado ${esc(filename)}.</p>`);
}

function cmdHelp(raw) {
  const cmds = [
    ['scope congreso | cv', 'Cambia entre Congreso (350) y Les Corts CV (99 · 5%)'],
    ['forecast', 'Pronóstico y hemiciclo ASCII del ámbito activo'],
    ['map [diff|PSOE|valencia]', 'Mapa ASCII interactivo (reacciona a swing/mob)'],
    ['prov <nombre> · provs [--ccaa|--sort]', 'Detalle D\'Hondt de una provincia o tabla filtrada'],
    ['marginal [--votes]', 'Ranking de últimos escaños más baratos de voltear'],
    ['umbral5 [PODEMOS|SALF]', 'Curva de salto del 5 % autonómico en Les Corts'],
    ['mun <municipio>', 'Histórico Argos GVA (2015–2023) y proy. de 542 mun. CV'],
    ['swing <P> <±pp> · mob <est> <±pp>', 'Simulación en vivo (5.000 MC) + vuelcos en mapa'],
    ['mc [N] [--method sainte-lague]', 'Monte Carlo con reglas electorales personalizadas'],
    ['pact [P1+P2] · diff <23J|19N>', 'Pactómetro Shapley/Banzhaf y comparativa histórica'],
    ['series · polls [casa] · shap <P> · backtest', 'Tendencias Braille, 681/45 encuestas, SHAP y OOS'],
    ['share · export · render ascii|svg · reset', 'Enlace compartible, descarga, motor gráfico y reset']
  ];
  appendEntry(raw, `
    <div class="tty-sec-head"><span>COMANDOS · ESCRUTINIO // TTY v3.0</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><tbody>${cmds.map(([c, d]) => `<tr><td class="c-cyan">${esc(c)}</td><td class="c-soft">${esc(d)}</td></tr>`).join('')}</tbody></table></div>
  `);
}

function cmdLs(raw) {
  appendEntry(raw, `<pre class="tty-pre"><span class="c-green">forecast_bundle.json</span>  <span class="c-muted"># Congreso 350 · 36.512 secc. INE</span>
<span class="c-green">cv_corts.json</span>         <span class="c-muted"># Les Corts 99 · 542 municipios GVA + 45 polls</span>
<span class="c-green">spain_polls.json</span>      <span class="c-muted"># 681 encuestas reales 2023–2026</span>
<span class="c-green">spain_elections.json</span>  <span class="c-muted"># 2011..2026N (52 provincias)</span></pre>`);
}

/* ============================================================================
 * DISPATCHER
 * ========================================================================== */

async function executeCommand(rawLine, opts = {}) {
  const trimmed = String(rawLine || '').trim();
  if (!trimmed) return;

  if (!opts.silentHistory) {
    if (state.history[state.history.length - 1] !== trimmed) {
      state.history.push(trimmed);
      try { sessionStorage.setItem('escrutinio_tty_hist', JSON.stringify(state.history.slice(-100))); } catch {}
    }
    state.histCursor = state.history.length;
    state.draftInput = '';
  }
  hideCompletions();

  if (trimmed.includes(';') && !trimmed.startsWith('#')) {
    for (const part of trimmed.split(';').map(s => s.trim()).filter(Boolean)) {
      await executeCommand(part, { silentHistory: true });
    }
    return;
  }

  const tokens = trimmed.split(/\s+/);
  const cmd = normStr(tokens[0]);
  const args = tokens.slice(1);

  switch (cmd) {
    case 'help': case '?': case 'man': cmdHelp(trimmed); break;
    case 'scope': cmdScope(trimmed, args); break;
    case 'forecast': case 'hemi': case 'status': cmdForecast(trimmed); break;
    case 'map': case 'mapa': cmdMap(trimmed, args); break;
    case 'prov': case 'provincia': cmdProv(trimmed, args); break;
    case 'provs': case 'provincias': cmdProvs(trimmed, args); break;
    case 'marginal': case 'ultimo': cmdMarginal(trimmed, args); break;
    case 'umbral5': case 'umbral': cmdUmbral5(trimmed, args); break;
    case 'mun': case 'municipio': cmdMun(trimmed, args); break;
    case 'swing': case 'shock': case 'sim': await cmdSwing(trimmed, args); break;
    case 'mob': await cmdMob(trimmed, args); break;
    case 'mc': await cmdMc(trimmed, args); break;
    case 'pact': case 'pacto': case 'coalition': cmdPact(trimmed, args); break;
    case 'series': case 'trend': cmdSeries(trimmed, args); break;
    case 'polls': case 'encuestas': cmdPolls(trimmed, args); break;
    case 'shap': case 'perfil': cmdShap(trimmed, args); break;
    case 'backtest': case 'oos': cmdBacktest(trimmed); break;
    case 'diff': cmdDiff(trimmed, args); break;
    case 'dhondt': cmdDhondt(trimmed, args); break;
    case 'share': cmdShare(trimmed); break;
    case 'export': cmdExport(trimmed, args); break;
    case 'render': {
      const m = normStr(args[0] || '');
      if (m === 'ascii' || m === 'svg') { state.renderMode = m; appendEntry(trimmed, `<p class="tty-ok">Render: <strong>${m.toUpperCase()}</strong>.</p>`); renderViewportHemicycle(); }
      else appendEntry(trimmed, `<p class="tty-line">Actual: ${state.renderMode.toUpperCase()} · ${cmdButton('render ascii')} / ${cmdButton('render svg')}</p>`);
      break;
    }
    case 'layout':
      if (['split', 'full', 'visual'].includes(normStr(args[0]))) { setLayout(normStr(args[0])); appendEntry(trimmed, `<p class="c-muted">Layout: ${esc(args[0])}</p>`); }
      else appendEntry(trimmed, `<p class="tty-line">Uso: layout split | full | visual</p>`);
      break;
    case 'reset':
      state.simSwings = {}; state.simMob = {}; state.simMethod = 'dhondt'; state.simThreshold = 3.0;
      state.simExcludeCIS = false; state.simHouseEffects = true; state.simResult = null;
      state.cvSwings = {}; state.cvThreshold = 5.0; state.cvMcResult = null;
      history.replaceState(null, '', window.location.pathname);
      updateChromeState();
      appendEntry(trimmed, `<p class="tty-ok">Escenario restaurado.</p>`);
      renderViewportHemicycle();
      break;
    case 'clear': case 'cls': $('#tty-output').innerHTML = ''; break;
    case 'history': appendEntry(trimmed, state.history.map((h, i) => `<div class="tty-line"><span class="c-dim">${String(i + 1).padStart(3, ' ')}</span>  ${cmdButton(h)}</div>`).join('')); break;
    case 'ls': cmdLs(trimmed); break;
    case 'cat': appendEntry(trimmed, `<p class="tty-line">ESCRUTINIO v3.0 · Congreso 350 (29-N 2026) + Les Corts CV 99 (Argos GVA 2015–2023 + 45 encuestas).</p>`); break;
    case 'legacy': case 'gui': window.location.href = 'legacy.html'; break;
    default: {
      if (state.scope === 'cv' && state.cv) {
        const m = state.cv.municipalities.find(x => normStr(x.n) === normStr(trimmed));
        if (m) { cmdMun(trimmed, [trimmed]); return; }
      }
      const pr = findProvince(trimmed);
      if (pr) { cmdProv(trimmed, [trimmed]); return; }
      if (PARTIES[trimmed.toUpperCase()]) { cmdShap(trimmed, [trimmed.toUpperCase()]); return; }
      appendEntry(trimmed, `<p class="tty-err">Comando no encontrado: ${esc(tokens[0])}. Escribe ${cmdButton('help')}.</p>`);
    }
  }
}

/* ============================================================================
 * AUTOCOMPLETADO Y EVENTOS
 * ========================================================================== */

function getCompletions(val) {
  if (!val) return [];
  const hasTrailing = /\s$/.test(val);
  const parts = val.trimStart().split(/\s+/);
  const cmd = normStr(parts[0]);

  if (parts.length === 1 && !hasTrailing) {
    return COMMAND_LIST.filter(c => c.startsWith(cmd)).map(c => ({ replace: c, label: c }));
  }
  const last = hasTrailing ? '' : parts[parts.length - 1];
  const lastNorm = normStr(last);
  const prefix = hasTrailing ? val : val.slice(0, val.length - last.length);

  let pool = [];
  if (cmd === 'scope') pool = ['congreso', 'cv'];
  else if (cmd === 'prov') pool = (state.elections?.provinces || []).map(p => p.name);
  else if (cmd === 'mun') pool = (state.cv?.municipalities || []).map(m => m.n);
  else if (['shap', 'swing', 'series', 'pact', 'umbral5'].includes(cmd)) pool = PARTY_CODES;
  else if (cmd === 'map') pool = ['winner', 'diff', 'uncertainty', 'valencia', ...PARTY_CODES];
  else if (cmd === 'mob') pool = [...STRATA_IDS, 'list', 'reset'];
  else if (cmd === 'provs') pool = ['--sort margin', '--sort renta', '--sort seats', '--winner PP', '--winner PSOE', '--ccaa'];
  else if (cmd === 'render') pool = ['ascii', 'svg'];
  else if (cmd === 'layout') pool = ['split', 'full', 'visual'];
  else if (cmd === 'export') pool = ['json', 'csv'];

  return pool.filter(x => normStr(x).startsWith(lastNorm)).slice(0, 12).map(x => ({ replace: prefix + x, label: x }));
}

function updateGhost() {
  const inp = $('#tty-input');
  const ghost = $('#tty-ghost');
  const val = inp.value;
  if (!val) { ghost.textContent = ''; return; }
  const matches = getCompletions(val);
  ghost.textContent = (matches.length && normStr(matches[0].replace).startsWith(normStr(val))) ? val + matches[0].replace.slice(val.length) : '';
}

function showCompletions(matches) {
  const box = $('#tty-completions');
  if (!matches.length) { box.hidden = true; return; }
  box.innerHTML = matches.map(m => `<span class="comp-item" data-fill="${esc(m.replace)}">${esc(m.label)}</span>`).join('');
  box.hidden = false;
  scrollTtyBottom();
}

function hideCompletions() {
  const box = $('#tty-completions');
  if (box) box.hidden = true;
}

function bindEvents() {
  const form = $('#tty-form');
  const inp = $('#tty-input');
  const scroll = $('#tty-scroll');

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = inp.value;
    inp.value = '';
    updateGhost();
    executeCommand(val);
  });

  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.isComposing || e.keyCode === 229) return;
      form.requestSubmit();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const matches = getCompletions(inp.value);
      if (matches.length === 1) {
        inp.value = matches[0].replace + (matches[0].replace.endsWith(' ') ? '' : ' ');
        hideCompletions(); updateGhost();
      } else if (matches.length > 1) {
        let common = matches[0].replace;
        for (const m of matches.slice(1)) {
          let i = 0;
          while (i < common.length && i < m.replace.length && common[i].toLowerCase() === m.replace[i].toLowerCase()) i++;
          common = common.slice(0, i);
        }
        if (common.length > inp.value.length) { inp.value = common; updateGhost(); }
        showCompletions(matches);
      }
      return;
    }
    if (e.key === 'ArrowRight' && inp.selectionStart === inp.value.length) {
      const ghost = $('#tty-ghost').textContent;
      if (ghost && ghost.length > inp.value.length) { e.preventDefault(); inp.value = ghost; updateGhost(); }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!state.history.length) return;
      if (state.histCursor === state.history.length) state.draftInput = inp.value;
      if (state.histCursor > 0) { state.histCursor -= 1; inp.value = state.history[state.histCursor]; updateGhost(); }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (state.histCursor < state.history.length - 1) { state.histCursor += 1; inp.value = state.history[state.histCursor]; }
      else { state.histCursor = state.history.length; inp.value = state.draftInput; }
      updateGhost();
      return;
    }
    if (e.ctrlKey && e.key.toLowerCase() === 'l') { e.preventDefault(); $('#tty-output').innerHTML = ''; hideCompletions(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'c') { e.preventDefault(); if (inp.value) { appendEntry(`${inp.value}^C`, ''); inp.value = ''; updateGhost(); } hideCompletions(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'u') { e.preventDefault(); inp.value = ''; updateGhost(); return; }
    if (e.key === 'Escape') hideCompletions();
  });

  inp.addEventListener('input', () => { hideCompletions(); updateGhost(); });

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === 'b') { e.preventDefault(); state.ctrlBPrefix = true; setTimeout(() => { state.ctrlBPrefix = false; }, 1200); return; }
    if (state.ctrlBPrefix && e.key.toLowerCase() === 'z') { e.preventDefault(); state.ctrlBPrefix = false; setLayout(state.layout === 'full' ? 'split' : 'full'); focusInput(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'k') { e.preventDefault(); if (state.layout === 'visual') setLayout('split'); focusInput(); }
  });

  scroll.addEventListener('click', (e) => {
    if (e.target.closest('button, a, .comp-item')) return;
    if (window.getSelection()?.toString()) return;
    focusInput();
  });

  document.addEventListener('click', (e) => {
    const runBtn = e.target.closest('[data-run]');
    if (runBtn?.dataset.run) { executeCommand(runBtn.dataset.run); focusInput(); return; }
    const fillEl = e.target.closest('[data-fill]');
    if (fillEl?.dataset.fill) { inp.value = fillEl.dataset.fill + ' '; hideCompletions(); updateGhost(); focusInput(); return; }
    const layBtn = e.target.closest('[data-layout-cmd]');
    if (layBtn?.dataset.layoutCmd) { setLayout(layBtn.dataset.layoutCmd); focusInput(); }
  });
}

async function restoreFromHash() {
  if (!window.location.hash || window.location.hash.length < 2) return false;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const sc = params.get('scope');
  if (sc === 'cv' && state.cv) state.scope = 'cv';
  const sw = params.get('swing');
  if (sw) {
    for (const pair of sw.split(',')) {
      const [p, v] = pair.split(':');
      const num = parseFloat(v);
      if (PARTIES[p?.toUpperCase()] && !Number.isNaN(num)) {
        if (state.scope === 'cv') state.cvSwings[p.toUpperCase()] = num;
        else state.simSwings[p.toUpperCase()] = num;
      }
    }
  }
  const method = params.get('method');
  if (method === 'sainte-lague') state.simMethod = 'sainte-lague';
  const thr = parseFloat(params.get('threshold') || '');
  if (!Number.isNaN(thr)) state.simThreshold = thr;

  updateChromeState();
  if (state.scope === 'congreso' && hasActiveScenario()) {
    await runMonteCarlo(3000);
  }
  await executeCommand('forecast', { silentHistory: true });
  return true;
}

async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} en ${url}`);
  return res.json();
}

async function init() {
  bindEvents();
  updateClock();
  setInterval(updateClock, 30000);
  initWorker();

  try {
    const saved = JSON.parse(sessionStorage.getItem('escrutinio_tty_hist') || '[]');
    if (Array.isArray(saved)) { state.history = saved; state.histCursor = saved.length; }
  } catch {}

  try {
    const [bundle, elections, polls, topo, valencia, cv] = await Promise.all([
      fetchJSON('data/forecast_bundle.json'),
      fetchJSON('data/spain_elections.json'),
      fetchJSON('data/spain_polls.json'),
      fetchJSON('data/spain_provinces.topojson'),
      fetchJSON('data/valencia_secciones.json'),
      fetchJSON('data/cv_corts.json').catch(() => null)
    ]);

    state.bundle = bundle;
    state.elections = elections;
    state.polls = polls;
    state.topo = topo;
    state.valencia = valencia;
    state.cv = cv;
    updateChromeState();

    appendEntry(null, `<p class="c-muted">ESCRUTINIO // TTY v3.0 · Congreso 350 + Les Corts CV 99 · escribe ${cmdButton('help')}</p>`);

    const restored = await restoreFromHash();
    if (!restored) await executeCommand('forecast', { silentHistory: true });
    focusInput();
  } catch (err) {
    appendEntry(null, `<p class="tty-err">Error al cargar datasets: ${esc(err.message)}</p>`);
  }
}

init();
