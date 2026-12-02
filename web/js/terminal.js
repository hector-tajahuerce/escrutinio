/**
 * ESCRUTINIO // TTY v4.0 · Terminal Electoral (Congreso 350 · Les Corts CV 99 · Parlamento Europeo 61)
 * Visuales 100 % ASCII/Half-Block/Braille interactivos · Confluencias (merge) · Transferencias (flow) ·
 * Comarcas CV · Umbral 5 % · Último escaño · Capas SEPE/MIVAU/CIS · Brief .md · Temas y splitter tmux.
 */

import {
  PARTIES, partyColor, partyLabel, partyMeta, CCAA_SHORT,
  formatInt, formatDec, formatPct, formatSigned
} from './constants.js?v=7';
import {
  allocateDistrict, allocateLesCorts, computeDistrictLastSeatMargin,
  computeElectoralIndices, computeCoalitionPower, coalitionIdeologyMetrics,
  pedersenVolatility, aggregatePolls, estimateEcologicalTransfers, CV_CORTS_SEATS
} from './math.js?v=7';
import {
  renderHemicycle, renderForecastSeriesChart, renderMCHistogram, renderShapChart
} from './charts.js?v=7';
import { renderSpainMap, renderValenciaMap } from './maps.js?v=7';
import {
  renderAsciiHemicycle, renderAsciiSpainMap, renderAsciiCvMap, renderAsciiValenciaMap,
  renderAsciiBrailleSeries, renderAsciiHistogram, renderAsciiShap,
  renderAsciiBarMeter, renderAsciiThresholdCurve
} from './ascii-charts.js?v=8';

/* ============================================================================
 * ESTADO GLOBAL
 * ========================================================================== */

const THEMES = ['obsidian', 'amber', 'nord', 'paper'];
const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

const state = {
  scope: 'congreso',      // 'congreso' | 'cv' | 'eu'
  theme: 'obsidian',
  bundle: null,
  elections: null,
  polls: null,
  topo: null,
  valencia: null,
  cv: null,
  eu: null,
  layers: null,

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
  cvComarcaShocks: [],    // [{ comarca, prov, party, delta, weightProv }]
  cvThreshold: 5.0,
  cvMcResult: null,

  // Escenario activo (Parlamento Europeo 61)
  euSwings: {},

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
  'mun', 'comarca', 'umbral5', 'merge', 'flow', 'swing',
  'mob', 'mc', 'pact', 'series', 'polls', 'shap',
  'backtest', 'diff', 'dhondt', 'brief', 'layers', 'theme',
  'share', 'render', 'layout', 'export', 'reset',
  'clear', 'history', 'help', 'ls', 'legacy'
];

const PARTY_CODES = [
  'PP', 'PSOE', 'VOX', 'FA', 'COMPROMIS', 'ERC', 'BILDU', 'JUNTS',
  'ADELANTE', 'BNG', 'PNV', 'CC', 'UPN', 'SALF', 'PODEMOS', 'SUMAR', 'AHORA_REP', 'CEUS'
];

const STRATA_IDS = ['jovenes', 'mayores_65', 'renta_baja', 'renta_alta', 'rural', 'urbano'];

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/* ============================================================================
 * UTILIDADES + SPINNER + CURSOR BLOQUE + TEMAS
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
  const min = Math.min(...nums), max = Math.max(...nums), span = max - min || 1;
  return nums.map(v => chars[Math.min(7, Math.max(0, Math.round(((v - min) / span) * 7)))]).join('');
}

function startBrailleSpinner(el, label) {
  let i = 0;
  const tick = () => {
    el.innerHTML = `<span class="c-amber">${SPINNER_FRAMES[i % SPINNER_FRAMES.length]}</span> <span class="c-muted">${esc(label)}</span>`;
    i++;
  };
  tick();
  const id = setInterval(tick, 75);
  return () => clearInterval(id);
}

function syncBlockCaret() {
  const inp = $('#tty-input');
  const bEl = $('#tty-before');
  const cEl = $('#tty-caret');
  const aEl = $('#tty-after');
  if (!inp || !bEl || !cEl || !aEl) return;
  const val = inp.value || '';
  const pos = Math.min(val.length, inp.selectionStart ?? val.length);
  bEl.textContent = val.slice(0, pos);
  cEl.textContent = val[pos] || ' ';
  aEl.textContent = val.slice(pos + 1);
}

function setTheme(name) {
  if (!THEMES.includes(name)) return;
  state.theme = name;
  document.documentElement.dataset.theme = name;
  try { localStorage.setItem('escrutinio_theme', name); } catch {}
}

function hasActiveScenario() {
  if (state.scope === 'cv') {
    return Object.values(state.cvSwings).some(v => Math.abs(v) > 1e-6)
      || state.cvComarcaShocks.length > 0
      || Math.abs(state.cvThreshold - 5.0) > 1e-6;
  }
  if (state.scope === 'eu') {
    return Object.values(state.euSwings).some(v => Math.abs(v) > 1e-6);
  }
  const hasSwing = Object.values(state.simSwings).some(v => Math.abs(v) > 1e-6);
  const hasMob = Object.values(state.simMob).some(v => Math.abs(v) > 1e-6);
  return hasSwing || hasMob || state.simMethod !== 'dhondt' || Math.abs(state.simThreshold - 3.0) > 1e-6 || state.simExcludeCIS || !state.simHouseEffects;
}

function updateChromeState() {
  const sc = state.scope;
  const active = hasActiveScenario();

  $('#pr-scope').textContent = sc === 'congreso' ? '' : `[${sc}]`;
  $('#pr-branch').textContent = active ? '(sim*)' : '';
  $('#sim-badge').hidden = !active;
  $('#tty-pane-name').textContent = sc === 'cv' ? 'tty · les-corts-cv' : (sc === 'eu' ? 'tty · europarl-61' : 'tty · congreso');

  $('#btn-scope-congreso').classList.toggle('is-active', sc === 'congreso');
  $('#btn-scope-cv').classList.toggle('is-active', sc === 'cv');
  $('#btn-scope-eu').classList.toggle('is-active', sc === 'eu');

  if (sc === 'cv' && state.cv) {
    $('#meta-scope').textContent = `LES CORTS 99 · UMBRAL ${formatDec(state.cvThreshold, 0)}%`;
    $('#meta-polls').textContent = `${state.cv.polls.length} POLLS · ${state.cv.municipalities.length} MUN`;
  } else if (sc === 'eu' && state.eu) {
    $('#meta-scope').textContent = 'EUROPARL 61 · DISTRITO ÚNICO';
    $('#meta-polls').textContent = 'UMBRAL 0% · D\'HONDT';
  } else if (state.polls) {
    $('#meta-scope').textContent = 'CONGRESO 350 · 29-N 2026';
    $('#meta-polls').textContent = `${state.polls.polls.length} POLLS`;
  }

  const tabsEl = $('#vis-tabs');
  if (tabsEl) {
    if (sc === 'cv') {
      tabsEl.innerHTML = `
        <button type="button" class="vis-tab" data-run="forecast">hemi</button>
        <button type="button" class="vis-tab" data-run="map">map</button>
        <button type="button" class="vis-tab" data-run="mc">mc</button>
        <button type="button" class="vis-tab" data-run="umbral5 PODEMOS">umbral5</button>
        <button type="button" class="vis-tab" data-run="marginal">marg</button>
        <button type="button" class="vis-tab" data-run="backtest">oos</button>
      `;
    } else if (sc === 'eu') {
      tabsEl.innerHTML = `
        <button type="button" class="vis-tab" data-run="forecast">hemi</button>
        <button type="button" class="vis-tab" data-run="marginal">marg</button>
        <button type="button" class="vis-tab" data-run="diff 24E">24E</button>
        <button type="button" class="vis-tab" data-run="merge SUMAR+PODEMOS">merge</button>
      `;
    } else {
      tabsEl.innerHTML = `
        <button type="button" class="vis-tab" data-run="forecast">hemi</button>
        <button type="button" class="vis-tab" data-run="map">map</button>
        <button type="button" class="vis-tab" data-run="marginal">marg</button>
        <button type="button" class="vis-tab" data-run="series">series</button>
        <button type="button" class="vis-tab" data-run="mc">mc</button>
        <button type="button" class="vis-tab" data-run="shap PP">shap</button>
      `;
    }
  }
}

function updateClock() {
  const el = $('#tmux-clock');
  if (el) el.textContent = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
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
    const scopeTag = state.scope === 'congreso' ? '' : `[${state.scope}]`;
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
 * MOTORES DE ESCENARIOS (CONGRESO · LES CORTS CV · EUROPARL 61)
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
    for (const [p, sh] of Object.entries(s.party_shares || {})) added[p] = (added[p] || 0) + dv * (sh / 100);
  }
  if (Math.abs(extraV) < 1e-6) return { means: { ...baseMeans }, turnoutDelta: 0 };
  const newT = Math.max(40, Math.min(88, baseT + extraV));
  const out = {};
  for (const [p, sh] of Object.entries(baseMeans)) {
    out[p] = (Math.max(0.02, baseT * (sh / 100) + (added[p] || 0)) / newT) * 100;
  }
  return { means: out, turnoutDelta: newT - baseT };
}

function computeScenarioMeans() {
  const baseMeans = Object.fromEntries(state.bundle.national.parties.map(p => [p.party, p.vote_mean]));
  let filterDiffs = {};
  if (state.simExcludeCIS || !state.simHouseEffects) {
    const curAgg = aggregatePolls(state.polls.polls, state.polls.house_effects, { halfLifeDays: 30, applyHouseEffects: state.simHouseEffects, excludeCIS: state.simExcludeCIS, windowDays: 90 });
    const refAgg = aggregatePolls(state.polls.polls, state.polls.house_effects, { halfLifeDays: 30, applyHouseEffects: true, excludeCIS: false, windowDays: 90 });
    for (const p of Object.keys(baseMeans)) {
      if (curAgg.means[p] != null && refAgg.means[p] != null) filterDiffs[p] = curAgg.means[p] - refAgg.means[p];
    }
  }
  const shifted = {};
  for (const [p, v] of Object.entries(baseMeans)) {
    shifted[p] = Math.max(0.03, v + (filterDiffs[p] || 0) + (state.simSwings[p] || 0));
  }
  return computeMobilizationAdjustedMeans(shifted);
}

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

    let nextShares = baseShares;
    if (active) {
      nextShares = {};
      let sumS = 0;
      for (const [p, sh] of Object.entries(baseShares)) {
        const bm = baseMeans[p] || 0;
        const sm = simMeans[p] ?? bm;
        const v = Math.max(0.02, sh * (bm > 0.1 ? sm / bm : 1.0));
        nextShares[p] = v; sumS += v;
      }
      if (sumS > 98.0) { const k = 98.0 / sumS; for (const p of Object.keys(nextShares)) nextShares[p] *= k; }
    }

    const votesEst = {};
    for (const [p, sh] of Object.entries(nextShares)) votesEst[p] = (sh / 100) * validBase;
    const alloc = allocateDistrict(votesEst, prov.seats, {
      method: active ? state.simMethod : 'dhondt',
      threshold: active ? state.simThreshold : 3.0,
      validTotal: validBase
    });
    const ranked = Object.entries(nextShares).sort((a, b) => b[1] - a[1]);
    const winner = ranked[0]?.[0] || 'PP';
    const baseWinner = bp?.winner || winner;

    out[prov.code] = {
      shares: nextShares, votesEst, validTotal: validBase, seats: alloc, baseSeats: bp?.seats || {},
      winner, baseWinner, flipped: active && winner !== baseWinner,
      margin: ranked.length >= 2 ? ranked[0][1] - ranked[1][1] : 0,
      turnout: bp?.turnout ?? 79.5, uncertainty: bp?.uncertainty ?? 0
    };
  }
  return out;
}

function getLiveCvState(customOverride = null) {
  const cv = state.cv;
  if (!cv) return null;
  const baseMeans = cv.forecast.means;
  const e23Provs = cv.elections['2023'].provinces;
  const totalValid23 = Object.keys(CV_CORTS_SEATS).reduce((a, c) => a + e23Provs[c].val, 0);

  const means = {};
  for (const [p, v] of Object.entries(baseMeans)) {
    const shock = customOverride ? (customOverride[p] ?? 0) : (state.cvSwings[p] || 0);
    means[p] = Math.max(0.1, customOverride?.__abs?.[p] != null ? customOverride.__abs[p] : v + shock);
  }
  const sumM = Object.values(means).reduce((a, b) => a + b, 0);
  if (sumM > 97.5) {
    const locked = customOverride?.__locked;
    if (locked && means[locked] != null) {
      const scale = (97.5 - means[locked]) / Math.max(1, sumM - means[locked]);
      for (const p of Object.keys(means)) if (p !== locked) means[p] *= scale;
    } else {
      const scale = 97.5 / sumM;
      for (const p of Object.keys(means)) means[p] *= scale;
    }
  }

  const natBaseV = {};
  for (const p of Object.keys(means)) {
    natBaseV[p] = Object.keys(CV_CORTS_SEATS).reduce((a, c) => a + (e23Provs[c].v[p] || (p === 'SALF' ? e23Provs[c].v.VOX || 0 : 0)), 0);
  }

  const provVotes = {};
  const provValid = {};
  for (const c of Object.keys(CV_CORTS_SEATS)) {
    provValid[c] = e23Provs[c].val;
    provVotes[c] = {};
    for (const [p, sh] of Object.entries(means)) {
      if (natBaseV[p] <= 0) continue;
      const v23 = e23Provs[c].v[p] || (p === 'SALF' ? e23Provs[c].v.VOX || 0 : 0);
      provVotes[c][p] = (sh / 100) * totalValid23 * (v23 / natBaseV[p]);
    }
  }

  // Aplicar choques territoriales por comarca (p.ej. Horta Sud tras DANA)
  if (!customOverride && state.cvComarcaShocks.length) {
    for (const sh of state.cvComarcaShocks) {
      const pv = provVotes[sh.prov];
      if (!pv || pv[sh.party] == null) continue;
      const dVotes = (sh.delta / 100) * sh.comarcaVal;
      pv[sh.party] = Math.max(100, pv[sh.party] + dVotes);
    }
    // Recalcular medias autonómicas resultantes tras choques comarcales
    for (const p of Object.keys(means)) {
      const totP = Object.keys(CV_CORTS_SEATS).reduce((a, c) => a + (provVotes[c][p] || 0), 0);
      means[p] = (totP / totalValid23) * 100;
    }
  }

  const alloc = allocateLesCorts(provVotes, provValid, { thresholdPct: state.cvThreshold });
  return { means, provVotes, provValid, seats: alloc.totals, byProv: alloc.byProv, eligible: alloc.eligible, regionalShares: alloc.regionalShares };
}

function getLiveEuState() {
  if (!state.eu) return null;
  const base = state.eu.forecast.shares;
  const shares = {};
  let sum = 0;
  for (const [p, v] of Object.entries(base)) {
    const val = Math.max(0.05, v + (state.euSwings[p] || 0));
    shares[p] = val; sum += val;
  }
  if (sum > 98.0) { const k = 98.0 / sum; for (const p of Object.keys(shares)) shares[p] *= k; }
  const seats = allocateDistrict(shares, 61, { method: 'dhondt', threshold: 0.0, validTotal: 100 });
  const byGroup = {};
  for (const [p, s] of Object.entries(seats)) {
    const g = state.eu.eu_groups?.[p]?.group || 'NI';
    byGroup[g] = (byGroup[g] || 0) + s;
  }
  return { shares, seats, byGroup };
}

function runCvMonteCarlo(iterations = 3000) {
  const t0 = performance.now();
  const base = getLiveCvState();
  if (!base) return null;
  const parties = ['PP', 'PSOE', 'VOX', 'COMPROMIS', 'PODEMOS', 'SALF'];
  const provCodes = ['03', '12', '46'];
  const e23Provs = state.cv.elections['2023'].provinces;
  const totalValid23 = provCodes.reduce((a, c) => a + e23Provs[c].val, 0);
  const natBaseV = Object.fromEntries(parties.map(p => [p, provCodes.reduce((a, c) => a + (e23Provs[c].v[p] || (p === 'SALF' ? e23Provs[c].v.VOX || 0 : 0)), 0)]));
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
    const blockSw = randn() * 1.45, rightTr = randn() * 1.1, leftTr = randn() * 1.0;
    const sh = {}; let sumS = 0;
    for (const p of parties) {
      const mu = base.means[p] || 0;
      if (mu <= 0.05) { sh[p] = 0; continue; }
      let d = randn() * (sdMap[p] || 1.2) * 0.72;
      if (p === 'PP') d += blockSw * 0.6 + rightTr * 0.6;
      else if (p === 'VOX') d += blockSw * 0.4 - rightTr * 0.6;
      else if (p === 'PSOE') d -= blockSw * 0.55 - leftTr * 0.45;
      else if (p === 'COMPROMIS') d -= blockSw * 0.35 + leftTr * 0.35;
      else if (p === 'PODEMOS') d -= blockSw * 0.15 + leftTr * 0.25;
      sh[p] = Math.max(0.1, mu + d); sumS += sh[p];
    }
    if (sumS > 97.5) { const k = 97.5 / sumS; for (const p of parties) sh[p] *= k; }

    const pVotes = {}, pValid = {};
    for (const c of provCodes) {
      pValid[c] = e23Provs[c].val; pVotes[c] = {};
      for (const p of parties) {
        if (sh[p] <= 0 || natBaseV[p] <= 0) continue;
        const v23 = e23Provs[c].v[p] || (p === 'SALF' ? e23Provs[c].v.VOX || 0 : 0);
        pVotes[c][p] = (sh[p] / 100) * totalValid23 * (v23 / natBaseV[p]) * Math.max(0.82, 1 + randn() * 0.035);
      }
    }
    const alloc = allocateLesCorts(pVotes, pValid, { thresholdPct: state.cvThreshold });
    for (const p of parties) { const s = alloc.totals[p] || 0; samples[p][it] = s; if (s > 0) enterCounts[p]++; }
    const sPP = alloc.totals.PP || 0, sPSOE = alloc.totals.PSOE || 0, sVOX = alloc.totals.VOX || 0, sCOMP = alloc.totals.COMPROMIS || 0, sPOD = alloc.totals.PODEMOS || 0;
    const ppVox = sPP + sVOX, izq = sPSOE + sCOMP + sPOD;
    ppVoxArr[it] = ppVox; izqArr[it] = izq;
    if (sPP >= 50) cPPAlone++; if (ppVox >= 50) cPPVOX++; if (izq >= 50) cIzq++;
    if (sPSOE + sCOMP >= 50) cPsoeComp++; if (sPP > sPSOE) cPPFirst++;
  }

  const buildHist = (typed) => {
    const arr = Array.from(typed).sort((a, b) => a - b);
    const bins = {}; for (const v of arr) bins[v] = (bins[v] || 0) + 1;
    return { mean: arr.reduce((a, b) => a + b, 0) / iterations, p5: arr[Math.floor(0.05 * iterations)], p50: arr[Math.floor(0.5 * iterations)], p95: arr[Math.floor(0.95 * iterations)], bins };
  };

  state.cvMcResult = {
    iterations, elapsedMs: Math.round(performance.now() - t0),
    partySummaries: parties.filter(p => (base.means[p] || 0) > 0.05).map(p => {
      const arr = Array.from(samples[p]).sort((a, b) => a - b);
      const q = (f) => arr[Math.min(iterations - 1, Math.floor(f * iterations))];
      return {
        party: p, voteMean: base.means[p] || 0, pointSeats: base.seats[p] || 0,
        byProv: { '03': base.byProv['03']?.[p] || 0, '12': base.byProv['12']?.[p] || 0, '46': base.byProv['46']?.[p] || 0 },
        mean: arr.reduce((a, b) => a + b, 0) / iterations, p5: q(0.05), p50: q(0.5), p95: q(0.95),
        probEnter: (enterCounts[p] / iterations) * 100
      };
    }).sort((a, b) => b.pointSeats - a.pointSeats || b.voteMean - a.voteMean),
    blocks: { ppVox: buildHist(ppVoxArr), izq: buildHist(izqArr) },
    probabilities: {
      ppAlone: (cPPAlone / iterations) * 100, ppVox: (cPPVOX / iterations) * 100,
      izq: (cIzq / iterations) * 100, psoeComp: (cPsoeComp / iterations) * 100,
      ppFirst: (cPPFirst / iterations) * 100, podemosEnter: (enterCounts.PODEMOS / iterations) * 100
    }
  };
  return state.cvMcResult;
}

function getActiveNationalData() {
  const b = state.bundle;
  if (state.simResult && hasActiveScenario()) {
    const rows = state.simResult.partySummaries
      .filter(r => r.voteMean > 0.05 || r.p95 > 0)
      .map(r => ({ party: r.party, vote_mean: r.voteMean, seats_mean: r.mean, seats_p5: r.p5, seats_p25: r.p25, seats_p50: r.p50, seats_p75: r.p75, seats_p95: r.p95 }))
      .sort((a, b2) => b2.seats_p50 - a.seats_p50 || b2.vote_mean - a.vote_mean);
    const p = state.simResult.probabilities;
    return {
      isSim: true, parties: rows,
      blocks: { pp_vox: state.simResult.blocks.ppVox, pluri: state.simResult.blocks.pluri },
      probabilities: { pp_alone: p.ppAlone, pp_vox: p.ppVox, pp_vox_salf: p.ppVoxSalf, left_simple: p.leftSimple, pluri_no_junts: p.pluriNoJunts, pluri_with_junts: p.pluriWithJunts, pp_first: p.ppFirst, psoe_first: p.psoeFirst },
      iterations: state.simResult.iterations, elapsedMs: state.simResult.elapsedMs
    };
  }
  return { isSim: false, parties: b.national.parties, blocks: b.national.blocks, probabilities: b.national.probabilities, iterations: 5000, elapsedMs: null };
}

function getActiveSeatsMap() {
  if (state.scope === 'cv') return getLiveCvState()?.seats || {};
  if (state.scope === 'eu') return getLiveEuState()?.seats || {};
  const nat = getActiveNationalData();
  const seats = {};
  const activeRows = nat.parties.filter(r => r.seats_p50 > 0);
  let sum = 0;
  for (const row of activeRows) { seats[row.party] = row.seats_p50; sum += row.seats_p50; }
  while (sum !== 350 && activeRows.length) {
    if (sum > 350) {
      let best = null, bestOver = -Infinity;
      for (const r of activeRows) { if ((seats[r.party] || 0) <= 1) continue; const over = seats[r.party] - (r.seats_mean ?? seats[r.party]); if (over > bestOver) { bestOver = over; best = r.party; } }
      if (!best) break; seats[best] -= 1; sum -= 1;
    } else {
      let best = null, bestUnder = -Infinity;
      for (const r of activeRows) { const under = (r.seats_mean ?? seats[r.party]) - seats[r.party]; if (under > bestUnder) { bestUnder = under; best = r.party; } }
      if (!best) break; seats[best] += 1; sum += 1;
    }
  }
  return seats;
}

/* ============================================================================
 * MONTE CARLO CONGRESO (WEB WORKER + FALLBACK SÍNCRONO)
 * ========================================================================== */

function runSyncMonteCarloFallback(iterations = 1200) {
  const t0 = performance.now();
  const { means, turnoutDelta } = computeScenarioMeans();
  const baseStds = state.bundle.backtest?.calibrated_party_sd || {};
  const provs = state.elections.provinces;
  const primary = state.elections.elections['2026N'] || state.elections.elections['2023J'];
  const parties = ['PP', 'PSOE', 'VOX', 'FA', 'ERC', 'BILDU', 'JUNTS', 'ADELANTE', 'COMPROMIS', 'BNG', 'PNV', 'CC', 'UPN', 'SALF', 'PODEMOS'];
  const totalValid = provs.reduce((a, p) => a + (primary[p.code]?.val || 1), 0);
  const natBase = Object.fromEntries(parties.map(pt => [pt, provs.reduce((a, p) => a + (primary[p.code]?.v?.[pt] || 0), 0)]));

  let spare = null;
  const randn = () => {
    if (spare !== null) { const v = spare; spare = null; return v; }
    let u = 0; while (u <= 1e-12) u = Math.random();
    const mag = Math.sqrt(-2 * Math.log(u)), v = Math.random();
    spare = mag * Math.sin(2 * Math.PI * v); return mag * Math.cos(2 * Math.PI * v);
  };

  const samples = Object.fromEntries(parties.map(p => [p, new Int16Array(iterations)]));
  const ppVoxArr = new Int16Array(iterations), pluriArr = new Int16Array(iterations);
  let cPPAlone = 0, cPPVOX = 0, cPPVOXSALF = 0, cLeft = 0, cPluri = 0, cPluriJ = 0, cPP1 = 0, cPSOE1 = 0;

  for (let it = 0; it < iterations; it++) {
    const bSw = randn() * 1.1; const sh = {};
    for (const p of parties) {
      const mu = means[p] || 0; if (mu <= 0.02) { sh[p] = 0; continue; }
      let d = randn() * Math.max(0.3, baseStds[p] || 1.2) * 0.78;
      if (p === 'PP') d += bSw * 0.65; else if (p === 'VOX') d += bSw * 0.35;
      else if (p === 'PSOE') d -= bSw * 0.65; else if (p === 'FA') d -= bSw * 0.22;
      sh[p] = Math.max(0.03, mu + d);
    }
    const tot = {};
    for (const pr of provs) {
      const vObj = {}, pv = primary[pr.code]?.v || {};
      for (const p of parties) { const bv = pv[p] || 0; if (bv > 0 && sh[p] > 0 && natBase[p] > 0) vObj[p] = (sh[p] / 100) * totalValid * (bv / natBase[p]); }
      const alloc = allocateDistrict(vObj, pr.seats, { method: state.simMethod, threshold: state.simThreshold, validTotal: primary[pr.code]?.val });
      for (const [p, s] of Object.entries(alloc)) tot[p] = (tot[p] || 0) + s;
    }
    for (const p of parties) samples[p][it] = tot[p] || 0;
    const sPP = tot.PP || 0, sPSOE = tot.PSOE || 0, sVOX = tot.VOX || 0;
    const leftAlt = (tot.FA || 0) + (tot.ADELANTE || 0) + (tot.COMPROMIS || 0) + (tot.PODEMOS || 0);
    const ppVox = sPP + sVOX, pluri = sPSOE + leftAlt + (tot.ERC || 0) + (tot.BILDU || 0) + (tot.PNV || 0) + (tot.BNG || 0);
    ppVoxArr[it] = ppVox; pluriArr[it] = pluri;
    if (sPP >= 176) cPPAlone++; if (ppVox >= 176) cPPVOX++; if (ppVox + (tot.SALF || 0) >= 176) cPPVOXSALF++;
    if (sPSOE + leftAlt >= 176) cLeft++; if (pluri >= 176) cPluri++; if (pluri + (tot.JUNTS || 0) >= 176) cPluriJ++;
    if (sPP > sPSOE) cPP1++; else if (sPSOE > sPP) cPSOE1++;
  }
  const hist = (typed) => {
    const arr = Array.from(typed).sort((a, b) => a - b); const bins = {};
    for (const v of arr) { const b = Math.floor(v / 2) * 2; bins[b] = (bins[b] || 0) + 1; }
    return { mean: arr.reduce((a, b) => a + b, 0) / iterations, p5: arr[Math.floor(0.05 * iterations)], p50: arr[Math.floor(0.5 * iterations)], p95: arr[Math.floor(0.95 * iterations)], bins };
  };
  return {
    iterations, elapsedMs: Math.round(performance.now() - t0), turnoutDelta,
    partySummaries: parties.map(p => {
      const arr = Array.from(samples[p]).sort((a, b) => a - b); const q = (f) => arr[Math.min(iterations - 1, Math.floor(f * iterations))];
      return { party: p, voteMean: means[p] || 0, mean: arr.reduce((a, b) => a + b, 0) / iterations, p5: q(0.05), p25: q(0.25), p50: q(0.5), p75: q(0.75), p95: q(0.95) };
    }),
    blocks: { ppVox: hist(ppVoxArr), pluri: hist(pluriArr) },
    probabilities: {
      ppAlone: (cPPAlone / iterations) * 100, ppVox: (cPPVOX / iterations) * 100, ppVoxSalf: (cPPVOXSALF / iterations) * 100,
      leftSimple: (cLeft / iterations) * 100, pluriNoJunts: (cPluri / iterations) * 100, pluriWithJunts: (cPluriJ / iterations) * 100,
      ppFirst: (cPP1 / iterations) * 100, psoeFirst: (cPSOE1 / iterations) * 100
    }
  };
}

function initWorker() {
  try {
    state.simWorker = new Worker(new URL('./worker-mc.js?v=7', import.meta.url), { type: 'module' });
    state.simWorker.onerror = () => { state.simWorker = null; };
  } catch { state.simWorker = null; }
}

function runMonteCarlo(iterations = 5000) {
  return new Promise((resolve) => {
    const { means, turnoutDelta } = computeScenarioMeans();
    if (!state.simWorker) initWorker();
    if (!state.simWorker) { state.simResult = runSyncMonteCarloFallback(Math.min(iterations, 1500)); resolve(state.simResult); return; }
    state.simRunId += 1;
    const targetId = state.simRunId;
    let settled = false;
    const cleanup = () => { clearTimeout(timer); state.simWorker?.removeEventListener('message', onMsg); state.simWorker?.removeEventListener('error', onErr); };
    const fallback = () => { if (settled) return; settled = true; cleanup(); state.simWorker = null; state.simResult = runSyncMonteCarloFallback(Math.min(iterations, 1500)); resolve(state.simResult); };
    const onMsg = (e) => { if (e.data.runId !== targetId || settled) return; settled = true; cleanup(); state.simResult = { ...e.data, turnoutDelta }; resolve(state.simResult); };
    const onErr = () => fallback();
    const timer = setTimeout(fallback, 4500);
    state.simWorker.addEventListener('message', onMsg);
    state.simWorker.addEventListener('error', onErr);
    state.simWorker.postMessage({
      runId: targetId, iterations, means, stds: state.bundle.backtest?.calibrated_party_sd || {},
      provinces: state.elections.provinces, base26: state.elections.elections['2026N'],
      base23: state.elections.elections['2023J'], base19: state.elections.elections['2019N'],
      pollingErrorScale: 1.0, method: state.simMethod, threshold: state.simThreshold
    });
  });
}

/* ============================================================================
 * VIEWPORT VISUAL EQUILIBRADO (CONGRESO · LES CORTS · EUROPARL)
 * ========================================================================== */

function getTopMarginalsCongreso(limit = 4) {
  const live = getLiveCongresoProvinces();
  const out = [];
  for (const pr of state.elections.provinces) {
    const ld = live[pr.code];
    const m = computeDistrictLastSeatMargin(ld.votesEst, pr.seats, { thresholdPct: state.simThreshold, validTotal: ld.validTotal });
    if (m) out.push({ prov: pr, m });
  }
  out.sort((a, b) => a.m.ppNeeded - b.m.ppNeeded);
  return out.slice(0, limit);
}

function renderViewportHemicycle(opts = {}) {
  if (state.scope === 'cv') { renderViewportCvHemicycle(opts); return; }
  if (state.scope === 'eu') { renderViewportEuHemicycle(opts); return; }

  const nat = getActiveNationalData();
  const seats = getActiveSeatsMap();
  const ppVox = nat.blocks.pp_vox, pluri = nat.blocks.pluri, probs = nat.probabilities;
  const isAscii = state.renderMode === 'ascii';
  const partyInfo = Object.fromEntries(nat.parties.map(p => [p.party, { vote: p.vote_mean, ci: [p.seats_p5, p.seats_p95] }]));
  const top4 = getTopMarginalsCongreso(4);

  setVisHeader(opts.title || (nat.isSim ? 'hemicycle · sim*' : 'hemicycle · congreso-350'), opts.tab ?? 'hemi');

  const majBlockHtml = renderAsciiBarMeter([
    { label: 'PP + VOX', val: ppVox.p50, max: 350, majorityVal: 176, color: '#3b8eea', bold: true, text: `<strong>${ppVox.p50}</strong> <span class="c-muted">(${formatDec(probs.pp_vox, 0)}%)</span>` },
    { label: 'Plurinacional', val: pluri.p50, max: 350, majorityVal: 176, color: '#e0484d', text: `<strong>${pluri.p50}</strong> <span class="c-muted">(${formatDec(probs.pluri_no_junts, 0)}%)</span>` }
  ]);

  const margRows = top4.map(({ prov, m }) =>
    `<tr><td>${cmdButton(`prov ${prov.name}`, prov.name.split('/')[0])}</td><td>${partyBadge(m.winner)}→${partyBadge(m.challenger)}</td><td class="num c-amber">+${formatDec(m.ppNeeded, 2)} pp</td><td class="num c-muted">${formatInt(m.votesNeeded)} v</td></tr>`
  ).join('');

  $('#vis-stage').innerHTML = `
    <div class="vis-kpi-row vis-kpi-row-2">
      <div class="vis-kpi"><div class="vis-kpi-label">PP + VOX</div><div class="vis-kpi-val">${ppVox.p50} <span class="c-muted" style="font-size:11px">(${formatDec(probs.pp_vox, 0)}%)</span></div></div>
      <div class="vis-kpi"><div class="vis-kpi-label">Plurinacional</div><div class="vis-kpi-val">${pluri.p50} <span class="c-muted" style="font-size:11px">(${formatDec(probs.pluri_no_junts, 0)}%)</span></div></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">${esc(opts.cardTitle || 'Congreso · 350 escaños')}</span><span class="vis-card-sub">${nat.isSim ? 'SIM*' : '29-N'}</span></div>
      <div id="vis-hemi-mount"></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Mayoría 176</span></div>
      ${majBlockHtml}
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Escaños más reñidos</span><span class="vis-card-sub">D'Hondt</span></div>
      <div class="tty-table-wrap"><table class="tty-table"><tbody>${margRows}</tbody></table></div>
    </div>
  `;

  if (isAscii) renderAsciiHemicycle($('#vis-hemi-mount'), seats, { totalSeats: 350, highlightSet: opts.highlightSet || null, partyInfo, onPartyClick: (p) => executeCommand(`shap ${p}`) });
  else renderHemicycle($('#vis-hemi-mount'), seats, 350);
}

function renderViewportCvHemicycle(opts = {}) {
  const cvState = getLiveCvState();
  if (!cvState) return;
  const mc = state.cvMcResult || runCvMonteCarlo(3000);
  const seats = cvState.seats;
  const ppVox = (seats.PP || 0) + (seats.VOX || 0);
  const izq = (seats.PSOE || 0) + (seats.COMPROMIS || 0) + (seats.PODEMOS || 0);
  const partyInfo = Object.fromEntries(mc.partySummaries.map(r => [r.party, { vote: r.voteMean, ci: [r.p5, r.p95] }]));

  setVisHeader(opts.title || 'les-corts · 99 esc.', opts.tab ?? 'hemi');

  const majHtml = renderAsciiBarMeter([
    { label: 'PP + VOX', val: ppVox, max: 99, majorityVal: 50, color: '#3b8eea', bold: ppVox >= 50, text: `<strong>${ppVox}</strong> <span class="c-muted">(${formatDec(mc.probabilities.ppVox, 0)}%)</span>` },
    { label: 'Izquierda', val: izq, max: 99, majorityVal: 50, color: '#e0484d', bold: izq >= 50, text: `<strong>${izq}</strong> <span class="c-muted">(${formatDec(mc.probabilities.izq, 0)}%)</span>` }
  ]);

  const provRows = state.cv.provinces.map(pr => {
    const bp = cvState.byProv[pr.code] || {};
    const str = Object.entries(bp).sort((a, b) => b[1] - a[1]).map(([p, s]) => `<span style="color:${partyColor(p)}">${p}</span> ${s}`).join(' · ');
    return `<tr><td>${esc(pr.name.split('/')[0])} (${pr.seats})</td><td>${str}</td></tr>`;
  }).join('');

  $('#vis-stage').innerHTML = `
    <div class="vis-kpi-row vis-kpi-row-2">
      <div class="vis-kpi"><div class="vis-kpi-label">PP + VOX</div><div class="vis-kpi-val ${ppVox >= 50 ? 'c-green' : ''}">${ppVox} <span class="c-muted" style="font-size:11px">(${formatDec(mc.probabilities.ppVox, 0)}%)</span></div></div>
      <div class="vis-kpi"><div class="vis-kpi-label">Izquierda</div><div class="vis-kpi-val ${izq >= 50 ? 'c-green' : ''}">${izq} <span class="c-muted" style="font-size:11px">(${formatDec(mc.probabilities.izq, 0)}%)</span></div></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">${esc(opts.cardTitle || 'Les Corts 2027 · 99 escaños')}</span><span class="vis-card-sub">umbral ${formatDec(state.cvThreshold, 1)}%</span></div>
      <div id="vis-hemi-mount"></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Mayoría 50</span></div>
      ${majHtml}
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Reparto provincial</span><span class="vis-card-sub">OOS ${state.cv.backtest?.province_mae_pp ?? '0.87'} pp</span></div>
      <div class="tty-table-wrap"><table class="tty-table"><tbody>${provRows}</tbody></table></div>
    </div>
  `;

  renderAsciiHemicycle($('#vis-hemi-mount'), seats, { totalSeats: 99, highlightSet: opts.highlightSet || null, partyInfo, onPartyClick: (p) => executeCommand(`umbral5 ${p}`) });
}

function renderViewportEuHemicycle(opts = {}) {
  const euSt = getLiveEuState();
  if (!euSt) return;
  const partyInfo = Object.fromEntries(Object.entries(euSt.shares).map(([p, v]) => [p, { vote: v }]));
  setVisHeader(opts.title || 'europarl · 61 esc.', opts.tab ?? 'hemi');

  const grpRows = Object.entries(euSt.byGroup).sort((a, b) => b[1] - a[1]).map(([g, s]) => ({
    label: g, val: s, max: 30,
    color: g === 'EPP' ? '#3b8eea' : g === 'S&D' ? '#e0484d' : g === 'PfE' ? '#6cb83e' : g === 'Greens/Left' ? '#e04684' : '#b88d5c',
    bold: s >= 15, text: `<strong>${s}</strong>`
  }));

  $('#vis-stage').innerHTML = `
    <div class="vis-kpi-row vis-kpi-row-2">
      <div class="vis-kpi"><div class="vis-kpi-label">EPP (PP)</div><div class="vis-kpi-val">${euSt.byGroup.EPP || 0} <span class="c-muted" style="font-size:11px">/ 61</span></div></div>
      <div class="vis-kpi"><div class="vis-kpi-label">S&amp;D (PSOE)</div><div class="vis-kpi-val">${euSt.byGroup['S&D'] || 0} <span class="c-muted" style="font-size:11px">/ 61</span></div></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">${esc(opts.cardTitle || 'Parlamento Europeo · 61 eurodiputados')}</span><span class="vis-card-sub">umbral 0%</span></div>
      <div id="vis-hemi-mount"></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Grupos en Bruselas</span></div>
      ${renderAsciiBarMeter(grpRows)}
    </div>
  `;

  renderAsciiHemicycle($('#vis-hemi-mount'), euSt.seats, { totalSeats: 61, highlightSet: opts.highlightSet || null, partyInfo });
}

function buildSpainMapUnits() {
  const live = getLiveCongresoProvinces();
  return state.elections.provinces.map(p => {
    const pred = live[p.code];
    return {
      id: p.code, name: p.name, sub: `${CCAA_SHORT[p.ccaa] || p.ccaa} · ${p.seats} esc.`,
      seatsTotal: p.seats, turnout: pred.turnout, shares: pred.shares,
      winner: pred.winner, baseWinner: pred.baseWinner, flipped: pred.flipped,
      margin: pred.margin, targetScore: pred.uncertainty, socio: p.socio || {}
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
      <div class="vis-card-head"><span class="vis-card-title">España · 52 prov. (${esc(labelMode)}${simTag})</span><span class="vis-card-sub">66×54</span></div>
      ${isAscii ? `<div id="vis-map-mount"></div>` : `<div class="map-stage"><div id="vis-map-mount"></div><div class="map-tooltip" id="vis-map-tooltip" hidden></div></div><div class="map-legend" id="vis-map-legend"></div>`}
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

function renderViewportCvMap(selectedId = null) {
  const cvSt = getLiveCvState();
  if (!cvSt) return;
  setVisHeader('map · comunitat-valenciana', 'map');
  const cvUnits = state.cv.provinces.map(pr => {
    const bp = cvSt.byProv[pr.code] || {};
    const top = Object.entries(bp).sort((a, b) => b[1] - a[1]);
    return { id: pr.code, name: pr.name.split('/')[0], seatsTotal: pr.seats, winner: top[0]?.[0] || 'PP', seatsMap: bp };
  });

  const comRows = (state.cv.comarcas || []).filter(k => !selectedId || k.prov === selectedId).slice(0, 7).map(k => {
    const top = Object.entries(k.v).sort((a, b) => b[1] - a[1])[0];
    return `<tr><td>${cmdButton(`comarca ${k.name}`, k.name)}</td><td class="num c-muted">${formatInt(k.cens)}</td><td>${top ? partyBadge(top[0]) : '—'}</td></tr>`;
  }).join('');

  $('#vis-stage').innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Comunitat Valenciana · Les Corts</span><span class="vis-card-sub">35 ALC / 24 CS / 40 VLC</span></div>
      <div id="vis-cvmap-mount"></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Principales comarcas</span><span class="vis-card-sub">Argos GVA</span></div>
      <div class="tty-table-wrap"><table class="tty-table"><tbody>${comRows}</tbody></table></div>
    </div>
  `;

  renderAsciiCvMap($('#vis-cvmap-mount'), state.topo, cvUnits, {
    selectedId,
    onSelect: (code) => {
      const pr = state.cv.provinces.find(p => p.code === code);
      if (pr) {
        const coms = (state.cv.comarcas || []).filter(k => k.prov === code).slice(0, 6);
        appendEntry(`# ${pr.name} (${pr.seats} esc. Les Corts)`, `<p class="tty-line">Comarcas: ${coms.map(k => cmdButton(`comarca ${k.name}`, k.name)).join(' · ')}</p>`);
        renderViewportCvMap(code);
      }
    }
  });
}

function renderViewportValenciaMap(opts = {}) {
  const { mode = 'winner', focusParty = 'PP' } = opts;
  setVisHeader('valencia · 584 secc.', 'map');
  $('#vis-stage').innerHTML = `<div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">València · 584 secciones INE</span></div><div id="vis-val-mount"></div></div>`;
  const b = state.bundle;
  const units = state.valencia.sections.map(s => {
    const pred = b.valencia_sections?.[s.t];
    const sh = pred?.shares || {};
    const ranked = Object.entries(sh).sort((a, b2) => b2[1] - a[1]);
    return { id: s.t, name: `Sección ${s.d}-${s.s}`, sub: `${s.dn} · ${s.t}`, turnout: pred?.turnout ?? 79, shares: sh, winner: pred?.winner || ranked[0]?.[0] || 'PP', margin: pred?.margin ?? 0, socio: s.socio || {} };
  });
  renderAsciiValenciaMap($('#vis-val-mount'), state.valencia, units, {
    mode, focusParty,
    onSelect: (secId) => {
      const u = units.find(x => x.id === secId);
      if (!u) return;
      const top = Object.entries(u.shares).sort((a, b2) => b2[1] - a[1]).slice(0, 4);
      appendEntry(`# ${u.name} (${u.sub})`, `<p class="tty-line">${top.map(([p, v]) => `${partyBadge(p)} <strong>${formatDec(v, 1)}%</strong>`).join(' · ')}</p>`);
    }
  });
}

function renderViewportSeries(parties = ['PP', 'PSOE', 'VOX', 'FA', 'SUMAR', 'SALF']) {
  setVisHeader('series · 2023–2026', 'series');
  const recent = state.polls.polls.slice(0, 6).map(p =>
    `<tr><td class="c-muted">${esc(p.date)}</td><td>${esc(p.firm)}</td><td class="num c-blue">${formatDec(p.v.PP, 1)}</td><td class="num c-red">${formatDec(p.v.PSOE, 1)}</td><td class="num c-green">${formatDec(p.v.VOX, 1)}</td></tr>`
  ).join('');
  $('#vis-stage').innerHTML = `
    <div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Tendencia 2023–2026</span><span class="vis-card-sub">Braille interactivo</span></div><div id="vis-series-mount"></div></div>
    <div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Últimas encuestas</span><span class="vis-card-sub">${state.polls.polls.length} totales</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Fecha</th><th>Casa</th><th class="num">PP</th><th class="num">PSOE</th><th class="num">VOX</th></tr></thead><tbody>${recent}</tbody></table></div></div>
  `;
  if (state.renderMode === 'ascii') renderAsciiBrailleSeries($('#vis-series-mount'), state.bundle.forecast_timeseries, parties);
  else renderForecastSeriesChart($('#vis-series-mount'), state.bundle.forecast_timeseries, parties);
}

function renderViewportMC() {
  const nat = getActiveNationalData();
  setVisHeader(`mc · ${formatInt(nat.iterations)}`, 'mc');
  $('#vis-stage').innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Monte Carlo (${formatInt(nat.iterations)})</span><span class="vis-card-sub">${state.simMethod} · ${formatDec(state.simThreshold, 1)}%</span></div>
      <div id="vis-mc-ppvox"></div>
      <div style="height:8px"></div>
      <div id="vis-mc-pluri"></div>
    </div>
    <div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Hemiciclo p50</span></div><div id="vis-mc-hemi"></div></div>
  `;
  renderAsciiHistogram($('#vis-mc-ppvox'), nat.blocks.pp_vox, { title: 'PP + VOX', color: '#58a6ff', majorityLine: 176, probAbove: nat.probabilities.pp_vox });
  renderAsciiHistogram($('#vis-mc-pluri'), nat.blocks.pluri, { title: 'Plurinacional', color: '#e0484d', majorityLine: 176, probAbove: nat.probabilities.pluri_no_junts });
  renderAsciiHemicycle($('#vis-mc-hemi'), getActiveSeatsMap(), { totalSeats: 350 });
}

function renderViewportShap(partyCode) {
  const items = state.bundle.explainability?.[partyCode] || [];
  const prof = state.bundle.voter_profiles?.[partyCode];
  setVisHeader(`shap · ${partyCode}`, 'shap');
  const pCol = partyColor(partyCode);
  const profBar = (label, val) => {
    const n = Math.round((Math.min(100, val) / 100) * 10);
    return `<div class="profile-ascii-row"><span class="c-soft">${esc(label.padEnd(11, ' '))}</span> <span style="color:${pCol}">${'█'.repeat(n)}</span><span class="c-dim">${'░'.repeat(10 - n)}</span> ${formatDec(val, 1)}%</div>`;
  };
  $('#vis-stage').innerHTML = `
    <div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">SHAP · ${esc(partyLabel(partyCode))}</span><span class="vis-card-sub">36.512 secc. INE</span></div><div id="vis-shap-mount"></div></div>
    ${prof ? `<div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Perfil MRP</span><span class="vis-card-sub">${formatInt(prof.renta_media_hogar)} € · ${formatDec(prof.edad_media, 1)} a</span></div><div class="profile-grid">
      <div class="profile-block"><div class="profile-head">Edad</div>${profBar('18–34', prof.edad.jovenes_18_34)}${profBar('35–64', prof.edad.adultos_35_64)}${profBar('≥ 65', prof.edad.mayores_65)}</div>
      <div class="profile-block"><div class="profile-head">Renta</div>${profBar('Baja', prof.renta.baja)}${profBar('Media', prof.renta.media)}${profBar('Alta', prof.renta.alta)}</div>
      <div class="profile-block"><div class="profile-head">Hábitat</div>${profBar('Rural', prof.habitat.rural)}${profBar('Interm.', prof.habitat.intermedio)}${profBar('Ciudad', prof.habitat.gran_ciudad)}</div>
      <div class="profile-block"><div class="profile-head">Estudios</div>${profBar('Superior', prof.estudios.superiores)}${profBar('Resto', prof.estudios.sin_superiores)}</div>
    </div></div>` : ''}
  `;
  if (state.renderMode === 'ascii') renderAsciiShap($('#vis-shap-mount'), items, partyCode);
  else renderShapChart($('#vis-shap-mount'), items, partyCode);
}

/* ============================================================================
 * COMANDOS PRINCIPALES
 * ========================================================================== */

function cmdScope(raw, args) {
  const t = normStr(args[0] || '');
  if (t === 'cv' || t === 'corts' || t === 'valencia') {
    if (!state.cv) { appendEntry(raw, `<p class="tty-err">Dataset cv_corts.json no cargado.</p>`); return; }
    state.scope = 'cv'; updateChromeState(); cmdForecast(raw);
  } else if (t === 'eu' || t === 'europa' || t === 'europeas') {
    if (!state.eu) { appendEntry(raw, `<p class="tty-err">Dataset eu_parliament.json no cargado.</p>`); return; }
    state.scope = 'eu'; updateChromeState(); cmdForecast(raw);
  } else if (t === 'congreso' || t === 'es' || t === 'espana') {
    state.scope = 'congreso'; updateChromeState(); cmdForecast(raw);
  } else {
    appendEntry(raw, `<p class="tty-line">Ámbito: <strong>${state.scope}</strong> · ${cmdButton('scope congreso')} · ${cmdButton('scope cv')} · ${cmdButton('scope eu')}</p>`);
  }
}

function cmdForecast(raw) {
  if (state.scope === 'cv') { cmdForecastCv(raw); return; }
  if (state.scope === 'eu') { cmdForecastEu(raw); return; }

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
    const tag = shock ? ` <span class="${shock > 0 ? 'c-green' : 'c-red'}">${shock > 0 ? '+' : ''}${formatDec(shock, 1)}</span>` : '';
    return `<tr><td><button type="button" class="party-btn" data-run="shap ${esc(p.party)}">${partyBadge(p.party)}</button>${tag}</td><td class="num">${formatDec(p.vote_mean, 1)}%</td><td class="num c-bold">${s}</td><td><span style="color:${partyColor(p.party)}">${'█'.repeat(filled)}</span><span class="c-dim">${'░'.repeat(BAR_W - filled)}</span></td></tr>`;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>${nat.isSim ? 'SIMULACIÓN · 350 ESC' : 'CONGRESO 350 · BASE 29-N'}</span><span class="tty-sec-meta">ENP ${formatDec(idx.enpSeats, 2)} · LSq ${formatDec(idx.gallagher, 1)}</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">%</th><th class="num">Esc</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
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
    const ci = r.pointSeats === 0 ? `<span class="c-amber">P(≥5%) ${formatDec(r.probEnter, 0)}%</span>` : `<span class="c-muted">[${r.p5}–${r.p95}]</span>`;
    return `<tr><td>${partyBadge(r.party)}</td><td class="num">${formatDec(r.voteMean, 1)}%</td><td class="num c-bold">${r.pointSeats}</td><td class="num ${d23 > 0 ? 'c-green' : (d23 < 0 ? 'c-red' : 'c-muted')}">${d23 > 0 ? '+' : ''}${d23}</td><td class="num">${ci}</td><td class="num c-muted">${r.byProv['03']}</td><td class="num c-muted">${r.byProv['12']}</td><td class="num c-muted">${r.byProv['46']}</td></tr>`;
  }).join('');
  const p = mc.probabilities;
  appendEntry(raw, `
    <div class="tty-sec-head"><span>PREDICCIÓN LES CORTS 2027 · 99 ESC (${formatInt(mc.iterations)} MC)</span><span class="tty-sec-meta">${cv.polls.length} polls · umbral ${formatDec(state.cvThreshold, 1)}%</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">%</th><th class="num">Esc</th><th class="num">vs 23</th><th class="num">IC 90%</th><th class="num">ALC</th><th class="num">CS</th><th class="num">VLC</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="tty-note">P(PP+VOX ≥ 50): <strong class="${p.ppVox >= 50 ? 'c-green' : 'c-amber'}">${formatPct(p.ppVox, 1)}</strong> · P(Izq ≥ 50): <strong>${formatPct(p.izq, 1)}</strong> · P(Podemos ≥ 5%): <strong class="c-amber">${formatPct(p.podemosEnter, 1)}</strong></p>
  `);
  renderViewportCvHemicycle();
}

function cmdForecastEu(raw) {
  const euSt = getLiveEuState();
  const s24 = state.eu.elections['2024E'].seats;
  const maxS = Math.max(1, ...Object.values(euSt.seats));
  const BAR_W = 14;
  const rows = Object.entries(euSt.shares).sort((a, b) => (euSt.seats[b[0]] || 0) - (euSt.seats[a[0]] || 0)).map(([p, sh]) => {
    const s = euSt.seats[p] || 0;
    const d24 = s - (s24[p] || 0);
    const grp = state.eu.eu_groups?.[p]?.group || 'NI';
    const f = Math.round((s / maxS) * BAR_W);
    return `<tr><td>${partyBadge(p)}</td><td class="c-muted">${grp}</td><td class="num">${formatDec(sh, 1)}%</td><td class="num c-bold">${s}</td><td class="num ${d24 > 0 ? 'c-green' : (d24 < 0 ? 'c-red' : 'c-muted')}">${d24 > 0 ? '+' : ''}${d24}</td><td><span style="color:${partyColor(p)}">${'█'.repeat(f)}</span><span class="c-dim">${'░'.repeat(BAR_W - f)}</span></td></tr>`;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>PARLAMENTO EUROPEO · ESPAÑA (61 EURODIPUTADOS)</span><span class="tty-sec-meta">circunscripción única · umbral 0%</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Lista</th><th>Grupo UE</th><th class="num">%</th><th class="num">Esc</th><th class="num">vs 24E</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
  `);
  renderViewportEuHemicycle();
}

/* ============================================================================
 * NUEVOS COMANDOS ANALÍTICOS v4.0: MERGE, FLOW, COMARCA, BRIEF, LAYERS, THEME
 * ========================================================================== */

function cmdMerge(raw, args) {
  if (!args.length) {
    const ex = state.scope === 'cv' ? 'merge COMPROMIS+PODEMOS --retention 0.90' : (state.scope === 'eu' ? 'merge SUMAR+PODEMOS --retention 0.92' : 'merge FA+PODEMOS --retention 0.90');
    appendEntry(raw, `<p class="tty-line">Uso: <span class="c-cyan">merge P1+P2 [--retention 0.90]</span> · ej. ${cmdButton(ex)}</p>`);
    return;
  }

  let retention = 0.92;
  const partyTokens = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--retention' && args[i + 1]) {
      const r = parseFloat(args[++i].replace(',', '.'));
      if (!Number.isNaN(r)) retention = Math.max(0.5, Math.min(1.15, r > 1.5 ? r / 100 : r));
    } else {
      partyTokens.push(...args[i].split('+'));
    }
  }
  const members = [...new Set(partyTokens.map(x => x.trim().toUpperCase()).filter(Boolean))];
  if (members.length < 2 || members.some(m => !PARTIES[m])) {
    appendEntry(raw, `<p class="tty-err">Indica al menos 2 partidos válidos separados por '+' (ej. COMPROMIS+PODEMOS).</p>`);
    return;
  }

  const mergedKey = members[0];
  const mergedLabel = members.join('+');

  if (state.scope === 'cv') {
    const base = getLiveCvState();
    const provVotesM = {};
    for (const c of Object.keys(CV_CORTS_SEATS)) {
      provVotesM[c] = { ...base.provVotes[c] };
      let sumV = 0;
      for (const m of members) { sumV += provVotesM[c][m] || 0; delete provVotesM[c][m]; }
      provVotesM[c][mergedKey] = sumV * retention;
    }
    const allocM = allocateLesCorts(provVotesM, base.provValid, { thresholdPct: state.cvThreshold });
    const oldSum = members.reduce((a, m) => a + (base.seats[m] || 0), 0);
    const newSeats = allocM.totals[mergedKey] || 0;
    const gain = newSeats - oldSum;
    const oldPpVox = (base.seats.PP || 0) + (base.seats.VOX || 0);
    const newPpVox = (allocM.totals.PP || 0) + (allocM.totals.VOX || 0);

    const rows = Object.entries(allocM.totals).sort((a, b) => b[1] - a[1]).map(([p, s]) => {
      const prev = p === mergedKey ? oldSum : (base.seats[p] || 0);
      const d = s - prev;
      return `<tr><td>${p === mergedKey ? `<span class="c-bold">${esc(mergedLabel)}</span>` : partyBadge(p)}</td><td class="num c-muted">${prev}</td><td class="num c-bold">${s}</td><td class="num ${d > 0 ? 'c-green' : (d < 0 ? 'c-red' : 'c-muted')}">${d > 0 ? '+' : ''}${d}</td></tr>`;
    }).join('');

    appendEntry(raw, `
      <div class="tty-sec-head"><span>CONFLUENCIA LES CORTS · ${esc(mergedLabel)} (retención ${Math.round(retention * 100)}%)</span><span class="${gain > 0 ? 'c-green' : 'c-amber'}">${gain >= 0 ? '+' : ''}${gain} escaños</span></div>
      <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Candidatura</th><th class="num">Separados</th><th class="num">Unidos</th><th class="num">Δ</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="tty-note">Bloque PP+VOX pasa de <strong>${oldPpVox}</strong> a <strong>${newPpVox}</strong> (mayoría 50).</p>
    `);
    setVisHeader(`merge · ${mergedLabel}`);
    $('#vis-stage').innerHTML = `<div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Les Corts con ${esc(mergedLabel)} (${Math.round(retention * 100)}%)</span><span class="vis-card-sub">${gain >= 0 ? '+' : ''}${gain} esc</span></div><div id="vis-merge-hemi"></div></div>`;
    renderAsciiHemicycle($('#vis-merge-hemi'), allocM.totals, { totalSeats: 99, highlightSet: new Set([mergedKey]) });
    return;
  }

  if (state.scope === 'eu') {
    const base = getLiveEuState();
    const shM = { ...base.shares };
    let sSum = 0;
    for (const m of members) { sSum += shM[m] || 0; delete shM[m]; }
    shM[mergedKey] = sSum * retention;
    const allocM = allocateDistrict(shM, 61, { method: 'dhondt', threshold: 0, validTotal: 100 });
    const oldSum = members.reduce((a, m) => a + (base.seats[m] || 0), 0);
    const gain = (allocM[mergedKey] || 0) - oldSum;
    appendEntry(raw, `<div class="tty-sec-head"><span>CONFLUENCIA EUROPARL · ${esc(mergedLabel)} (${Math.round(retention * 100)}%)</span><span class="${gain > 0 ? 'c-green' : 'c-amber'}">${gain >= 0 ? '+' : ''}${gain} esc</span></div><p class="tty-line">Separados: <strong>${oldSum}</strong> → Unidos: <strong>${allocM[mergedKey] || 0}</strong> de 61 eurodiputados.</p>`);
    setVisHeader(`merge · ${mergedLabel}`);
    $('#vis-stage').innerHTML = `<div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Europarl 61 con ${esc(mergedLabel)}</span></div><div id="vis-merge-hemi"></div></div>`;
    renderAsciiHemicycle($('#vis-merge-hemi'), allocM, { totalSeats: 61, highlightSet: new Set([mergedKey]) });
    return;
  }

  // Congreso: recalcular D'Hondt sobre las 52 provincias fusionando votos
  const live = getLiveCongresoProvinces();
  const baseTot = {}, mergedTot = {};
  for (const pr of state.elections.provinces) {
    const ld = live[pr.code];
    for (const [p, s] of Object.entries(ld.seats)) baseTot[p] = (baseTot[p] || 0) + s;
    const vM = { ...ld.votesEst };
    let sumV = 0;
    for (const m of members) { sumV += vM[m] || 0; delete vM[m]; }
    vM[mergedKey] = sumV * retention;
    const allocM = allocateDistrict(vM, pr.seats, { method: state.simMethod, threshold: state.simThreshold, validTotal: ld.validTotal });
    for (const [p, s] of Object.entries(allocM)) mergedTot[p] = (mergedTot[p] || 0) + s;
  }

  const oldSum = members.reduce((a, m) => a + (baseTot[m] || 0), 0);
  const newSeats = mergedTot[mergedKey] || 0;
  const gain = newSeats - oldSum;
  const rows = Object.entries(mergedTot).sort((a, b) => b[1] - a[1]).map(([p, s]) => {
    const prev = p === mergedKey ? oldSum : (baseTot[p] || 0);
    const d = s - prev;
    return `<tr><td>${p === mergedKey ? `<span class="c-bold">${esc(mergedLabel)}</span>` : partyBadge(p)}</td><td class="num c-muted">${prev}</td><td class="num c-bold">${s}</td><td class="num ${d > 0 ? 'c-green' : (d < 0 ? 'c-red' : 'c-muted')}">${d > 0 ? '+' : ''}${d}</td></tr>`;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>CONFLUENCIA CONGRESO · ${esc(mergedLabel)} (retención ${Math.round(retention * 100)}%)</span><span class="${gain > 0 ? 'c-green' : 'c-amber'}">${gain >= 0 ? '+' : ''}${gain} escaños</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Candidatura</th><th class="num">Separados</th><th class="num">Unidos</th><th class="num">Δ</th></tr></thead><tbody>${rows}</tbody></table></div>
  `);
  setVisHeader(`merge · ${mergedLabel}`);
  $('#vis-stage').innerHTML = `<div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Congreso 350 con ${esc(mergedLabel)} (${Math.round(retention * 100)}%)</span><span class="vis-card-sub">${gain >= 0 ? '+' : ''}${gain} esc</span></div><div id="vis-merge-hemi"></div></div>`;
  renderAsciiHemicycle($('#vis-merge-hemi'), mergedTot, { totalSeats: 350, highlightSet: new Set([mergedKey]) });
}

async function cmdFlow(raw, args) {
  // Modo transferencia directa: `flow PP->VOX 15%`
  if (args.length >= 2 && args[0].includes('->')) {
    const [fromP, toP] = args[0].split('->').map(x => x.trim().toUpperCase());
    const pct = parseFloat(args[1].replace('%', '').replace(',', '.'));
    if (!PARTIES[fromP] || !PARTIES[toP] || Number.isNaN(pct) || pct <= 0 || pct > 80) {
      appendEntry(raw, `<p class="tty-err">Uso: <span class="c-cyan">flow PP-&gt;VOX 15%</span></p>`);
      return;
    }
    const baseShares = state.scope === 'cv'
      ? getLiveCvState().means
      : (state.scope === 'eu' ? getLiveEuState().shares : Object.fromEntries(state.bundle.national.parties.map(p => [p.party, p.vote_mean])));
    const srcVal = baseShares[fromP] || 0;
    const moved = +(srcVal * (pct / 100)).toFixed(2);
    appendEntry(raw, `<p class="c-cyan">Transfiriendo ${pct}% de ${fromP} (${formatDec(moved, 2)} pp) → ${toP}...</p>`);
    await cmdSwing(`swing ${fromP} -${moved} ${toP} +${moved}`, [fromP, String(-moved), toP, String(moved)]);
    return;
  }

  // Modo matriz ecológica real 19-N -> 23-J sobre las 52 provincias
  const e19 = state.elections.elections['2019N'];
  const e23 = state.elections.elections['2023J'];
  const fromLabels = ['PP', 'PSOE', 'VOX', 'UP', 'CS'];
  const toLabels = ['PP', 'PSOE', 'VOX', 'SUMAR', 'OTROS'];

  const totalFrom = fromLabels.map(() => 0);
  const totalTo = toLabels.map(() => 0);
  const units = state.elections.provinces.map(pr => {
    const r19 = e19[pr.code] || { val: 1, v: {} };
    const r23 = e23[pr.code] || { val: 1, v: {} };
    const from = fromLabels.map((p, i) => {
      const v = r19.v[p] || 0;
      totalFrom[i] += v;
      return v / Math.max(1, r19.val);
    });
    let sumMain = 0;
    const to = toLabels.map((p, j) => {
      if (j < 4) {
        const v = r23.v[p] || 0;
        totalTo[j] += v;
        sumMain += v;
        return v / Math.max(1, r23.val);
      }
      const rem = Math.max(0, (r23.val || 0) - sumMain);
      totalTo[j] += rem;
      return rem / Math.max(1, r23.val);
    });
    return { from, to, w: r23.val || 1 };
  });

  const est = estimateEcologicalTransfers(units, fromLabels, toLabels, totalFrom, totalTo, { PP: 'PP', PSOE: 'PSOE', VOX: 'VOX', UP: 'SUMAR' });
  const getPct = (fIdx, tIdx) => est.rowPctMatrix?.[fIdx]?.[tIdx] || 0;

  const rows = fromLabels.map((f, fi) => `
    <tr>
      <td>${partyBadge(f)}</td>
      ${toLabels.map((_, ti) => {
        const v = getPct(fi, ti);
        return `<td class="num ${v >= 50 ? 'c-bold c-green' : (v >= 15 ? 'c-amber' : 'c-muted')}">${formatDec(v, 1)}%</td>`;
      }).join('')}
    </tr>
  `).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>TRANSFERENCIAS ECOLÓGICAS · 19-N → 23-J (52 PROV.)</span><span class="tty-sec-meta">simular: ${cmdButton('flow PP->VOX 15%')}</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Origen 19-N</th>${toLabels.map(t => `<th class="num">${t}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>
  `);
  setVisHeader('flow · 19N→23J');
  $('#vis-stage').innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Retención y trasvases (19-N → 23-J)</span><span class="vis-card-sub">inferencia ecológica</span></div>
      ${renderAsciiBarMeter([
        { label: 'PP → PP', val: getPct(0, 0), max: 100, color: partyColor('PP'), text: `${formatDec(getPct(0, 0), 1)}%` },
        { label: 'PSOE → PSOE', val: getPct(1, 1), max: 100, color: partyColor('PSOE'), text: `${formatDec(getPct(1, 1), 1)}%` },
        { label: 'VOX → VOX', val: getPct(2, 2), max: 100, color: partyColor('VOX'), text: `${formatDec(getPct(2, 2), 1)}%` },
        { label: 'UP → SUMAR', val: getPct(3, 3), max: 100, color: partyColor('SUMAR'), text: `${formatDec(getPct(3, 3), 1)}%` },
        { label: 'CS → PP', val: getPct(4, 0), max: 100, color: partyColor('CS'), text: `${formatDec(getPct(4, 0), 1)}%` }
      ])}
    </div>
  `;
}

function cmdComarca(raw, args) {
  if (!state.cv?.comarcas?.length) { appendEntry(raw, `<p class="tty-err">Índice de comarcas CV no disponible.</p>`); return; }
  const q = normStr(args.join(' '));
  if (!q) {
    const rows = state.cv.comarcas.slice(0, 12).map(k => {
      const top = Object.entries(k.v).sort((a, b) => b[1] - a[1])[0];
      return `<tr><td>${cmdButton(`comarca ${k.name}`, k.name)}</td><td class="num c-muted">${k.n_mun}</td><td class="num">${formatInt(k.cens)}</td><td>${top ? partyBadge(top[0]) : '—'}</td></tr>`;
    }).join('');
    appendEntry(raw, `<div class="tty-sec-head"><span>33 COMARCAS CV (ARGOS GVA)</span><span class="tty-sec-meta">choque: swing --comarca "horta sud" PP -6</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Comarca</th><th class="num">Mun</th><th class="num">Censo</th><th>1º (23)</th></tr></thead><tbody>${rows}</tbody></table></div>`);
    renderViewportCvMap();
    return;
  }

  const hit = state.cv.comarcas.find(k => normStr(k.name) === q) || state.cv.comarcas.find(k => normStr(k.name).includes(q));
  if (!hit) { appendEntry(raw, `<p class="tty-err">Comarca no encontrada: "${esc(args.join(' '))}".</p>`); return; }

  const rows = Object.entries(hit.v).slice(0, 6).map(([p, v]) => `<tr><td>${partyBadge(p)}</td><td class="num c-bold">${formatDec((v / Math.max(1, hit.val)) * 100, 1)}%</td><td class="num c-muted">${formatInt(v)}</td></tr>`).join('');
  appendEntry(raw, `
    <div class="tty-sec-head"><span>COMARCA · ${esc(hit.name.toUpperCase())}</span><span class="tty-sec-meta">${hit.n_mun} municipios · censo ${formatInt(hit.cens)}</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">% (2023)</th><th class="num">Votos</th></tr></thead><tbody>${rows}</tbody></table></div>
  `);
  renderViewportCvMap(hit.prov);
}

function cmdLayers(raw) {
  const l = state.layers;
  const sepe = l?.sepe;
  const mitma = l?.mitma;
  const cis = l?.cis;
  const rows = [
    ['INE Secciones (ADRH+Censo 21)', 'ACTIVA', '36.512 secciones · 21 variables', 'c-green'],
    ['SEPE Paro Municipal', sepe?.active ? 'ACTIVA' : 'PENDIENTE', sepe?.active ? `${formatInt(sepe.n_municipalities)} mun · mes ${sepe.month} (${formatInt(sepe.total_unemployed)} parados)` : 'scripts/ingest_sepe_mitma.py --fetch-sepe', sepe?.active ? 'c-green' : 'c-amber'],
    ['MIVAU Alquiler €/m²', mitma?.active ? 'ACTIVA' : 'PENDIENTE', mitma?.active ? `${formatInt(mitma.n_municipalities)} mun` : 'scripts/ingest_sepe_mitma.py --mitma-src <csv>', mitma?.active ? 'c-green' : 'c-amber'],
    ['CIS Microdatos MRP', cis?.active ? 'INDIVIDUAL' : 'ECOLÓGICO', cis?.active ? `${cis.n_files} barómetros` : 'engine/data/raw/cis/ (scripts/ingest_cis_microdata.py)', cis?.active ? 'c-green' : 'c-amber']
  ];
  appendEntry(raw, `
    <div class="tty-sec-head"><span>CAPAS DE DATOS REALES · ESCRUTINIO v4.0</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Capa</th><th>Estado</th><th>Detalle</th></tr></thead><tbody>${rows.map(([a, b, c, cls]) => `<tr><td>${a}</td><td class="${cls} c-bold">${b}</td><td class="c-muted">${c}</td></tr>`).join('')}</tbody></table></div>
  `);
}

function cmdBrief(raw) {
  const dateStr = new Date().toISOString().slice(0, 10);
  let md = `# Nota Ejecutiva ESCRUTINIO // TTY (${dateStr})\n\n`;
  if (state.scope === 'cv') {
    const mc = state.cvMcResult || runCvMonteCarlo(3000);
    md += `## Les Corts Valencianes · Predicción 2027 (99 escaños, umbral ${state.cvThreshold}%)\n\n`;
    md += `| Partido | Voto % | Escaños | IC 90% | Alacant | Castelló | València |\n|---|---:|---:|---:|---:|---:|---:|\n`;
    for (const r of mc.partySummaries) {
      md += `| ${r.party} | ${r.voteMean.toFixed(1)}% | **${r.pointSeats}** | [${r.p5}–${r.p95}] | ${r.byProv['03']} | ${r.byProv['12']} | ${r.byProv['46']} |\n`;
    }
    md += `\n- **P(PP+VOX ≥ 50):** ${mc.probabilities.ppVox.toFixed(1)}%\n- **P(Izquierda ≥ 50):** ${mc.probabilities.izq.toFixed(1)}%\n- **P(Podemos ≥ 5%):** ${mc.probabilities.podemosEnter.toFixed(1)}%\n`;
  } else if (state.scope === 'eu') {
    const eu = getLiveEuState();
    md += `## Parlamento Europeo · España (61 escaños, circunscripción única)\n\n| Lista | Grupo UE | Voto % | Escaños |\n|---|---|---:|---:|\n`;
    for (const [p, s] of Object.entries(eu.seats).sort((a, b) => b[1] - a[1])) {
      md += `| ${p} | ${state.eu.eu_groups?.[p]?.group || 'NI'} | ${eu.shares[p].toFixed(1)}% | **${s}** |\n`;
    }
  } else {
    const nat = getActiveNationalData();
    const seats = getActiveSeatsMap();
    const marg = getTopMarginalsCongreso(5);
    md += `## Congreso de los Diputados · 350 escaños (${nat.isSim ? 'Escenario simulado' : 'Base 29-N 2026'})\n\n`;
    md += `| Partido | Voto % | Escaños | IC 90% |\n|---|---:|---:|---:|\n`;
    for (const p of nat.parties.filter(x => (seats[x.party] || 0) > 0)) {
      md += `| ${p.party} | ${p.vote_mean.toFixed(1)}% | **${seats[p.party]}** | [${p.seats_p5}–${p.seats_p95}] |\n`;
    }
    md += `\n- **PP + VOX:** ${nat.blocks.pp_vox.p50} esc. · P(≥176) **${nat.probabilities.pp_vox.toFixed(1)}%**\n`;
    md += `- **Plurinacional:** ${nat.blocks.pluri.p50} esc. · P(≥176) **${nat.probabilities.pluri_no_junts.toFixed(1)}%**\n\n### Top 5 escaños marginales (D'Hondt)\n`;
    for (const { prov, m } of marg) md += `- **${prov.name}**: ${m.winner} → ${m.challenger} a **+${m.ppNeeded.toFixed(2)} pp** (${Math.round(m.votesNeeded).toLocaleString('es-ES')} votos)\n`;
  }

  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `escrutinio_brief_${state.scope}_${dateStr}.md`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  appendEntry(raw, `<p class="tty-ok">Nota ejecutiva exportada: <strong>escrutinio_brief_${state.scope}_${dateStr}.md</strong> (${blob.size} bytes).</p>`);
}

function cmdTheme(raw, args) {
  const t = normStr(args[0] || '');
  if (THEMES.includes(t)) {
    setTheme(t);
    appendEntry(raw, `<p class="tty-ok">Tema aplicado: <strong>${t}</strong>.</p>`);
  } else {
    appendEntry(raw, `<p class="tty-line">Tema actual: <strong>${state.theme}</strong> · elige: ${THEMES.map(x => cmdButton(`theme ${x}`, x)).join(' · ')}</p>`);
  }
}

/* ============================================================================
 * RESTO DE COMANDOS (MARGINAL, UMBRAL5, MUN, MAP, PROV, SWING, MC, PACT...)
 * ========================================================================== */

function cmdMarginal(raw, args) {
  if (state.scope === 'eu') {
    const eu = getLiveEuState();
    const m = computeDistrictLastSeatMargin(eu.shares, 61, { thresholdPct: 0, validTotal: 100 });
    appendEntry(raw, `<div class="tty-sec-head"><span>ÚLTIMO ESCAÑO (#61) · PARLAMENTO EUROPEO</span></div><p class="tty-line">Retiene ${partyBadge(m.winner)} · aspira ${partyBadge(m.challenger)} a <strong class="c-amber">+${formatDec(m.ppNeeded, 2)} pp</strong>.</p>`);
    return;
  }

  if (state.scope === 'cv') {
    const st = getLiveCvState();
    const list = state.cv.provinces.map(pr => {
      const filtered = {};
      for (const p of st.eligible) if (st.provVotes[pr.code][p] > 0) filtered[p] = st.provVotes[pr.code][p];
      return { prov: pr, m: computeDistrictLastSeatMargin(filtered, pr.seats, { thresholdPct: 0, validTotal: st.provValid[pr.code] }) };
    }).filter(x => x.m).sort((a, b) => a.m.votesNeeded - b.m.votesNeeded);

    const rows = list.map(x => `<tr><td>${esc(x.prov.name.split('/')[0])}</td><td class="num">${x.prov.seats}</td><td>${partyBadge(x.m.winner)}→${partyBadge(x.m.challenger)}</td><td class="num c-amber">${formatInt(x.m.votesNeeded)}</td><td class="num">+${formatDec(x.m.ppNeeded, 2)} pp</td></tr>`).join('');
    appendEntry(raw, `<div class="tty-sec-head"><span>ÚLTIMO ESCAÑO · LES CORTS</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Prov</th><th class="num">Esc</th><th>Disputa</th><th class="num">Votos</th><th class="num">Δ pp</th></tr></thead><tbody>${rows}</tbody></table></div>`);
    setVisHeader('marginal · les-corts', 'marg');
    $('#vis-stage').innerHTML = `<div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Coste último escaño (votos)</span></div>${renderAsciiBarMeter(list.map(x => ({ label: x.prov.name.split('/')[0], val: x.m.votesNeeded, max: Math.max(...list.map(y => y.m.votesNeeded)) * 1.1, color: partyColor(x.m.challenger), text: `${formatInt(x.m.votesNeeded)} v` })))}</div>`;
    return;
  }

  const live = getLiveCongresoProvinces();
  const sortByVotes = args.includes('--votes');
  const results = [];
  for (const pr of state.elections.provinces) {
    const ld = live[pr.code];
    const m = computeDistrictLastSeatMargin(ld.votesEst, pr.seats, { thresholdPct: state.simThreshold, validTotal: ld.validTotal });
    if (m) results.push({ prov: pr, m });
  }
  results.sort((a, b) => sortByVotes ? (a.m.votesNeeded - b.m.votesNeeded) : (a.m.ppNeeded - b.m.ppNeeded));
  const top = results.slice(0, 12);

  const rows = top.map(({ prov, m }) => `<tr><td>${cmdButton(`prov ${prov.name}`, prov.name)}</td><td class="num">${prov.seats}</td><td>${partyBadge(m.winner)}→${partyBadge(m.challenger)}</td><td class="num c-amber">${formatInt(m.votesNeeded)}</td><td class="num">+${formatDec(m.ppNeeded, 2)} pp</td></tr>`).join('');
  appendEntry(raw, `
    <div class="tty-sec-head"><span>ÚLTIMO ESCAÑO · TOP 12 DE 52 PROV.</span><span class="tty-sec-meta">${sortByVotes ? 'votos' : 'pp'}</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Provincia</th><th class="num">Esc</th><th>Disputa</th><th class="num">Votos</th><th class="num">Δ pp</th></tr></thead><tbody>${rows}</tbody></table></div>
  `);

  setVisHeader('marginal · 52-prov', 'marg');
  const maxPp = Math.max(1, ...top.map(x => x.m.ppNeeded));
  $('#vis-stage').innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Escaños más baratos (Δ pp)</span></div>
      ${renderAsciiBarMeter(top.slice(0, 8).map(x => ({ label: x.prov.name.split('/')[0], val: x.m.ppNeeded, max: maxPp * 1.05, color: partyColor(x.m.challenger), text: `+${formatDec(x.m.ppNeeded, 2)}pp (${x.m.winner}→${x.m.challenger})` })))}
    </div>
    <div class="vis-card">
      <div class="vis-card-head"><span class="vis-card-title">Foco #1: ${esc(top[0].prov.name)}</span></div>
      <div id="vis-marg-map"></div>
    </div>
  `;
  renderAsciiSpainMap($('#vis-marg-map'), state.topo, buildSpainMapUnits(), { mode: 'winner', selectedId: top[0].prov.code, onSelect: (c) => { const pr = state.elections.provinces.find(x => x.code === c); if (pr) executeCommand(`prov ${pr.name}`); } });
}

function cmdUmbral5(raw, args) {
  if (!state.cv) { appendEntry(raw, `<p class="tty-err">Dataset cv_corts.json no disponible.</p>`); return; }
  const code = (args[0] || 'PODEMOS').toUpperCase();
  if (!PARTIES[code]) { appendEntry(raw, `<p class="tty-err">Partido inválido: ${esc(code)}.</p>`); return; }

  const steps = [3.0, 3.6, 4.2, 4.6, 4.9, 5.0, 5.2, 5.6, 6.0, 6.5, 7.0];
  let seatsAt50 = null;
  const points = steps.map(pct => {
    const st = getLiveCvState({ __abs: { [code]: pct }, __locked: code });
    if (pct === 5.0) seatsAt50 = st.seats;
    const seats = st.seats[code] || 0;
    return { pct, seats, ppVox: (st.seats.PP || 0) + (st.seats.VOX || 0), leftBlock: (st.seats.PSOE || 0) + (st.seats.COMPROMIS || 0) + (st.seats.PODEMOS || 0) };
  });

  const at49 = points.find(p => p.pct === 4.9), at50 = points.find(p => p.pct === 5.0);
  appendEntry(raw, `
    <div class="tty-sec-head"><span>UMBRAL 5 % AUTONÓMICO · ${esc(partyLabel(code).toUpperCase())}</span><span class="tty-sec-meta">4,9%→5,0%: <strong class="c-amber">+${at50.seats - at49.seats} esc</strong></span></div>
    <p class="tty-line">4,9 % → <strong>${at49.seats}</strong> esc. (PP+VOX ${at49.ppVox} · Izq ${at49.leftBlock}) | 5,0 % → <strong>${at50.seats}</strong> esc. (PP+VOX ${at50.ppVox} · Izq ${at50.leftBlock}).</p>
  `);

  setVisHeader(`umbral5 · ${code}`, 'umbral5');
  $('#vis-stage').innerHTML = `
    <div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Acantilado 5 % · ${esc(partyLabel(code))}</span></div><div id="vis-u5-mount"></div></div>
    <div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Hemiciclo si ${esc(code)} alcanza 5,0 %</span><span class="vis-card-sub">99 esc.</span></div><div id="vis-u5-hemi"></div></div>
  `;
  renderAsciiThresholdCurve($('#vis-u5-mount'), points, code);
  if (seatsAt50) renderAsciiHemicycle($('#vis-u5-hemi'), seatsAt50, { totalSeats: 99, highlightSet: new Set([code]) });
}

function cmdMun(raw, args) {
  if (!state.cv) { appendEntry(raw, `<p class="tty-err">Dataset CV no cargado.</p>`); return; }
  const q = normStr(args.join(' '));
  if (!q) {
    const top = [...state.cv.municipalities].sort((a, b) => b.e23.cens - a.e23.cens).slice(0, 8);
    appendEntry(raw, `<div class="tty-sec-head"><span>542 MUNICIPIOS CV</span></div><p class="tty-line">${top.map(m => cmdButton(`mun ${m.n}`, m.n)).join(' · ')}</p>`);
    return;
  }
  const muns = state.cv.municipalities;
  const match = muns.find(m => m.c === q.padStart(5, '0')) || muns.find(m => normStr(m.n) === q) || muns.find(m => normStr(m.n).startsWith(q)) || muns.find(m => normStr(m.n).includes(q));
  if (!match) { appendEntry(raw, `<p class="tty-err">Municipio no encontrado: "${esc(args.join(' '))}".</p>`); return; }

  const cvSt = getLiveCvState(), reg23 = state.cv.elections['2023'].regional_shares;
  const rows = Object.entries(match.e23.v).map(([p, v23]) => {
    const sh23 = (v23 / Math.max(1, match.e23.val)) * 100;
    const sh19 = match.e19 ? ((match.e19.v[p] || 0) / Math.max(1, match.e19.val)) * 100 : null;
    const proj = Math.min(85, sh23 * ((reg23[p] > 0.2 && cvSt.means[p] != null) ? cvSt.means[p] / reg23[p] : 1));
    return `<tr><td>${partyBadge(p)}</td><td class="num c-muted">${sh19 != null ? formatDec(sh19, 1) + '%' : '—'}</td><td class="num">${formatDec(sh23, 1)}%</td><td class="num c-muted">${formatInt(v23)}</td><td class="num c-bold">${formatDec(proj, 1)}%</td></tr>`;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>${esc(match.n.toUpperCase())} (${match.c}) · ${esc(match.k)}</span><span class="tty-sec-meta">censo ${formatInt(match.e23.cens)}</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">2019</th><th class="num">2023</th><th class="num">Votos 23</th><th class="num">Proy. 27</th></tr></thead><tbody>${rows}</tbody></table></div>
  `);
}

function cmdMap(raw, args) {
  const a0 = normStr(args[0] || '');
  const a1 = (args[1] || '').toUpperCase();
  if (a0 === 'valencia' || a0 === 'vlc') {
    appendEntry(raw, `<p class="c-muted">València (584 secciones INE) en viewport.</p>`);
    renderViewportValenciaMap({ mode: PARTY_CODES.includes(a1) ? 'party' : 'winner', focusParty: PARTY_CODES.includes(a1) ? a1 : 'PP' });
    return;
  }
  if ((state.scope === 'cv' && !a0) || a0 === 'cv') {
    appendEntry(raw, `<p class="c-muted">Mapa Comunitat Valenciana (Alacant 35 · Castelló 24 · València 40) en viewport.</p>`);
    renderViewportCvMap();
    return;
  }

  let mode = 'winner', focusParty = 'PP';
  if (a0 === 'diff' || a0 === 'vuelcos') mode = 'diff';
  else if (a0 === 'uncertainty' || a0 === 'riesgo') mode = 'uncertainty';
  else if (a0 === 'party' && PARTY_CODES.includes(a1)) { mode = 'party'; focusParty = a1; }
  else if (PARTY_CODES.includes((args[0] || '').toUpperCase())) { mode = 'party'; focusParty = args[0].toUpperCase(); }

  const units = buildSpainMapUnits();
  const flips = units.filter(u => u.flipped);
  const closest = (mode === 'diff' && flips.length ? flips : [...units].sort((a, b) => a.margin - b.margin)).slice(0, 6);
  const rows = closest.map(u => `<tr><td>${cmdButton(`prov ${u.name}`, u.name)}</td><td class="num">${u.seatsTotal}</td><td>${partyBadge(u.winner)}${u.flipped ? ` <span class="c-amber">←${u.baseWinner}</span>` : ''}</td><td class="num c-amber">+${formatDec(u.margin, 1)} pp</td></tr>`).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>MAPA 52 PROV. · ${mode.toUpperCase()}</span><span class="tty-sec-meta">${flips.length ? `${flips.length} vuelco(s)` : '66×54'}</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>${mode === 'diff' && flips.length ? 'Vuelcos' : 'Más reñidas'}</th><th class="num">Esc</th><th>1º</th><th class="num">Margen</th></tr></thead><tbody>${rows}</tbody></table></div>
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

  const rows = units.slice(0, 15).map(u => `<tr><td>${cmdButton(`prov ${u.name}`, u.name)}</td><td class="c-muted">${esc(u.sub.split('·')[0].trim())}</td><td class="num c-bold">${u.seatsTotal}</td><td>${partyBadge(u.winner)}</td><td class="num">+${formatDec(u.margin, 1)} pp</td><td class="num c-muted">${formatInt(u.socio.renta_hh)} €</td></tr>`).join('');
  appendEntry(raw, `<div class="tty-sec-head"><span>PROVINCIAS (${units.length} · orden ${sortBy})</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Provincia</th><th>CCAA</th><th class="num">Esc</th><th>1º</th><th class="num">Margen</th><th class="num">Renta</th></tr></thead><tbody>${rows}</tbody></table></div>`);
}

function findProvince(query) {
  const q = normStr(query); if (!q) return null;
  const provs = state.elections.provinces;
  const aliases = { barna: '08', bcn: '08', mad: '28', vlc: '46', alc: '03', cs: '12', vizcaya: '48', guipuzcoa: '20', alava: '01', gerona: '17', lerida: '25', orense: '32', 'la coruna': '15', baleares: '07', tenerife: '38', 'gran canaria': '35' };
  if (aliases[q]) return provs.find(p => p.code === aliases[q]);
  return provs.find(p => p.code === q.padStart(2, '0')) || provs.find(p => normStr(p.name) === q) || provs.find(p => normStr(p.name).includes(q)) || null;
}

function cmdProv(raw, args) {
  const query = args.join(' ').trim();
  if (!query) { appendEntry(raw, `<p class="tty-line">Uso: <span class="c-cyan">prov madrid</span></p>`); return; }
  const prov = findProvince(query);
  if (!prov) { appendEntry(raw, `<p class="tty-err">Provincia no encontrada: "${esc(query)}".</p>`); return; }

  const live = getLiveCongresoProvinces()[prov.code];
  const ranked = Object.entries(live.shares).sort((a, b) => b[1] - a[1]);
  const marginInfo = computeDistrictLastSeatMargin(live.votesEst, prov.seats, { thresholdPct: state.simThreshold, validTotal: live.validTotal });
  const sepeParo = state.layers?.sepe?.by_prov?.[prov.code];

  const rows = ranked.map(([p, sh]) => {
    const s = live.seats[p] || 0;
    const dS = s - (live.baseSeats[p]?.p50 ?? s);
    return `<tr><td>${partyBadge(p)}</td><td class="num">${formatDec(sh, 1)}%</td><td class="num c-bold">${s}</td>${hasActiveScenario() ? `<td class="num ${dS > 0 ? 'c-green' : (dS < 0 ? 'c-red' : 'c-muted')}">${dS > 0 ? '+' : ''}${dS}</td>` : `<td class="num c-muted">[${live.baseSeats[p]?.p5 ?? 0}–${live.baseSeats[p]?.p95 ?? 0}]</td>`}</tr>`;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>${prov.code} · ${esc(prov.name.toUpperCase())} (${prov.seats} ESC.)</span><span class="tty-sec-meta">renta ${formatInt(prov.socio?.renta_hh)} €${sepeParo ? ` · paro SEPE ${formatInt(sepeParo)}` : ''}</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">%</th><th class="num">Esc</th><th class="num">${hasActiveScenario() ? 'Δ' : 'IC90'}</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${marginInfo ? `<p class="tty-note">Escaño #${prov.seats}: ${partyBadge(marginInfo.winner)} → ${partyBadge(marginInfo.challenger)} a <strong class="c-amber">${formatInt(marginInfo.votesNeeded)} v (+${formatDec(marginInfo.ppNeeded, 2)} pp)</strong></p>` : ''}
  `);
  renderViewportSpainMap({ mode: 'winner', selectedId: prov.code, provDetailHtml: `<div class="vis-card-head"><span class="vis-card-title">${esc(prov.name)} · ${prov.seats} esc.</span></div><div class="tty-table-wrap"><table class="tty-table"><tbody>${rows}</tbody></table></div>` });
}

async function cmdSwing(raw, args) {
  if (!args.length) { appendEntry(raw, `<p class="tty-line">Uso: <span class="c-cyan">swing PP +2 PSOE -1.5</span> · en CV: <span class="c-cyan">swing --comarca "horta sud" PP -6</span></p>`); return; }

  // Choque por comarca en Les Corts CV: `swing --comarca "horta sud" PP -6`
  if (state.scope === 'cv' && args[0] === '--comarca') {
    const m = raw.match(/--comarca\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s+(\S+)\s+([+-]?\d+(?:[.,]\d+)?)/i);
    if (!m) { appendEntry(raw, `<p class="tty-err">Uso: <span class="c-cyan">swing --comarca "horta sud" PP -6</span></p>`); return; }
    const cname = normStr(m[1] || m[2] || m[3]);
    const party = m[4].toUpperCase();
    const delta = parseFloat(m[5].replace(',', '.'));
    const hit = (state.cv?.comarcas || []).find(k => normStr(k.name).includes(cname));
    if (!hit || !PARTIES[party] || Number.isNaN(delta)) { appendEntry(raw, `<p class="tty-err">Comarca o partido no reconocido.</p>`); return; }
    state.cvComarcaShocks.push({ comarca: hit.name, prov: hit.prov, party, delta, comarcaVal: hit.val });
    updateChromeState();
    appendEntry(raw, `<p class="c-amber">Choque territorial aplicado en <strong>${esc(hit.name)}</strong> (${formatInt(hit.val)} votos): ${partyBadge(party)} ${formatSigned(delta, 1)}.</p>`);
    cmdForecastCv('forecast');
    return;
  }

  if (state.scope === 'cv') {
    if (normStr(args[0]) === 'reset') { state.cvSwings = {}; state.cvComarcaShocks = []; }
    else {
      for (let i = 0; i < args.length; i += 2) {
        const p = (args[i] || '').toUpperCase(), v = parseFloat(String(args[i + 1] || '').replace(',', '.'));
        if (!PARTIES[p] || Number.isNaN(v)) { appendEntry(raw, `<p class="tty-err">Sintaxis inválida.</p>`); return; }
        state.cvSwings[p] = Math.max(-15, Math.min(15, v));
      }
    }
    updateChromeState();
    cmdForecastCv(raw);
    return;
  }

  if (state.scope === 'eu') {
    if (normStr(args[0]) === 'reset') state.euSwings = {};
    else {
      for (let i = 0; i < args.length; i += 2) {
        const p = (args[i] || '').toUpperCase(), v = parseFloat(String(args[i + 1] || '').replace(',', '.'));
        if (!PARTIES[p] || Number.isNaN(v)) { appendEntry(raw, `<p class="tty-err">Sintaxis inválida.</p>`); return; }
        state.euSwings[p] = Math.max(-15, Math.min(15, v));
      }
    }
    updateChromeState();
    cmdForecastEu(raw);
    return;
  }

  if (normStr(args[0]) === 'reset') {
    state.simSwings = {}; updateChromeState();
    if (!hasActiveScenario()) { state.simResult = null; appendEntry(raw, `<p class="tty-ok">Swing reiniciado.</p>`); renderViewportHemicycle(); return; }
  } else {
    for (let i = 0; i < args.length; i += 2) {
      const p = (args[i] || '').toUpperCase(), v = parseFloat(String(args[i + 1] || '').replace(',', '.'));
      if (!PARTIES[p] || Number.isNaN(v)) { appendEntry(raw, `<p class="tty-err">Sintaxis inválida. Ej: swing PP +2 PSOE -1.5</p>`); return; }
      state.simSwings[p] = Math.max(-15, Math.min(15, v));
    }
    updateChromeState();
  }

  const entry = appendEntry(raw, `<p class="mc-spin-line"></p>`);
  const stopSpin = startBrailleSpinner(entry.querySelector('.mc-spin-line'), 'Simulando 5.000 Monte Carlo...');
  const res = await runMonteCarlo(5000);
  stopSpin();

  const baseByP = Object.fromEntries(state.bundle.national.parties.map(p => [p.party, p]));
  const rows = res.partySummaries.filter(r => r.p50 > 0 || (baseByP[r.party]?.seats_p50 || 0) > 0).sort((a, b) => b.p50 - a.p50).map(r => {
    const bS = baseByP[r.party]?.seats_p50 || 0, d = r.p50 - bS;
    return `<tr><td>${partyBadge(r.party)}</td><td class="num">${formatDec(r.voteMean, 1)}%</td><td class="num c-muted">${bS}</td><td class="num c-bold">${r.p50}</td><td class="num ${d > 0 ? 'c-green' : (d < 0 ? 'c-red' : 'c-muted')}">${d > 0 ? '+' : ''}${d}</td></tr>`;
  }).join('');

  entry.querySelector('.tty-block').innerHTML = `
    <div class="tty-sec-head"><span>MONTE CARLO (${formatInt(res.iterations)} · ${res.elapsedMs} ms)</span><span class="tty-sec-meta">PP+VOX ${res.blocks.ppVox.p50} (${formatDec(res.probabilities.ppVox, 0)}%)</span></div>
    <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">%</th><th class="num">Base</th><th class="num">Sim</th><th class="num">Δ</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="tty-note">${cmdButton('map diff')} · ${cmdButton('marginal')} · ${cmdButton('share')}</p>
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
  if (normStr(args[0]) === 'reset') state.simMob = {};
  else {
    for (let i = 0; i < args.length; i += 2) {
      const id = normStr(args[i]), v = parseFloat(String(args[i + 1] || '').replace(',', '.'));
      if (!STRATA_IDS.includes(id) || Number.isNaN(v)) { appendEntry(raw, `<p class="tty-err">Estratos: ${STRATA_IDS.join(', ')}</p>`); return; }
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
    else if (tok === '--threshold' && args[i + 1]) { const t = parseFloat(args[++i]); if (!Number.isNaN(t)) { if (state.scope === 'cv') state.cvThreshold = Math.max(0, Math.min(10, t)); else state.simThreshold = Math.max(0, Math.min(10, t)); } }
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
        <div class="tty-kv"><span class="c-muted">PP+VOX ≥ 50</span><strong class="${p.ppVox >= 50 ? 'c-green' : 'c-amber'}">${formatPct(p.ppVox, 1)}</strong></div>
        <div class="tty-kv"><span class="c-muted">Izquierda ≥ 50</span><strong>${formatPct(p.izq, 1)}</strong></div>
        <div class="tty-kv"><span class="c-muted">Podemos ≥ 5%</span><strong class="c-amber">${formatPct(p.podemosEnter, 1)}</strong></div>
        <div class="tty-kv"><span class="c-muted">PP solo ≥ 50</span><strong>${formatPct(p.ppAlone, 1)}</strong></div>
      </div>
    `);
    setVisHeader(`mc · les-corts (${formatInt(mc.iterations)})`, 'mc');
    $('#vis-stage').innerHTML = `
      <div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Monte Carlo Les Corts (may. 50)</span></div><div id="vis-mc-ppvox"></div><div style="height:8px"></div><div id="vis-mc-pluri"></div></div>
      <div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">Hemiciclo 99 esc.</span></div><div id="vis-mc-hemi"></div></div>
    `;
    renderAsciiHistogram($('#vis-mc-ppvox'), mc.blocks.ppVox, { title: 'PP + VOX', color: '#58a6ff', majorityLine: 50, probAbove: p.ppVox });
    renderAsciiHistogram($('#vis-mc-pluri'), mc.blocks.izq, { title: 'Izquierda', color: '#e0484d', majorityLine: 50, probAbove: p.izq });
    renderAsciiHemicycle($('#vis-mc-hemi'), getActiveSeatsMap(), { totalSeats: 99 });
    return;
  }

  const entry = appendEntry(raw, `<p class="mc-spin-line"></p>`);
  const stopSpin = startBrailleSpinner(entry.querySelector('.mc-spin-line'), `Ejecutando ${formatInt(iterations)} Monte Carlo...`);
  const res = await runMonteCarlo(iterations);
  stopSpin();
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
  const totalSeats = state.scope === 'cv' ? 99 : (state.scope === 'eu' ? 61 : 350);
  const quota = Math.floor(totalSeats / 2) + 1;
  const seats = getActiveSeatsMap();
  const power = computeCoalitionPower(seats, quota);

  if (!args.length) {
    const rows = Object.entries(seats).sort((a, b) => b[1] - a[1]).map(([p, s]) => `<tr><td>${partyBadge(p)}</td><td class="num c-bold">${s}</td><td class="num c-cyan">${formatDec((power.shapley[p] || 0) * 100, 1)}%</td><td class="num c-purple">${formatDec((power.banzhaf[p] || 0) * 100, 1)}%</td></tr>`).join('');
    appendEntry(raw, `<div class="tty-sec-head"><span>PODER DE COALICIÓN · CUOTA ${quota}</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">Esc</th><th class="num">Shapley</th><th class="num">Banzhaf</th></tr></thead><tbody>${rows}</tbody></table></div>`);
    renderViewportHemicycle();
    return;
  }

  const members = [...new Set(args.join('+').split(/[+,\s]+/).map(x => x.trim().toUpperCase()).filter(Boolean))];
  if (members.some(m => !PARTIES[m])) { appendEntry(raw, `<p class="tty-err">Partidos inválidos.</p>`); return; }
  const sumSeats = members.reduce((a, m) => a + (seats[m] || 0), 0);
  const gap = sumSeats - quota;
  const ideo = coalitionIdeologyMetrics(members, seats);
  appendEntry(raw, `
    <div class="tty-sec-head"><span>PACTÓMETRO · ${members.join(' + ')}</span><span class="${sumSeats >= quota ? 'c-green' : 'c-red'}">${sumSeats >= quota ? `MAYORÍA (+${gap})` : `${gap} vs ${quota}`}</span></div>
    <p class="tty-line">${members.map(m => `${partyBadge(m)} <strong>${seats[m] || 0}</strong>`).join(' + ')} = <strong>${sumSeats}/${totalSeats}</strong> · LR ${formatDec(ideo.centerLR, 1)} · rango ${formatDec(ideo.rangeLR, 1)}</p>
  `);
  renderViewportHemicycle({ title: `pact · ${members.join('+')}`, cardTitle: `${members.join(' + ')} · ${sumSeats}/${totalSeats}`, highlightSet: new Set(members) });
}

function cmdSeries(raw, args) {
  const req = args.map(a => a.toUpperCase()).filter(a => PARTIES[a]);
  const list = req.length ? req : ['PP', 'PSOE', 'VOX', 'FA', 'SUMAR', 'SALF'];
  const ts = state.bundle.forecast_timeseries || [];
  const rows = list.map(p => {
    const vals = ts.map(pt => pt.shares?.[p]).filter(v => v != null && v > 0);
    if (!vals.length) return '';
    const d = vals[vals.length - 1] - vals[0];
    const step = Math.max(1, Math.floor(vals.length / 20));
    return `<tr><td>${partyBadge(p)}</td><td class="num c-muted">${formatDec(vals[0], 1)}%</td><td class="num c-bold">${formatDec(vals[vals.length - 1], 1)}%</td><td class="num ${d >= 0 ? 'c-green' : 'c-red'}">${formatSigned(d, 1)}</td><td style="color:${partyColor(p)}">${sparkline(vals.filter((_, i) => i % step === 0))}</td></tr>`;
  }).join('');
  appendEntry(raw, `<div class="tty-sec-head"><span>TENDENCIA 2023–2026</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">Ini</th><th class="num">Act</th><th class="num">Δ</th><th>Curva</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  renderViewportSeries(list);
}

function cmdPolls(raw, args) {
  let limit = 10, firmFilter = '';
  for (const a of args) { if (/^\d+$/.test(a)) limit = Math.max(1, Math.min(35, parseInt(a, 10))); else firmFilter = normStr(a); }
  const isCv = state.scope === 'cv';
  let list = isCv ? (state.cv?.polls || []) : state.polls.polls;
  if (firmFilter) list = list.filter(p => normStr(p.firm).includes(firmFilter) || normStr(p.media).includes(firmFilter));
  const rows = list.slice(0, limit).map(p => `<tr><td class="c-muted">${esc(p.date)}</td><td>${esc(p.firm)}</td><td class="num c-blue">${formatDec(p.v.PP, 1)}</td><td class="num c-red">${formatDec(p.v.PSOE, 1)}</td><td class="num c-green">${formatDec(p.v.VOX, 1)}</td><td class="num">${formatDec(isCv ? p.v.COMPROMIS : (p.v.FA ?? p.v.SUMAR), 1)}</td></tr>`).join('');
  appendEntry(raw, `<div class="tty-sec-head"><span>ENCUESTAS ${isCv ? 'LES CORTS CV' : 'CONGRESO'} (${list.length})</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Fecha</th><th>Casa</th><th class="num">PP</th><th class="num">PSOE</th><th class="num">VOX</th><th class="num">${isCv ? 'COMP' : 'FA/Sum'}</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  if (!isCv) renderViewportSeries();
}

function cmdShap(raw, args) {
  const code = (args[0] || 'PP').toUpperCase();
  const items = state.bundle.explainability?.[code];
  if (!items) { appendEntry(raw, `<p class="tty-err">Sin SHAP para ${esc(code)}.</p>`); return; }
  const rows = items.slice(0, 7).map(it => `<tr><td>${esc(it.label)}</td><td class="num c-muted">${formatDec(it.importance_pp, 2)}</td><td class="num ${it.directional_pp >= 0 ? 'c-green' : 'c-red'}">${formatSigned(it.directional_pp, 2)}</td></tr>`).join('');
  appendEntry(raw, `<div class="tty-sec-head"><span>SHAP · ${esc(partyLabel(code).toUpperCase())}</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Variable INE</th><th class="num">|SHAP|</th><th class="num">p75−p25</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  renderViewportShap(code);
}

function cmdBacktest(raw) {
  if (state.scope === 'cv' && state.cv?.backtest) {
    const bt = state.cv.backtest;
    const rows = bt.folds.map(f => `<tr><td>${f.train} → ${f.test}</td><td class="num c-green">${formatDec(f.province_mae_pp, 2)} pp</td><td class="num">${formatDec(f.seat_mae, 2)}</td><td class="num c-muted">${f.seat_misallocated} / 99</td></tr>`).join('');
    const heRows = Object.entries(state.cv.house_effects || {}).map(([firm, h]) => `<tr><td>${esc(firm)}</td><td class="num c-muted">${h.n}</td><td class="num">${formatSigned(h.PP || 0, 1, '')}</td><td class="num">${formatSigned(h.PSOE || 0, 1, '')}</td><td class="num">${formatSigned(h.VOX || 0, 1, '')}</td><td class="num">${formatSigned(h.COMPROMIS || 0, 1, '')}</td></tr>`).join('');
    appendEntry(raw, `
      <div class="tty-sec-head"><span>BACKTEST OOS LES CORTS (2015→2019→2023)</span><span class="tty-sec-meta">MAE ${bt.province_mae_pp} pp · ${bt.seat_mae} esc</span></div>
      <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Fold</th><th class="num">MAE Prov</th><th class="num">MAE Esc</th><th class="num">Desajuste</th></tr></thead><tbody>${rows}</tbody></table></div>
    `);
    setVisHeader('backtest · cv-oos', 'oos');
    $('#vis-stage').innerHTML = `
      <div class="vis-kpi-row vis-kpi-row-2">
        <div class="vis-kpi"><div class="vis-kpi-label">MAE Prov. OOS</div><div class="vis-kpi-val c-green">${bt.province_mae_pp} pp</div></div>
        <div class="vis-kpi"><div class="vis-kpi-label">MAE Escaños</div><div class="vis-kpi-val">${bt.seat_mae} esc</div></div>
      </div>
      <div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">House Effects CV (sesgo vs consenso)</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Casa</th><th class="num">N</th><th class="num">PP</th><th class="num">PSOE</th><th class="num">VOX</th><th class="num">COMP</th></tr></thead><tbody>${heRows}</tbody></table></div></div>
    `;
    return;
  }

  const bt = state.bundle.backtest, v29 = bt.validation_29n;
  const rows = Object.entries(bt.summary).map(([k, m]) => `<tr class="${k === 'ensemble' ? 'is-highlight' : ''}"><td class="${k === 'ensemble' ? 'c-bold c-green' : ''}">${k.toUpperCase()}</td><td class="num">${formatDec(m.section_mae_pp, 2)}</td><td class="num">${formatDec(m.province_mae_pp, 2)}</td><td class="num">${formatDec(m.ci90_coverage_pct, 1)}%</td></tr>`).join('');
  appendEntry(raw, `<div class="tty-sec-head"><span>BACKTEST OOS (2015–2023) · 29-N: ${v29.blind_jul25.winner_hits}/52</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Modelo</th><th class="num">MAE Secc</th><th class="num">MAE Prov</th><th class="num">IC90</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  setVisHeader('backtest · oos');
  $('#vis-stage').innerHTML = `
    <div class="vis-kpi-row"><div class="vis-kpi"><div class="vis-kpi-label">MAE Prov.</div><div class="vis-kpi-val c-green">${formatDec(bt.summary.ensemble.province_mae_pp, 2)} pp</div></div><div class="vis-kpi"><div class="vis-kpi-label">IC 90%</div><div class="vis-kpi-val">${formatDec(bt.summary.ensemble.ci90_coverage_pct, 1)}%</div></div><div class="vis-kpi"><div class="vis-kpi-label">29-N Ciego</div><div class="vis-kpi-val c-blue">${v29.blind_jul25.winner_hits}/52</div></div></div>
    <div class="vis-card"><div class="vis-card-head"><span class="vis-card-title">MAE Provincial por modelo</span></div>${renderAsciiBarMeter(['baseline', 'structural', 'mrp', 'ml', 'ensemble'].map(k => ({ label: k.toUpperCase(), val: bt.summary[k].province_mae_pp, max: 2.5, color: k === 'ensemble' ? '#3fb950' : '#58a6ff', bold: k === 'ensemble', text: `${formatDec(bt.summary[k].province_mae_pp, 2)} pp` })))}</div>
  `;
}

function cmdDiff(raw, args) {
  if (state.scope === 'eu') {
    const key = (args[0] || '24E').toUpperCase() === '19E' ? '2019E' : '2024E';
    const hist = state.eu.elections[key].seats;
    const cur = getLiveEuState().seats;
    const allP = [...new Set([...Object.keys(cur), ...Object.keys(hist)])].sort((a, b) => (cur[b] || 0) - (cur[a] || 0));
    const rows = allP.map(p => { const d = (cur[p] || 0) - (hist[p] || 0); return `<tr><td>${partyBadge(p)}</td><td class="num c-muted">${hist[p] || 0}</td><td class="num c-bold">${cur[p] || 0}</td><td class="num ${d > 0 ? 'c-green' : (d < 0 ? 'c-red' : 'c-muted')}">${d > 0 ? '+' : ''}${d}</td></tr>`; }).join('');
    appendEntry(raw, `<div class="tty-sec-head"><span>DIFF EUROPARL · ${key} → ACTUAL</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Lista</th><th class="num">${key}</th><th class="num">Actual</th><th class="num">Δ</th></tr></thead><tbody>${rows}</tbody></table></div>`);
    return;
  }

  const mapKeys = { '23J': '2023J', '2023J': '2023J', '19N': '2019N', '19A': '2019A', '16J': '2016', '15D': '2015', '29N': '2026N' };
  const targetKey = mapKeys[(args[0] || '23J').toUpperCase()];
  const hist = targetKey ? state.elections.elections[targetKey] : null;
  if (!hist) { appendEntry(raw, `<p class="tty-err">Válidas: 23J, 19N, 19A, 16J, 15D, 29N.</p>`); return; }

  const histVotes = {}, histSeats = {}; let histTotal = 0;
  for (const prov of state.elections.provinces) {
    const rec = hist[prov.code]; if (!rec) continue;
    histTotal += rec.val || 0;
    for (const [p, v] of Object.entries(rec.v || {})) histVotes[p] = (histVotes[p] || 0) + v;
    const alloc = allocateDistrict(rec.v || {}, targetKey === '2026N' ? prov.seats : (prov.seats_2023 || prov.seats), { method: 'dhondt', threshold: 3.0, validTotal: rec.val });
    for (const [p, s] of Object.entries(alloc)) histSeats[p] = (histSeats[p] || 0) + s;
  }
  const histShares = Object.fromEntries(Object.entries(histVotes).map(([p, v]) => [p, (v / Math.max(1, histTotal)) * 100]));
  const curShares = Object.fromEntries(getActiveNationalData().parties.map(p => [p.party, p.vote_mean]));
  const curSeats = getActiveSeatsMap();
  const ped = pedersenVolatility(histShares, curShares);
  const allP = [...new Set([...Object.keys(curSeats), ...Object.keys(histSeats)])].sort((a, b) => (curSeats[b] || 0) - (curSeats[a] || 0));
  const rows = allP.map(p => { const d = (curSeats[p] || 0) - (histSeats[p] || 0); return `<tr><td>${partyBadge(p)}</td><td class="num c-muted">${histSeats[p] || 0}</td><td class="num c-bold">${curSeats[p] || 0}</td><td class="num ${d > 0 ? 'c-green' : (d < 0 ? 'c-red' : 'c-muted')}">${d > 0 ? '+' : ''}${d}</td></tr>`; }).join('');
  appendEntry(raw, `<div class="tty-sec-head"><span>DIFF ${targetKey} → ACTUAL</span><span class="tty-sec-meta">Pedersen ${formatDec(ped, 1)}</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Partido</th><th class="num">${targetKey}</th><th class="num">Actual</th><th class="num">Δ</th></tr></thead><tbody>${rows}</tbody></table></div>`);
}

function cmdDhondt(raw, args) {
  if (args.length < 2) { appendEntry(raw, `<p class="tty-line">Uso: <span class="c-cyan">dhondt 38 PP=40 PSOE=25.5 VOX=16.5 FA=12.3</span></p>`); return; }
  const seats = parseInt(args[0], 10);
  if (Number.isNaN(seats) || seats < 1 || seats > 500) { appendEntry(raw, `<p class="tty-err">Escaños inválidos.</p>`); return; }
  let method = 'dhondt', threshold = 3.0; const votes = {};
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--method' && args[i + 1]) method = normStr(args[++i]).startsWith('sainte') ? 'sainte-lague' : 'dhondt';
    else if (args[i] === '--threshold' && args[i + 1]) threshold = parseFloat(args[++i]) || 0;
    else if (args[i].includes('=')) { const [k, v] = args[i].split('='); const n = parseFloat(v.replace(',', '.')); if (k && !Number.isNaN(n) && n >= 0) votes[k.toUpperCase()] = n; }
  }
  const total = Object.values(votes).reduce((a, b) => a + b, 0);
  if (total <= 0) { appendEntry(raw, `<p class="tty-err">Faltan pares PARTIDO=VALOR.</p>`); return; }
  const alloc = allocateDistrict(votes, seats, { method, threshold, validTotal: total });
  const rows = Object.entries(votes).sort((a, b) => (alloc[b[0]] || 0) - (alloc[a[0]] || 0)).map(([p, v]) => `<tr><td>${partyBadge(p)}</td><td class="num">${formatDec(v, 1)}</td><td class="num c-bold">${alloc[p] || 0}</td></tr>`).join('');
  appendEntry(raw, `<div class="tty-sec-head"><span>${method.toUpperCase()} · ${seats} ESC</span></div><div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>Lista</th><th class="num">Votos</th><th class="num">Esc</th></tr></thead><tbody>${rows}</tbody></table></div>`);
}

function cmdShare(raw) {
  const params = new URLSearchParams();
  params.set('scope', state.scope);
  const sw = state.scope === 'cv' ? state.cvSwings : (state.scope === 'eu' ? state.euSwings : state.simSwings);
  const swStr = Object.entries(sw).filter(([, v]) => Math.abs(v) > 1e-6).map(([p, v]) => `${p}:${v}`).join(',');
  if (swStr) params.set('swing', swStr);
  if (state.scope === 'congreso' && state.simMethod !== 'dhondt') params.set('method', state.simMethod);
  history.replaceState(null, '', '#' + params.toString());
  navigator.clipboard?.writeText(window.location.href).catch(() => {});
  appendEntry(raw, `<p class="tty-ok">URL compartible lista:</p><p class="c-cyan" style="word-break:break-all">${esc(window.location.href)}</p>`);
}

function cmdExport(raw, args) {
  const fmt = normStr(args[0] || 'json');
  const payload = state.scope === 'cv' ? (state.cvMcResult || getLiveCvState()) : (state.scope === 'eu' ? getLiveEuState() : getActiveNationalData());
  const blob = fmt === 'csv' && state.scope === 'congreso'
    ? new Blob([['party,vote_mean,seats_p50,seats_p5,seats_p95', ...payload.parties.map(r => `${r.party},${r.vote_mean.toFixed(2)},${r.seats_p50},${r.seats_p5},${r.seats_p95}`)].join('\n')], { type: 'text/csv' })
    : new Blob([JSON.stringify({ scope: state.scope, exported_at: new Date().toISOString(), data: payload }, null, 2)], { type: 'application/json' });
  const filename = `escrutinio_${state.scope}.${fmt === 'csv' && state.scope === 'congreso' ? 'csv' : 'json'}`;
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  appendEntry(raw, `<p class="tty-ok">Exportado ${esc(filename)}.</p>`);
}

function cmdHelp(raw) {
  const cmds = [
    ['scope congreso | cv | eu', 'Congreso (350), Les Corts CV (99 · 5%) o Europarl (61 · 0%)'],
    ['forecast · map [diff|PSOE|vlc]', 'Pronóstico, hemiciclo interactivo y mapa half-block ▀▄█'],
    ['merge P1+P2 [--retention 0.90]', 'Simula confluencias de candidaturas y rescate de escaños'],
    ['flow [PP->VOX 15%]', 'Matriz ecológica 19-N→23-J o transferencia directa de voto'],
    ['marginal [--votes] · umbral5 <P>', 'Últimos escaños más baratos y acantilado del 5 % en CV'],
    ['prov <nom> · provs · mun · comarca', 'Detalle provincial, 542 municipios y 33 comarcas CV'],
    ['swing <P> <±pp> · mob · mc [N]', 'Simulación Monte Carlo (en CV: --comarca "horta sud" PP -6)'],
    ['pact [P1+P2] · series · polls · shap', 'Pactómetro, tendencias Braille con crosshair y SHAP'],
    ['backtest · diff · dhondt · layers', 'Validación OOS (Congreso + CV), histórico y capas SEPE/CIS'],
    ['brief · share · theme <paleta> · reset', 'Informe .md, URL compartible y temas (obsidian/amber/nord/paper)']
  ];
  appendEntry(raw, `<div class="tty-sec-head"><span>ESCRUTINIO // TTY v4.0</span></div><div class="tty-table-wrap"><table class="tty-table"><tbody>${cmds.map(([c, d]) => `<tr><td class="c-cyan">${esc(c)}</td><td class="c-soft">${esc(d)}</td></tr>`).join('')}</tbody></table></div>`);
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
    for (const part of trimmed.split(';').map(s => s.trim()).filter(Boolean)) await executeCommand(part, { silentHistory: true });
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
    case 'comarca': case 'comarcas': cmdComarca(trimmed, args); break;
    case 'merge': case 'confluencia': cmdMerge(trimmed, args); break;
    case 'flow': case 'flujos': await cmdFlow(trimmed, args); break;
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
    case 'brief': cmdBrief(trimmed); break;
    case 'layers': case 'capas': cmdLayers(trimmed); break;
    case 'theme': case 'tema': cmdTheme(trimmed, args); break;
    case 'share': cmdShare(trimmed); break;
    case 'export': cmdExport(trimmed, args); break;
    case 'render': {
      const m = normStr(args[0] || '');
      if (m === 'ascii' || m === 'svg') { state.renderMode = m; appendEntry(trimmed, `<p class="tty-ok">Render: <strong>${m.toUpperCase()}</strong>.</p>`); renderViewportHemicycle(); }
      else appendEntry(trimmed, `<p class="tty-line">${cmdButton('render ascii')} / ${cmdButton('render svg')}</p>`);
      break;
    }
    case 'layout':
      if (['split', 'full', 'visual'].includes(normStr(args[0]))) { setLayout(normStr(args[0])); appendEntry(trimmed, `<p class="c-muted">Layout: ${esc(args[0])}</p>`); }
      else appendEntry(trimmed, `<p class="tty-line">Uso: layout split | full | visual</p>`);
      break;
    case 'reset':
      state.simSwings = {}; state.simMob = {}; state.simMethod = 'dhondt'; state.simThreshold = 3.0;
      state.simExcludeCIS = false; state.simHouseEffects = true; state.simResult = null;
      state.cvSwings = {}; state.cvComarcaShocks = []; state.cvThreshold = 5.0; state.cvMcResult = null;
      state.euSwings = {};
      history.replaceState(null, '', window.location.pathname);
      updateChromeState();
      appendEntry(trimmed, `<p class="tty-ok">Escenario restaurado.</p>`);
      renderViewportHemicycle();
      break;
    case 'clear': case 'cls': $('#tty-output').innerHTML = ''; break;
    case 'history': appendEntry(trimmed, state.history.map((h, i) => `<div class="tty-line"><span class="c-dim">${String(i + 1).padStart(3, ' ')}</span>  ${cmdButton(h)}</div>`).join('')); break;
    case 'ls': appendEntry(trimmed, `<pre class="tty-pre"><span class="c-green">forecast_bundle.json</span>  <span class="c-muted"># Congreso 350 · 36.512 secc. INE</span>\n<span class="c-green">cv_corts.json</span>         <span class="c-muted"># Les Corts 99 · 542 mun. + 33 comarcas + OOS</span>\n<span class="c-green">eu_parliament.json</span>    <span class="c-muted"># Parlamento Europeo 61 · 2019 &amp; 2024E</span>\n<span class="c-green">layers_meta.json</span>      <span class="c-muted"># SEPE 2025-12 (8.135 mun.) + MIVAU + CIS</span></pre>`); break;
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
 * AUTOCOMPLETADO, SPLITTER ARRASTRABLE Y EVENTOS
 * ========================================================================== */

function getCompletions(val) {
  if (!val) return [];
  const hasTrailing = /\s$/.test(val);
  const parts = val.trimStart().split(/\s+/);
  const cmd = normStr(parts[0]);
  if (parts.length === 1 && !hasTrailing) return COMMAND_LIST.filter(c => c.startsWith(cmd)).map(c => ({ replace: c, label: c }));

  const last = hasTrailing ? '' : parts[parts.length - 1];
  const lastNorm = normStr(last);
  const prefix = hasTrailing ? val : val.slice(0, val.length - last.length);

  let pool = [];
  if (cmd === 'scope') pool = ['congreso', 'cv', 'eu'];
  else if (cmd === 'theme') pool = THEMES;
  else if (cmd === 'prov') pool = (state.elections?.provinces || []).map(p => p.name);
  else if (cmd === 'mun') pool = (state.cv?.municipalities || []).map(m => m.n);
  else if (cmd === 'comarca') pool = (state.cv?.comarcas || []).map(k => k.name);
  else if (['shap', 'swing', 'series', 'pact', 'umbral5', 'merge'].includes(cmd)) pool = PARTY_CODES;
  else if (cmd === 'map') pool = ['winner', 'diff', 'uncertainty', 'valencia', 'cv', ...PARTY_CODES];
  else if (cmd === 'mob') pool = [...STRATA_IDS, 'list', 'reset'];
  else if (cmd === 'provs') pool = ['--sort margin', '--sort renta', '--sort seats', '--winner PP', '--winner PSOE', '--ccaa'];
  else if (cmd === 'render') pool = ['ascii', 'svg'];
  else if (cmd === 'layout') pool = ['split', 'full', 'visual'];
  else if (cmd === 'export') pool = ['json', 'csv'];

  return pool.filter(x => normStr(x).startsWith(lastNorm)).slice(0, 12).map(x => ({ replace: prefix + x, label: x }));
}

function updateGhost() {
  const inp = $('#tty-input'), ghost = $('#tty-ghost'), val = inp.value;
  syncBlockCaret();
  if (!val) { ghost.textContent = ''; return; }
  const matches = getCompletions(val);
  ghost.textContent = (matches.length && normStr(matches[0].replace).startsWith(normStr(val))) ? val + matches[0].replace.slice(val.length) : '';
}

function showCompletions(matches) {
  const box = $('#tty-completions');
  if (!matches.length) { box.hidden = true; return; }
  box.innerHTML = matches.map(m => `<span class="comp-item" data-fill="${esc(m.replace)}">${esc(m.label)}</span>`).join('');
  box.hidden = false; scrollTtyBottom();
}

function hideCompletions() { const box = $('#tty-completions'); if (box) box.hidden = true; }

function wireResizer() {
  const resizer = $('#pane-resizer');
  const grid = $('#tmux-grid');
  if (!resizer || !grid) return;

  try {
    const saved = sessionStorage.getItem('escrutinio_split');
    if (saved) document.documentElement.style.setProperty('--split-left', saved);
  } catch {}

  let dragging = false;
  resizer.addEventListener('pointerdown', (e) => {
    dragging = true;
    resizer.classList.add('is-dragging');
    resizer.setPointerCapture(e.pointerId);
  });
  resizer.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const rect = grid.getBoundingClientRect();
    const pct = Math.max(30, Math.min(72, ((e.clientX - rect.left) / rect.width) * 100));
    const val = `${pct.toFixed(1)}%`;
    document.documentElement.style.setProperty('--split-left', val);
    try { sessionStorage.setItem('escrutinio_split', val); } catch {}
  });
  const endDrag = () => { dragging = false; resizer.classList.remove('is-dragging'); };
  resizer.addEventListener('pointerup', endDrag);
  resizer.addEventListener('pointercancel', endDrag);
  resizer.addEventListener('dblclick', () => {
    document.documentElement.style.setProperty('--split-left', '54%');
    try { sessionStorage.removeItem('escrutinio_split'); } catch {}
  });
}

function bindEvents() {
  const form = $('#tty-form'), inp = $('#tty-input'), scroll = $('#tty-scroll');
  wireResizer();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = inp.value; inp.value = ''; updateGhost(); executeCommand(val);
  });

  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (e.isComposing || e.keyCode === 229) return; form.requestSubmit(); return; }
    if (e.key === 'Tab') {
      e.preventDefault();
      const matches = getCompletions(inp.value);
      if (matches.length === 1) { inp.value = matches[0].replace + (matches[0].replace.endsWith(' ') ? '' : ' '); hideCompletions(); updateGhost(); }
      else if (matches.length > 1) {
        let common = matches[0].replace;
        for (const m of matches.slice(1)) { let i = 0; while (i < common.length && i < m.replace.length && common[i].toLowerCase() === m.replace[i].toLowerCase()) i++; common = common.slice(0, i); }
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
    if (e.key === 'ArrowUp') { e.preventDefault(); if (!state.history.length) return; if (state.histCursor === state.history.length) state.draftInput = inp.value; if (state.histCursor > 0) { state.histCursor -= 1; inp.value = state.history[state.histCursor]; updateGhost(); } return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); if (state.histCursor < state.history.length - 1) { state.histCursor += 1; inp.value = state.history[state.histCursor]; } else { state.histCursor = state.history.length; inp.value = state.draftInput; } updateGhost(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'l') { e.preventDefault(); $('#tty-output').innerHTML = ''; hideCompletions(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'c') { e.preventDefault(); if (inp.value) { appendEntry(`${inp.value}^C`, ''); inp.value = ''; updateGhost(); } hideCompletions(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'u') { e.preventDefault(); inp.value = ''; updateGhost(); return; }
    if (e.key === 'Escape') hideCompletions();
    setTimeout(syncBlockCaret, 0);
  });

  inp.addEventListener('input', () => { hideCompletions(); updateGhost(); });
  inp.addEventListener('keyup', syncBlockCaret);
  inp.addEventListener('click', syncBlockCaret);

  $('#btn-theme-cycle')?.addEventListener('click', () => {
    const next = THEMES[(THEMES.indexOf(state.theme) + 1) % THEMES.length];
    executeCommand(`theme ${next}`);
    focusInput();
  });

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
  else if (sc === 'eu' && state.eu) state.scope = 'eu';
  const sw = params.get('swing');
  if (sw) {
    for (const pair of sw.split(',')) {
      const [p, v] = pair.split(':'), num = parseFloat(v);
      if (PARTIES[p?.toUpperCase()] && !Number.isNaN(num)) {
        if (state.scope === 'cv') state.cvSwings[p.toUpperCase()] = num;
        else if (state.scope === 'eu') state.euSwings[p.toUpperCase()] = num;
        else state.simSwings[p.toUpperCase()] = num;
      }
    }
  }
  updateChromeState();
  if (state.scope === 'congreso' && hasActiveScenario()) await runMonteCarlo(3000);
  await executeCommand('forecast', { silentHistory: true });
  return true;
}

async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} en ${url}`);
  return res.json();
}

async function init() {
  try {
    const savedTheme = localStorage.getItem('escrutinio_theme');
    if (savedTheme && THEMES.includes(savedTheme)) setTheme(savedTheme);
  } catch {}

  bindEvents();
  updateClock();
  setInterval(updateClock, 30000);
  initWorker();
  syncBlockCaret();

  try {
    const saved = JSON.parse(sessionStorage.getItem('escrutinio_tty_hist') || '[]');
    if (Array.isArray(saved)) { state.history = saved; state.histCursor = saved.length; }
  } catch {}

  try {
    const [bundle, elections, polls, topo, valencia, cv, eu, layers] = await Promise.all([
      fetchJSON('data/forecast_bundle.json'),
      fetchJSON('data/spain_elections.json'),
      fetchJSON('data/spain_polls.json'),
      fetchJSON('data/spain_provinces.topojson'),
      fetchJSON('data/valencia_secciones.json'),
      fetchJSON('data/cv_corts.json').catch(() => null),
      fetchJSON('data/eu_parliament.json').catch(() => null),
      fetchJSON('data/layers_meta.json').catch(() => null)
    ]);

    state.bundle = bundle; state.elections = elections; state.polls = polls;
    state.topo = topo; state.valencia = valencia; state.cv = cv; state.eu = eu; state.layers = layers;
    updateChromeState();

    appendEntry(null, `<p class="c-muted">ESCRUTINIO // TTY v4.0 · Congreso 350 · Les Corts CV 99 · Europarl 61 · escribe ${cmdButton('help')}</p>`);
    const restored = await restoreFromHash();
    if (!restored) await executeCommand('forecast', { silentHistory: true });
    focusInput();
  } catch (err) {
    appendEntry(null, `<p class="tty-err">Error al cargar datasets: ${esc(err.message)}</p>`);
  }
}

init();
