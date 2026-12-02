/**
 * ESCRUTINIO // TTY · Terminal Electoral Interactiva de España (v2.2.0)
 * Shell real en el navegador acoplada a un viewport SVG/TopoJSON en vivo.
 */

import {
  PARTIES, partyColor, partyLabel, partyMeta, CCAA_SHORT,
  formatInt, formatDec, formatPct, formatSigned
} from './constants.js';
import {
  allocateDistrict, computeElectoralIndices, computeCoalitionPower,
  coalitionIdeologyMetrics, pedersenVolatility, aggregatePolls
} from './math.js';
import {
  renderHemicycle, renderForecastSeriesChart, renderMCHistogram, renderShapChart
} from './charts.js';
import { renderSpainMap, renderValenciaMap } from './maps.js';
import {
  renderAsciiHemicycle, renderAsciiSpainMap, renderAsciiValenciaMap,
  renderAsciiBrailleSeries, renderAsciiHistogram, renderAsciiShap, renderAsciiBarMeter
} from './ascii-charts.js';

/* ============================================================================
 * ESTADO GLOBAL DE LA SESIÓN TERMINAL
 * ========================================================================== */

const state = {
  bundle: null,
  elections: null,
  polls: null,
  topo: null,
  valencia: null,

  // Simulador / escenario activo
  simSwings: {},          // { PP: +2.0, PSOE: -1.5 }
  simMob: {},             // { jovenes: +5 }
  simMethod: 'dhondt',    // 'dhondt' | 'sainte-lague'
  simThreshold: 3.0,
  simExcludeCIS: false,
  simHouseEffects: true,
  simResult: null,        // resultado último Monte Carlo
  simWorker: null,
  simRunId: 0,
  pendingMcResolve: null,

  // Terminal UX
  history: [],
  histCursor: -1,
  draftInput: '',
  layout: 'split',
  renderMode: 'ascii',    // 'ascii' (default 100% terminal) | 'svg'
  ctrlBPrefix: false,
  lastVisual: 'forecast'
};

const COMMAND_LIST = [
  'forecast', 'hemi', 'map', 'prov', 'series', 'polls',
  'swing', 'mob', 'mc', 'pact', 'shap', 'backtest',
  'diff', 'dhondt', 'render', 'reset', 'layout', 'export',
  'ls', 'cat', 'history', 'clear', 'help', 'gui', 'whoami', 'uname'
];

const PARTY_CODES = [
  'PP', 'PSOE', 'VOX', 'FA', 'ERC', 'BILDU', 'JUNTS',
  'ADELANTE', 'COMPROMIS', 'BNG', 'PNV', 'CC', 'UPN', 'SALF', 'PODEMOS', 'SUMAR'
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
  return nums.map(v => {
    const idx = Math.min(chars.length - 1, Math.max(0, Math.round(((v - min) / span) * (chars.length - 1))));
    return chars[idx];
  }).join('');
}

function hasActiveScenario() {
  const hasSwing = Object.values(state.simSwings).some(v => Math.abs(v) > 1e-6);
  const hasMob = Object.values(state.simMob).some(v => Math.abs(v) > 1e-6);
  return hasSwing || hasMob || state.simMethod !== 'dhondt' || Math.abs(state.simThreshold - 3.0) > 1e-6 || state.simExcludeCIS || !state.simHouseEffects;
}

function updatePromptBadge() {
  const active = hasActiveScenario();
  const branchEl = $('#pr-branch');
  const badgeEl = $('#sim-badge');
  if (branchEl) branchEl.textContent = active ? '(sim*)' : '';
  if (badgeEl) badgeEl.hidden = !active;
}

function updateClock() {
  const el = $('#tmux-clock');
  if (!el) return;
  const now = new Date();
  el.textContent = now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
}

function setLayout(mode) {
  if (!['split', 'full', 'visual'].includes(mode)) return;
  state.layout = mode;
  $('#tmux-shell').dataset.layout = mode;
  $$('.tmux-win').forEach(btn => {
    const isAct = btn.dataset.layoutCmd === mode;
    btn.classList.toggle('is-active', isAct);
    btn.setAttribute('aria-pressed', String(isAct));
  });
}

function setVisHeader(title, tabKey = null) {
  $('#vis-title').textContent = `viewport · ${title}`;
  $$('.vis-tab').forEach(btn => {
    const key = btn.textContent.trim();
    btn.classList.toggle('is-active', tabKey === key);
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

function appendEntry(rawCmd, htmlBody, opts = {}) {
  const out = $('#tty-output');
  const entry = document.createElement('div');
  entry.className = 'tty-entry';

  if (rawCmd !== null) {
    const branch = opts.branch ?? (hasActiveScenario() ? '(sim*)' : '');
    const echo = document.createElement('div');
    echo.className = 'tty-cmd-echo';
    echo.innerHTML = `
      <span class="prompt-prefix" aria-hidden="true">
        <span class="pr-user">escrutinio</span><span class="pr-at">@</span><span class="pr-host">congreso-2026</span><span class="pr-branch">${esc(branch)}</span><span class="pr-colon">:</span><span class="pr-cwd">~</span><span class="pr-sig">$</span>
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
 * CÁLCULO DE ESCENARIO ACTIVO (BASELINE vs SIMULACIÓN)
 * ========================================================================== */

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
      blocks: {
        pp_vox: state.simResult.blocks.ppVox,
        pluri: state.simResult.blocks.pluri
      },
      probabilities: {
        pp_alone: p.ppAlone,
        pp_vox: p.ppVox,
        pp_vox_salf: p.ppVoxSalf,
        left_simple: p.leftSimple,
        pluri_no_junts: p.pluriNoJunts,
        pluri_with_junts: p.pluriWithJunts,
        pp_first: p.ppFirst,
        psoe_first: p.psoeFirst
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
  const nat = getActiveNationalData();
  const seats = {};
  const activeRows = nat.parties.filter(r => r.seats_p50 > 0);
  let sum = 0;
  for (const row of activeRows) {
    seats[row.party] = row.seats_p50;
    sum += row.seats_p50;
  }
  // Normalizar sumatorio de medianas p50 a exactamente 350 escaños usando el residuo respecto a seats_mean
  while (sum !== 350 && activeRows.length) {
    if (sum > 350) {
      let best = null;
      let bestOver = -Infinity;
      for (const r of activeRows) {
        if ((seats[r.party] || 0) <= 1) continue;
        const over = seats[r.party] - (r.seats_mean ?? seats[r.party]);
        if (over > bestOver) { bestOver = over; best = r.party; }
      }
      if (!best) break;
      seats[best] -= 1;
      sum -= 1;
    } else {
      let best = null;
      let bestUnder = -Infinity;
      for (const r of activeRows) {
        const under = (r.seats_mean ?? seats[r.party]) - seats[r.party];
        if (under > bestUnder) { bestUnder = under; best = r.party; }
      }
      if (!best) break;
      seats[best] += 1;
      sum += 1;
    }
  }
  return seats;
}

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
      halfLifeDays: 30,
      applyHouseEffects: state.simHouseEffects,
      excludeCIS: state.simExcludeCIS,
      windowDays: 90
    });
    const refAgg = aggregatePolls(state.polls.polls, state.polls.house_effects, {
      halfLifeDays: 30,
      applyHouseEffects: true,
      excludeCIS: false,
      windowDays: 90
    });
    for (const p of Object.keys(baseMeans)) {
      if (curAgg.means[p] != null && refAgg.means[p] != null) {
        filterDiffs[p] = curAgg.means[p] - refAgg.means[p];
      }
    }
  }

  const shifted = {};
  for (const [p, v] of Object.entries(baseMeans)) {
    const shock = state.simSwings[p] || 0;
    const fShift = filterDiffs[p] || 0;
    shifted[p] = Math.max(0.03, v + fShift + shock);
  }
  return computeMobilizationAdjustedMeans(shifted);
}

function runWorkerMonteCarlo(iterations = 5000) {
  return new Promise((resolve, reject) => {
    if (!state.simWorker) {
      reject(new Error('Web Worker de Monte Carlo no disponible'));
      return;
    }
    const { means, turnoutDelta } = computeScenarioMeans();
    const baseStds = state.bundle.backtest?.calibrated_party_sd || {};
    state.simRunId += 1;
    const targetId = state.simRunId;

    const handler = (e) => {
      if (e.data.runId !== targetId) return;
      state.simWorker.removeEventListener('message', handler);
      state.simResult = { ...e.data, turnoutDelta };
      resolve(state.simResult);
    };
    state.simWorker.addEventListener('message', handler);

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
 * RENDERIZADORES DEL VIEWPORT VISUAL (PANEL DERECHO)
 * ========================================================================== */

function renderViewportHemicycle(opts = {}) {
  const nat = getActiveNationalData();
  const seats = getActiveSeatsMap();
  const totalSeats = Object.values(seats).reduce((a, b) => a + b, 0) || 350;
  const ppVox = nat.blocks.pp_vox;
  const pluri = nat.blocks.pluri;
  const probs = nat.probabilities;

  setVisHeader(opts.title || (nat.isSim ? 'hemicycle · sim*' : 'hemicycle · congreso-350'), opts.tab ?? 'hemi');
  const stage = $('#vis-stage');

  const top1 = nat.parties[0];
  const top2 = nat.parties[1];
  const gap = (top1 && top2) ? top1.seats_p50 - top2.seats_p50 : 0;

  const isAscii = state.renderMode === 'ascii';
  const majBlockHtml = isAscii
    ? renderAsciiBarMeter([
        { label: 'PP + VOX', val: ppVox.p50, max: 350, majorityVal: 176, color: '#3b8eea', bold: true, text: `<strong>${ppVox.p50}</strong> <span class="c-muted">(${formatDec(probs.pp_vox, 0)}%)</span>` },
        { label: 'Plurinacional', val: pluri.p50, max: 350, majorityVal: 176, color: '#e0484d', text: `<strong>${pluri.p50}</strong> <span class="c-muted">(${formatDec(probs.pluri_no_junts, 0)}%)</span>` },
        { label: 'Pluri + Junts', val: pluri.p50 + (seats.JUNTS || 0), max: 350, majorityVal: 176, color: '#26b5c2', text: `<strong>${pluri.p50 + (seats.JUNTS || 0)}</strong> <span class="c-muted">(${formatDec(probs.pluri_with_junts, 0)}%)</span>` }
      ])
    : `
      <div class="block-meter">
        <div class="block-row">
          <span>PP + VOX</span>
          <div class="block-track">
            <div class="block-fill" style="width:${Math.min(100, (ppVox.p50 / 350) * 100).toFixed(1)}%;background:#3b8eea"></div>
            <div class="block-maj-line"></div>
          </div>
          <span class="num"><strong>${ppVox.p50}</strong> <span class="c-muted">(${formatDec(probs.pp_vox, 0)}%)</span></span>
        </div>
        <div class="block-row">
          <span>Plurinacional</span>
          <div class="block-track">
            <div class="block-fill" style="width:${Math.min(100, (pluri.p50 / 350) * 100).toFixed(1)}%;background:#e0484d"></div>
            <div class="block-maj-line"></div>
          </div>
          <span class="num"><strong>${pluri.p50}</strong> <span class="c-muted">(${formatDec(probs.pluri_no_junts, 0)}%)</span></span>
        </div>
        <div class="block-row">
          <span>Pluri + Junts</span>
          <div class="block-track">
            <div class="block-fill" style="width:${Math.min(100, ((pluri.p50 + (seats.JUNTS || 0)) / 350) * 100).toFixed(1)}%;background:#26b5c2"></div>
            <div class="block-maj-line"></div>
          </div>
          <span class="num"><strong>${pluri.p50 + (seats.JUNTS || 0)}</strong> <span class="c-muted">(${formatDec(probs.pluri_with_junts, 0)}%)</span></span>
        </div>
      </div>
    `;

  stage.innerHTML = `
    <div class="vis-kpi-row">
      <div class="vis-kpi">
        <div class="vis-kpi-label">PP + VOX</div>
        <div class="vis-kpi-val">${ppVox.p50} <span class="c-muted" style="font-size:11px">esc.</span></div>
        <div class="vis-kpi-sub">P(≥176): <strong class="${probs.pp_vox >= 50 ? 'c-green' : 'c-amber'}">${formatPct(probs.pp_vox, 1)}</strong> · [${ppVox.p5}–${ppVox.p95}]</div>
      </div>
      <div class="vis-kpi">
        <div class="vis-kpi-label">Plurinacional</div>
        <div class="vis-kpi-val">${pluri.p50} <span class="c-muted" style="font-size:11px">esc.</span></div>
        <div class="vis-kpi-sub">P(≥176): <strong>${formatPct(probs.pluri_no_junts, 1)}</strong> · c/Junts ${formatPct(probs.pluri_with_junts, 1)}</div>
      </div>
      <div class="vis-kpi">
        <div class="vis-kpi-label">1ª fuerza (${top1?.party || '—'})</div>
        <div class="vis-kpi-val">+${gap} <span class="c-muted" style="font-size:11px">vs ${top2?.party || ''}</span></div>
        <div class="vis-kpi-sub">P(PP 1º): <strong>${formatPct(probs.pp_first, 1)}</strong></div>
      </div>
    </div>

    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">${esc(opts.cardTitle || 'Hemiciclo Congreso · 350 escaños (LOREG 2026)')}</span>
        <span class="vis-card-sub">${nat.isSim ? `SIM · ${formatInt(nat.iterations)} MC` : 'ENSEMBLE · BASE 29-N'} · ${isAscii ? 'ASCII' : 'SVG'}</span>
      </div>
      <div id="vis-hemi-mount"></div>
    </div>

    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Mayorías parlamentarias (umbral 176)</span>
        <span class="vis-card-sub">mediana p50 + IC 90%</span>
      </div>
      ${majBlockHtml}
    </div>
  `;

  if (isAscii) {
    renderAsciiHemicycle($('#vis-hemi-mount'), seats, { totalSeats, highlightSet: opts.highlightSet || null });
  } else if (opts.highlightSet) {
    renderCoalitionHemicycle($('#vis-hemi-mount'), seats, opts.highlightSet, totalSeats);
  } else {
    renderHemicycle($('#vis-hemi-mount'), seats, totalSeats);
  }
}

function renderCoalitionHemicycle(container, seatsMap, membersSet, totalSeats = 350) {
  renderHemicycle(container, seatsMap, totalSeats);
  // Atenuar círculos que no pertenecen a la coalición analizada
  const entries = Object.entries(seatsMap)
    .filter(([, s]) => s > 0)
    .sort((a, b) => partyMeta(a[0]).lr - partyMeta(b[0]).lr);
  const circles = container.querySelectorAll('circle');
  let idx = 0;
  for (const [party, count] of entries) {
    const inCoal = membersSet.has(party);
    for (let k = 0; k < count && idx < circles.length; k++, idx++) {
      if (!inCoal) circles[idx].setAttribute('opacity', '0.16');
      else {
        circles[idx].setAttribute('stroke', '#ffffff');
        circles[idx].setAttribute('stroke-width', '0.55');
      }
    }
  }
}

function buildSpainMapUnits() {
  const b = state.bundle;
  return state.elections.provinces.map(p => {
    const pred = b.provinces?.[p.code];
    const sh = pred?.shares || {};
    const ranked = Object.entries(sh).sort((a, b2) => b2[1] - a[1]);
    const margin = ranked.length >= 2 ? ranked[0][1] - ranked[1][1] : 0;
    return {
      id: p.code,
      name: p.name,
      sub: `${CCAA_SHORT[p.ccaa] || p.ccaa} · ${p.seats} escaños`,
      seatsTotal: p.seats,
      turnout: pred?.turnout ?? 79.5,
      shares: sh,
      winner: pred?.winner || ranked[0]?.[0] || 'PP',
      margin,
      targetScore: pred?.uncertainty ?? 0,
      profile: (pred?.uncertainty ?? 0) >= 25 ? 'Disputada' : ((pred?.uncertainty ?? 0) >= 10 ? 'Competida' : 'Consolidada'),
      socio: p.socio || {},
      predMeta: pred
    };
  });
}

function renderViewportSpainMap(opts = {}) {
  const { mode = 'winner', focusParty = 'PP', selectedId = null, provDetailHtml = '' } = opts;
  const isAscii = state.renderMode === 'ascii';
  const labelMode = mode === 'party' ? `voto ${partyLabel(focusParty)}` : (mode === 'uncertainty' ? 'incertidumbre' : 'ganador');
  setVisHeader(`map · 52-provincias (${labelMode})`, 'map');

  const stage = $('#vis-stage');
  stage.innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">España · 52 circunscripciones (${esc(labelMode)})</span>
        <span class="vis-card-sub">${isAscii ? 'ASCII RASTER' : 'SVG TOPOJSON'} · clic → prov</span>
      </div>
      ${isAscii ? `<div id="vis-map-mount"></div>` : `
        <div class="map-stage" id="vis-map-stage">
          <div id="vis-map-mount"></div>
          <div class="map-tooltip" id="vis-map-tooltip" hidden></div>
        </div>
        <div class="map-legend" id="vis-map-legend"></div>
      `}
    </div>
    ${provDetailHtml ? `<div class="vis-card">${provDetailHtml}</div>` : ''}
  `;

  const units = buildSpainMapUnits();
  const onSelect = (provCode) => {
    const prov = state.elections.provinces.find(p => p.code === provCode);
    if (prov) executeCommand(`prov ${prov.name}`);
  };

  if (isAscii) {
    renderAsciiSpainMap($('#vis-map-mount'), state.topo, units, { mode, focusParty, selectedId, onSelect });
  } else {
    renderSpainMap($('#vis-map-mount'), $('#vis-map-legend'), state.topo, units, {
      mode, focusParty, selectedId, tooltipEl: $('#vis-map-tooltip'), onSelect
    });
  }
}

function renderViewportValenciaMap(opts = {}) {
  const { mode = 'winner', focusParty = 'PP', selectedId = null } = opts;
  const isAscii = state.renderMode === 'ascii';
  setVisHeader(`map · valencia-584-secciones`, 'map');
  const stage = $('#vis-stage');
  stage.innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">València · 584 secciones censales (INE)</span>
        <span class="vis-card-sub">${mode === 'party' ? partyLabel(focusParty) : 'ganador'} · ${isAscii ? 'ASCII' : 'SVG'}</span>
      </div>
      ${isAscii ? `<div id="vis-val-mount"></div>` : `
        <div class="map-stage" id="vis-val-stage">
          <div id="vis-val-mount"></div>
          <div class="map-tooltip" id="vis-val-tooltip" hidden></div>
        </div>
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
      id: s.t,
      name: `Sección ${s.d}-${s.s}`,
      sub: `${s.dn} · INE ${s.t}`,
      turnout: pred?.turnout ?? 79,
      shares: sh,
      winner: pred?.winner || ranked[0]?.[0] || 'PP',
      margin: pred?.margin ?? 0,
      targetScore: pred?.uncertainty ?? 0,
      profile: (pred?.uncertainty ?? 0) >= 25 ? 'Alta incertidumbre' : ((pred?.uncertainty ?? 0) >= 10 ? 'Competida' : 'Sólida'),
      socio: s.socio || {},
      predMeta: pred
    };
  });

  const onSelect = (secId) => {
    const u = units.find(x => x.id === secId);
    if (!u) return;
    const top = Object.entries(u.shares).sort((a, b2) => b2[1] - a[1]).slice(0, 5);
    appendEntry(`# sección ${u.id} (${u.sub})`, `
      <div class="tty-kv-grid">
        ${top.map(([p, v]) => `<div class="tty-kv"><span>${partyBadge(p)}</span><strong>${formatPct(v, 1)}</strong></div>`).join('')}
        <div class="tty-kv"><span class="c-muted">Participación</span><span>${formatPct(u.turnout, 1)}</span></div>
        ${u.socio?.renta_hh ? `<div class="tty-kv"><span class="c-muted">Renta hogar</span><span>${formatInt(u.socio.renta_hh)} €</span></div>` : ''}
      </div>
    `);
  };

  if (isAscii) {
    renderAsciiValenciaMap($('#vis-val-mount'), state.valencia, units, { mode, focusParty, onSelect });
  } else {
    renderValenciaMap($('#vis-val-mount'), $('#vis-val-legend'), state.valencia, units, {
      mode, focusParty, selectedId, tooltipEl: $('#vis-val-tooltip'), onSelect
    });
  }
}

function renderViewportSeries(parties = ['PP', 'PSOE', 'VOX', 'FA', 'SUMAR', 'SALF']) {
  const isAscii = state.renderMode === 'ascii';
  setVisHeader(`timeseries · ${state.bundle.forecast_timeseries.length} cortes`, 'series');
  const stage = $('#vis-stage');
  stage.innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Serie temporal de encuestas y tendencia (2023–2026)</span>
        <span class="vis-card-sub">${formatInt(state.polls.polls.length)} encuestas · ${isAscii ? 'BRAILLE 2×4' : 'SVG'}</span>
      </div>
      <div id="vis-series-mount"></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Últimas encuestas publicadas</span>
        <span class="vis-card-sub">spain_polls.json</span>
      </div>
      <div class="tty-table-wrap">
        <table class="tty-table">
          <thead>
            <tr>
              <th>Fecha</th><th>Casa</th><th class="num">PP</th><th class="num">PSOE</th><th class="num">VOX</th><th class="num">FA/Sum</th>
            </tr>
          </thead>
          <tbody>
            ${state.polls.polls.slice(0, 8).map(p => `
              <tr>
                <td class="c-muted">${esc(p.date)}</td>
                <td>${esc(p.firm)}</td>
                <td class="num c-blue">${formatDec(p.v.PP, 1)}</td>
                <td class="num c-red">${formatDec(p.v.PSOE, 1)}</td>
                <td class="num c-green">${formatDec(p.v.VOX, 1)}</td>
                <td class="num">${formatDec(p.v.FA ?? p.v.SUMAR, 1)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
  if (isAscii) renderAsciiBrailleSeries($('#vis-series-mount'), state.bundle.forecast_timeseries, parties);
  else renderForecastSeriesChart($('#vis-series-mount'), state.bundle.forecast_timeseries, parties);
}

function renderViewportMC() {
  const nat = getActiveNationalData();
  const isAscii = state.renderMode === 'ascii';
  setVisHeader(`montecarlo · ${formatInt(nat.iterations)} sims`, 'mc');
  const stage = $('#vis-stage');
  stage.innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Distribución Monte Carlo · Bloques parlamentarios</span>
        <span class="vis-card-sub">${formatInt(nat.iterations)} iter. · ${state.simMethod} · ${isAscii ? 'ASCII' : 'SVG'}</span>
      </div>
      <div id="vis-mc-ppvox"></div>
      <div style="height:10px"></div>
      <div id="vis-mc-pluri"></div>
    </div>
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Hemiciclo mediano (p50)</span>
        <span class="vis-card-sub">${nat.isSim ? 'Escenario simulado' : 'Baseline 29-N 2026'}</span>
      </div>
      <div id="vis-mc-hemi"></div>
    </div>
  `;
  if (isAscii) {
    renderAsciiHistogram($('#vis-mc-ppvox'), nat.blocks.pp_vox, { title: 'Bloque PP + VOX', color: '#58a6ff', majorityLine: 176 });
    renderAsciiHistogram($('#vis-mc-pluri'), nat.blocks.pluri, { title: 'Bloque Plurinacional (sin Junts)', color: '#e0484d', majorityLine: 176 });
    renderAsciiHemicycle($('#vis-mc-hemi'), getActiveSeatsMap(), { totalSeats: 350 });
  } else {
    renderMCHistogram($('#vis-mc-ppvox'), nat.blocks.pp_vox, { title: 'Bloque PP + VOX', color: '#3b8eea', majorityLine: 176 });
    renderMCHistogram($('#vis-mc-pluri'), nat.blocks.pluri, { title: 'Bloque Plurinacional (sin Junts)', color: '#e0484d', majorityLine: 176 });
    renderHemicycle($('#vis-mc-hemi'), getActiveSeatsMap(), 350);
  }
}

function renderViewportShap(partyCode) {
  const items = state.bundle.explainability?.[partyCode] || [];
  const prof = state.bundle.voter_profiles?.[partyCode];
  const isAscii = state.renderMode === 'ascii';
  setVisHeader(`shap + mrp · ${partyLabel(partyCode)}`, 'shap');
  const stage = $('#vis-stage');

  const profBar = (label, val, col) => {
    if (isAscii) {
      const w = 10;
      const n = Math.round((Math.min(100, val) / 100) * w);
      return `<div class="profile-ascii-row"><span class="c-soft">${esc(label.padEnd(11, ' '))}</span> <span style="color:${col}">${'█'.repeat(n)}</span><span class="c-dim">${'░'.repeat(w - n)}</span> <span>${formatDec(val, 1)}%</span></div>`;
    }
    return `
      <div class="profile-bar-row">
        <span class="c-soft">${esc(label)}</span>
        <div class="ascii-bar-track" style="width:100%"><span class="ascii-bar-fill" style="width:${Math.min(100, val).toFixed(1)}%;background:${col}"></span></div>
        <span class="num">${formatDec(val, 1)}%</span>
      </div>
    `;
  };

  const pCol = partyColor(partyCode);
  stage.innerHTML = `
    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Explicabilidad SHAP · ${esc(partyLabel(partyCode))}</span>
        <span class="vis-card-sub">GBDT · 36.512 secciones INE · ${isAscii ? 'ASCII' : 'SVG'}</span>
      </div>
      <div id="vis-shap-mount"></div>
    </div>
    ${prof ? `
      <div class="vis-card">
        <div class="vis-card-head">
          <span class="vis-card-title">Perfil ecológico MRP · ${esc(partyLabel(partyCode))}</span>
          <span class="vis-card-sub">renta ${formatInt(prof.renta_media_hogar)} € · edad ${formatDec(prof.edad_media, 1)} años</span>
        </div>
        <div class="profile-grid">
          <div class="profile-block">
            <div class="profile-head">Edad</div>
            ${profBar('18–34', prof.edad.jovenes_18_34, pCol)}
            ${profBar('35–64', prof.edad.adultos_35_64, pCol)}
            ${profBar('≥ 65', prof.edad.mayores_65, pCol)}
          </div>
          <div class="profile-block">
            <div class="profile-head">Renta hogar</div>
            ${profBar('Baja', prof.renta.baja, pCol)}
            ${profBar('Media', prof.renta.media, pCol)}
            ${profBar('Alta', prof.renta.alta, pCol)}
          </div>
          <div class="profile-block">
            <div class="profile-head">Hábitat</div>
            ${profBar('Rural', prof.habitat.rural, pCol)}
            ${profBar('Intermedio', prof.habitat.intermedio, pCol)}
            ${profBar('Gran ciudad', prof.habitat.gran_ciudad, pCol)}
          </div>
          <div class="profile-block">
            <div class="profile-head">Estudios</div>
            ${profBar('Superiores', prof.estudios.superiores, pCol)}
            ${profBar('Resto', prof.estudios.sin_superiores, pCol)}
          </div>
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
  const isAscii = state.renderMode === 'ascii';
  setVisHeader(`backtest · oos 2015–2026`, 'oos');

  const models = [
    { key: 'baseline', label: 'Baseline' },
    { key: 'structural', label: 'Estructural' },
    { key: 'mrp', label: 'MRP Censal' },
    { key: 'ml', label: 'GBDT (SHAP)' },
    { key: 'ensemble', label: 'Ensemble Final' }
  ];

  const rowsHtml = v29.rows.slice(0, 8).map(r => {
    const errSeats = r.jul25_seats - r.real_seats;
    const cls = Math.abs(errSeats) <= 3 ? 'c-green' : (Math.abs(errSeats) <= 6 ? 'c-amber' : 'c-red');
    return `
      <tr>
        <td>${partyBadge(r.code)}</td>
        <td class="num c-bold">${r.real_seats}</td>
        <td class="num">${r.jul25_seats} <span class="c-muted">[${r.jul25_seats_ci[0]}–${r.jul25_seats_ci[1]}]</span></td>
        <td class="num ${cls}">${errSeats > 0 ? '+' : ''}${errSeats}</td>
        <td class="num">${r.in_vote_ci90 ? '<span class="c-green">IN</span>' : '<span class="c-amber">OUT</span>'}</td>
      </tr>
    `;
  }).join('');

  const modelsBlock = isAscii
    ? renderAsciiBarMeter(models.map(m => {
        const val = bt.summary[m.key].province_mae_pp;
        return {
          label: m.label,
          val,
          max: 2.5,
          color: m.key === 'ensemble' ? '#3fb950' : '#58a6ff',
          bold: m.key === 'ensemble',
          text: `${formatDec(val, 2)} pp`
        };
      }))
    : `
      <div class="block-meter">
        ${models.map(m => {
          const val = bt.summary[m.key].province_mae_pp;
          const pct = Math.min(100, (val / 2.5) * 100);
          const col = m.key === 'ensemble' ? '#3fb950' : '#58a6ff';
          return `
            <div class="block-row" style="grid-template-columns:138px minmax(0,1fr) 60px">
              <span class="${m.key === 'ensemble' ? 'c-bold' : 'c-soft'}">${m.label}</span>
              <div class="block-track">
                <div class="block-fill" style="width:${pct.toFixed(1)}%;background:${col}"></div>
              </div>
              <span class="num">${formatDec(val, 2)} pp</span>
            </div>
          `;
        }).join('')}
      </div>
    `;

  $('#vis-stage').innerHTML = `
    <div class="vis-kpi-row">
      <div class="vis-kpi">
        <div class="vis-kpi-label">MAE Provincial OOS</div>
        <div class="vis-kpi-val c-green">${formatDec(bt.summary.ensemble.province_mae_pp, 2)} <span class="c-muted" style="font-size:11px">pp</span></div>
        <div class="vis-kpi-sub">sección: ${formatDec(bt.summary.ensemble.section_mae_pp, 2)} pp</div>
      </div>
      <div class="vis-kpi">
        <div class="vis-kpi-label">Cobertura IC 90%</div>
        <div class="vis-kpi-val">${formatDec(bt.summary.ensemble.ci90_coverage_pct, 1)}%</div>
        <div class="vis-kpi-sub">calibración empírica OOS</div>
      </div>
      <div class="vis-kpi">
        <div class="vis-kpi-label">29-N Ciego (Jul-25)</div>
        <div class="vis-kpi-val c-blue">${v29.blind_jul25.winner_hits}/${v29.blind_jul25.winner_total}</div>
        <div class="vis-kpi-sub">provincias acertadas · MAE ${formatDec(v29.blind_jul25.province_mae_pp, 2)} pp</div>
      </div>
    </div>

    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Comparativa de modelos OOS (MAE provincial, menor es mejor)</span>
        <span class="vis-card-sub">5 elecciones · 2015–2023</span>
      </div>
      ${modelsBlock}
    </div>

    <div class="vis-card">
      <div class="vis-card-head">
        <span class="vis-card-title">Validación ciega 29-N 2026 (Real vs Pronóstico)</span>
        <span class="vis-card-sub">Participación real ${formatPct(v29.turnout_real_pct, 2)}</span>
      </div>
      <div class="tty-table-wrap">
        <table class="tty-table">
          <thead>
            <tr><th>Partido</th><th class="num">Real</th><th class="num">Prev. [IC90]</th><th class="num">Δ</th><th class="num">Voto CI90</th></tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;
}

/* ============================================================================
 * COMANDOS DE LA TERMINAL (STDOUT + VIEWPORT SYNC)
 * ========================================================================== */

function formatInlineSeatStrip(seatsMap) {
  const ordered = Object.entries(seatsMap)
    .filter(([, s]) => s > 0)
    .sort((a, b) => partyMeta(a[0]).lr - partyMeta(b[0]).lr);
  const total = ordered.reduce((acc, [, s]) => acc + s, 0) || 350;
  const WIDTH = 58;
  const cells = [];
  let acc = 0;
  for (const [p, s] of ordered) {
    const start = Math.round((acc / total) * WIDTH);
    acc += s;
    const end = Math.round((acc / total) * WIDTH);
    const col = partyColor(p);
    for (let i = start; i < end && cells.length < WIDTH; i++) cells.push({ col, p, s });
  }
  while (cells.length < WIDTH && ordered.length) {
    const last = ordered[ordered.length - 1];
    cells.push({ col: partyColor(last[0]), p: last[0], s: last[1] });
  }
  const mid = Math.floor(WIDTH / 2);
  const bar = cells.map((c, i) => {
    const ch = i === mid ? '┃' : '█';
    const col = i === mid ? '#ffffff' : c.col;
    return `<span style="color:${col}" title="${partyLabel(c.p)}: ${c.s} escaños">${ch}</span>`;
  }).join('');
  return `<pre class="ascii-inline-strip" title="Izquierda → derecha · ┃ = 176">${bar}</pre>`;
}

function cmdForecast(raw) {
  const nat = getActiveNationalData();
  const seatsMap = getActiveSeatsMap();
  const votesMap = Object.fromEntries(nat.parties.map(p => [p.party, p.vote_mean]));
  const totalV = Object.values(votesMap).reduce((a, b) => a + b, 0) || 100;
  const idx = computeElectoralIndices(votesMap, seatsMap, totalV);

  const maxSeats = Math.max(1, ...nat.parties.map(p => p.seats_p50));
  const BAR_W = 14;
  const rows = nat.parties.filter(p => p.seats_p50 > 0 || p.vote_mean >= 1.0).map(p => {
    const filled = Math.round((p.seats_p50 / maxSeats) * BAR_W);
    const barHtml = `<span style="color:${partyColor(p.party)}">${'█'.repeat(filled)}</span><span class="c-dim">${'░'.repeat(BAR_W - filled)}</span>`;
    const shock = state.simSwings[p.party];
    const shockBadge = shock ? ` <span class="${shock > 0 ? 'c-green' : 'c-red'}">(${shock > 0 ? '+' : ''}${formatDec(shock, 1)})</span>` : '';
    return `
      <tr>
        <td><button type="button" class="party-btn" data-run="shap ${esc(p.party)}" title="Ver SHAP de ${esc(partyLabel(p.party))}">${partyBadge(p.party)}</button>${shockBadge}</td>
        <td class="num">${formatDec(p.vote_mean, 2)}%</td>
        <td class="num c-bold">${p.seats_p50}</td>
        <td class="num c-muted">[${p.seats_p5}–${p.seats_p95}]</td>
        <td>${barHtml}</td>
      </tr>
    `;
  }).join('');

  const html = `
    <div class="tty-sec-head">
      <span>${nat.isSim ? 'ESCENARIO SIMULADO · CONGRESO 350' : 'PRONÓSTICO NACIONAL · CONGRESO 350 (BASE 29-N 2026)'}</span>
      <span class="tty-sec-meta">${nat.isSim ? `${formatInt(nat.iterations)} MC · ${nat.elapsedMs} ms` : 'Ensemble Log-Odds + MRP + GBDT'}</span>
    </div>
    ${formatInlineSeatStrip(seatsMap)}
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead>
          <tr><th>Partido</th><th class="num">Voto %</th><th class="num">Esc p50</th><th class="num">IC 90%</th><th>Peso</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="tty-kv-grid">
      <div class="tty-kv"><span class="c-muted">PP + VOX</span><span><strong>${nat.blocks.pp_vox.p50}</strong> esc · P(≥176) <strong class="${nat.probabilities.pp_vox >= 50 ? 'c-green' : 'c-amber'}">${formatPct(nat.probabilities.pp_vox, 1)}</strong></span></div>
      <div class="tty-kv"><span class="c-muted">Plurinacional</span><span><strong>${nat.blocks.pluri.p50}</strong> esc · P(≥176) <strong>${formatPct(nat.probabilities.pluri_no_junts, 1)}</strong></span></div>
      <div class="tty-kv"><span class="c-muted">ENP (votos / esc.)</span><span>${formatDec(idx.enpVotes, 2)} / ${formatDec(idx.enpSeats, 2)}</span></div>
      <div class="tty-kv"><span class="c-muted">Gallagher LSq</span><span>${formatDec(idx.gallagher, 2)}</span></div>
    </div>
    <div class="tty-note">Siguiente: ${cmdButton('map')} · ${cmdButton('prov madrid')} · ${cmdButton('swing PP +2 PSOE -1')} · ${cmdButton('pact PP+VOX')}</div>
  `;

  appendEntry(raw, html);
  renderViewportHemicycle();
}

function cmdMap(raw, args) {
  const a0 = normStr(args[0] || '');
  const a1 = (args[1] || '').toUpperCase();

  if (a0 === 'valencia' || a0 === 'vlc') {
    const mode = args[1] && PARTY_CODES.includes(a1) ? 'party' : 'winner';
    const focusParty = mode === 'party' ? a1 : 'PP';
    const counts = {};
    for (const pred of Object.values(state.bundle.valencia_sections || {})) {
      counts[pred.winner] = (counts[pred.winner] || 0) + 1;
    }
    const summary = Object.entries(counts).sort((a, b) => b[1] - a[1])
      .map(([p, n]) => `${partyBadge(p)} <strong>${n}</strong>`).join(' &nbsp;·&nbsp; ');
    appendEntry(raw, `
      <div class="tty-sec-head"><span>MAPA CENSAL · VALÈNCIA (584 SECCIONES INE)</span><span class="tty-sec-meta">haz clic en cualquier sección del viewport</span></div>
      <p class="tty-line">Secciones ganadas: ${summary}</p>
      <div class="tty-note">Prueba también: ${cmdButton('map valencia PSOE')} · ${cmdButton('map')} · ${cmdButton('map uncertainty')}</div>
    `);
    renderViewportValenciaMap({ mode, focusParty });
    return;
  }

  let mode = 'winner';
  let focusParty = 'PP';
  if (a0 === 'uncertainty' || a0 === 'riesgo' || a0 === 'vuelco') {
    mode = 'uncertainty';
  } else if (a0 === 'party' && PARTY_CODES.includes(a1)) {
    mode = 'party';
    focusParty = a1;
  } else if (PARTY_CODES.includes((args[0] || '').toUpperCase())) {
    mode = 'party';
    focusParty = args[0].toUpperCase();
  }

  const units = buildSpainMapUnits();
  const winCount = {};
  for (const u of units) winCount[u.winner] = (winCount[u.winner] || 0) + 1;

  const closest = [...units].sort((a, b) => a.margin - b.margin).slice(0, 6);
  const html = `
    <div class="tty-sec-head">
      <span>MAPA ELECTORAL · 52 PROVINCIAS (${mode === 'party' ? partyLabel(focusParty) : mode.toUpperCase()})</span>
      <span class="tty-sec-meta">clic en el mapa para inspeccionar</span>
    </div>
    <p class="tty-line">Provincias ganadas: ${Object.entries(winCount).sort((a, b) => b[1] - a[1]).map(([p, c]) => `${partyBadge(p)} <strong>${c}</strong>`).join(' &nbsp;·&nbsp; ')}</p>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Provincias más reñidas</th><th>CCAA</th><th class="num">Esc.</th><th>1º</th><th class="num">Margen</th></tr></thead>
        <tbody>
          ${closest.map(u => `
            <tr>
              <td>${cmdButton(`prov ${u.name}`, u.name)}</td>
              <td class="c-muted">${esc(u.sub.split('·')[0].trim())}</td>
              <td class="num">${u.seatsTotal}</td>
              <td>${partyBadge(u.winner)}</td>
              <td class="num c-amber">+${formatDec(u.margin, 1)} pp</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
    <div class="tty-note">Modos: ${cmdButton('map winner')} · ${cmdButton('map uncertainty')} · ${cmdButton('map PSOE')} · ${cmdButton('map valencia')}</div>
  `;

  appendEntry(raw, html);
  renderViewportSpainMap({ mode, focusParty });
}

function findProvince(query) {
  const q = normStr(query);
  if (!q) return null;
  const provs = state.elections.provinces;
  const aliases = {
    'barna': '08', 'bcn': '08', 'mad': '28', 'vlc': '46',
    'vizcaya': '48', 'guipuzcoa': '20', 'alava': '01',
    'gerona': '17', 'lerida': '25', 'orense': '32', 'la coruna': '15',
    'baleares': '07', 'illes balears': '07', 'mallorca': '07',
    'tenerife': '38', 'gran canaria': '35'
  };
  if (aliases[q]) return provs.find(p => p.code === aliases[q]);
  const byCode = provs.find(p => p.code === q.padStart(2, '0'));
  if (byCode) return byCode;
  const exact = provs.find(p => normStr(p.name) === q);
  if (exact) return exact;
  return provs.find(p => normStr(p.name).includes(q)) || null;
}

function computeLastSeatMargin(votesObj, seats) {
  // Calcula cuántos puntos porcentuales separan al último escaño adjudicado del siguiente aspirante
  const valid = Object.entries(votesObj).filter(([, v]) => v >= 3.0);
  if (!valid.length) return null;
  const quots = [];
  for (const [p, v] of valid) {
    for (let d = 1; d <= seats + 1; d++) {
      quots.push({ party: p, q: v / d, div: d, share: v });
    }
  }
  quots.sort((a, b) => b.q - a.q);
  const lastWon = quots[seats - 1];
  const firstLost = quots[seats];
  if (!lastWon || !firstLost) return null;
  const neededShare = lastWon.q * firstLost.div;
  const diffPp = Math.max(0, neededShare - firstLost.share);
  return { winner: lastWon.party, challenger: firstLost.party, diffPp };
}

function cmdProv(raw, args) {
  const query = args.join(' ').trim();
  if (!query) {
    const sample = state.elections.provinces.slice(0, 10).map(p => cmdButton(`prov ${p.name}`, `${p.code}:${p.name}`)).join(' · ');
    appendEntry(raw, `<p class="tty-line">Uso: <span class="c-cyan">prov &lt;nombre|código INE&gt;</span> (ej. ${cmdButton('prov madrid')}, ${cmdButton('prov 08')}, ${cmdButton('prov valencia')})</p><p class="tty-note">${sample} ...</p>`);
    return;
  }

  const prov = findProvince(query);
  if (!prov) {
    appendEntry(raw, `<p class="tty-err">Provincia no encontrada: "${esc(query)}". Prueba con ${cmdButton('prov madrid')}, ${cmdButton('prov barcelona')} o ${cmdButton('prov sevilla')}.</p>`);
    return;
  }

  const pred = state.bundle.provinces?.[prov.code];
  const shares = pred?.shares || {};
  const seats = pred?.seats || {};
  const ranked = Object.entries(shares).sort((a, b) => b[1] - a[1]);
  const marginInfo = computeLastSeatMargin(shares, prov.seats);
  const loregNote = prov.code === '28'
    ? ' · <span class="c-amber">LOREG 2026: +1 escaño (37→38)</span>'
    : (prov.code === '11' ? ' · <span class="c-amber">LOREG 2026: −1 escaño (9→8)</span>' : '');

  const rows = ranked.map(([p, sh]) => {
    const st = seats[p] || { p50: 0, p5: 0, p95: 0 };
    return `
      <tr>
        <td>${partyBadge(p)}</td>
        <td class="num">${formatDec(sh, 2)}%</td>
        <td class="num c-bold">${st.p50}</td>
        <td class="num c-muted">[${st.p5}–${st.p95}]</td>
      </tr>
    `;
  }).join('');

  const s = prov.socio || {};
  const html = `
    <div class="tty-sec-head">
      <span>CIRCUNSCRIPCIÓN ${prov.code} · ${esc(prov.name.toUpperCase())} (${prov.seats} ESC.)</span>
      <span class="tty-sec-meta">${esc(CCAA_SHORT[prov.ccaa] || prov.ccaa)}${loregNote}</span>
    </div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Partido</th><th class="num">Voto %</th><th class="num">Esc p50</th><th class="num">IC 90%</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${marginInfo ? `<p class="tty-line"><span class="c-amber">Último escaño (#${prov.seats}):</span> ganado por ${partyBadge(marginInfo.winner)}; ${partyBadge(marginInfo.challenger)} a <strong class="c-amber">+${formatDec(marginInfo.diffPp, 2)} pp</strong> de arrebatarlo (D'Hondt).</p>` : ''}
    <div class="tty-kv-grid">
      <div class="tty-kv"><span class="c-muted">Participación</span><span>${formatPct(pred?.turnout, 1)}</span></div>
      <div class="tty-kv"><span class="c-muted">Renta hogar INE</span><span>${formatInt(s.renta_hh)} €</span></div>
      <div class="tty-kv"><span class="c-muted">Edad media</span><span>${formatDec(s.edad, 1)} años</span></div>
      <div class="tty-kv"><span class="c-muted">Gini / Densidad</span><span>${formatDec(s.gini, 1)} / ${formatInt(s.dens)} hab/km²</span></div>
    </div>
  `;

  const detailCard = `
    <div class="vis-card-head">
      <span class="vis-card-title">${esc(prov.name)} · ${prov.seats} escaños</span>
      <span class="vis-card-sub">Participación ${formatPct(pred?.turnout, 1)}</span>
    </div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Partido</th><th class="num">Voto %</th><th class="num">Esc p50</th><th class="num">IC 90%</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;

  appendEntry(raw, html);
  renderViewportSpainMap({ mode: 'winner', selectedId: prov.code, provDetailHtml: detailCard });
}

async function cmdSwing(raw, args) {
  if (!args.length) {
    const active = Object.entries(state.simSwings).filter(([, v]) => Math.abs(v) > 1e-6);
    appendEntry(raw, `
      <p class="tty-line">Uso: <span class="c-cyan">swing &lt;PARTIDO&gt; &lt;±pp&gt; [&lt;PARTIDO2&gt; &lt;±pp&gt; ...]</span> · o <span class="c-cyan">swing reset</span></p>
      <p class="tty-note">Activos: ${active.length ? active.map(([p, v]) => `${partyBadge(p)} <strong>${formatSigned(v, 1)}</strong>`).join(', ') : 'ninguno (baseline 29-N)'}</p>
      <p class="tty-note">Ejemplo: ${cmdButton('swing PP +2 PSOE -1.5')} · ${cmdButton('swing VOX +3 PP -2')}</p>
    `);
    return;
  }

  if (normStr(args[0]) === 'reset' || normStr(args[0]) === 'clear') {
    state.simSwings = {};
    updatePromptBadge();
    if (!hasActiveScenario()) {
      state.simResult = null;
      appendEntry(raw, `<p class="tty-ok">Choques de voto reiniciados al baseline 29-N 2026.</p>`);
      renderViewportHemicycle();
      return;
    }
  } else {
    const parsed = [];
    for (let i = 0; i < args.length; i += 2) {
      const party = (args[i] || '').toUpperCase();
      const val = parseFloat(String(args[i + 1] || '').replace(',', '.'));
      if (!PARTIES[party] || Number.isNaN(val)) {
        appendEntry(raw, `<p class="tty-err">Sintaxis inválida cerca de "${esc(args[i] || '')} ${esc(args[i + 1] || '')}". Ejemplo: <span class="c-cyan">swing PP +2 PSOE -1.5</span></p>`);
        return;
      }
      const clamped = Math.max(-15, Math.min(15, val));
      state.simSwings[party] = clamped;
      parsed.push([party, clamped]);
    }
    updatePromptBadge();
  }

  const entry = appendEntry(raw, `<p class="c-muted">Ejecutando 5.000 simulaciones Monte Carlo en Web Worker (52 provincias · ${state.simMethod})...</p>`);
  try {
    const res = await runWorkerMonteCarlo(5000);
    const baseByP = Object.fromEntries(state.bundle.national.parties.map(p => [p.party, p]));
    const rows = res.partySummaries
      .filter(r => r.p50 > 0 || (baseByP[r.party]?.seats_p50 || 0) > 0)
      .sort((a, b) => b.p50 - a.p50)
      .map(r => {
        const bSeat = baseByP[r.party]?.seats_p50 || 0;
        const delta = r.p50 - bSeat;
        const cls = delta > 0 ? 'c-green' : (delta < 0 ? 'c-red' : 'c-muted');
        return `
          <tr>
            <td>${partyBadge(r.party)}</td>
            <td class="num">${formatDec(r.voteMean, 2)}%</td>
            <td class="num c-muted">${bSeat}</td>
            <td class="num c-bold">${r.p50}</td>
            <td class="num ${cls}">${delta > 0 ? '+' : ''}${delta}</td>
            <td class="num c-muted">[${r.p5}–${r.p95}]</td>
          </tr>
        `;
      }).join('');

    const block = entry.querySelector('.tty-block');
    block.innerHTML = `
      <div class="tty-sec-head">
        <span>SIMULACIÓN MONTE CARLO COMPLETA</span>
        <span class="tty-sec-meta">${formatInt(res.iterations)} sims en ${res.elapsedMs} ms</span>
      </div>
      <div class="tty-table-wrap">
        <table class="tty-table">
          <thead><tr><th>Partido</th><th class="num">Voto %</th><th class="num">Base</th><th class="num">Sim p50</th><th class="num">Δ Esc</th><th class="num">IC 90%</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="tty-kv-grid">
        <div class="tty-kv"><span class="c-muted">PP + VOX</span><span><strong>${res.blocks.ppVox.p50}</strong> esc · P(≥176) <strong class="${res.probabilities.ppVox >= 50 ? 'c-green' : 'c-amber'}">${formatPct(res.probabilities.ppVox, 1)}</strong></span></div>
        <div class="tty-kv"><span class="c-muted">Plurinacional</span><span><strong>${res.blocks.pluri.p50}</strong> esc · P(≥176) <strong>${formatPct(res.probabilities.pluriNoJunts, 1)}</strong></span></div>
      </div>
      <div class="tty-note">Usa ${cmdButton('reset')} para volver al baseline 29-N o ${cmdButton('export json')} para guardar el escenario.</div>
    `;
    scrollTtyBottom();
    renderViewportMC();
  } catch (err) {
    entry.querySelector('.tty-block').innerHTML = `<p class="tty-err">Error en simulación: ${esc(err.message)}</p>`;
  }
}

async function cmdMob(raw, args) {
  const strata = state.bundle.mobilization_simulator?.strata || [];
  if (!args.length || normStr(args[0]) === 'list') {
    const rows = strata.map(s => `
      <tr>
        <td class="c-cyan">${s.id}</td>
        <td>${esc(s.label)}</td>
        <td class="num">${formatDec(s.censo_share_pct, 1)}%</td>
        <td class="num">${formatDec(s.base_turnout_pct, 1)}%</td>
        <td class="num">${state.simMob[s.id] ? formatSigned(state.simMob[s.id], 1) : '0.0 pp'}</td>
      </tr>
    `).join('');
    appendEntry(raw, `
      <div class="tty-sec-head"><span>ESTRATOS DE MOVILIZACIÓN (MRP CENSAL)</span><span class="tty-sec-meta">uso: mob jovenes +6 rural -3</span></div>
      <div class="tty-table-wrap"><table class="tty-table"><thead><tr><th>ID</th><th>Estrato</th><th class="num">Censo</th><th class="num">Part. base</th><th class="num">Delta</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="tty-note">Prueba: ${cmdButton('mob jovenes +8')} · ${cmdButton('mob rural +6 mayores_65 +4')}</div>
    `);
    return;
  }

  if (normStr(args[0]) === 'reset') {
    state.simMob = {};
    updatePromptBadge();
    if (!hasActiveScenario()) {
      state.simResult = null;
      appendEntry(raw, `<p class="tty-ok">Movilización reiniciada.</p>`);
      renderViewportHemicycle();
      return;
    }
  } else {
    for (let i = 0; i < args.length; i += 2) {
      const id = normStr(args[i]);
      const val = parseFloat(String(args[i + 1] || '').replace(',', '.'));
      if (!STRATA_IDS.includes(id) || Number.isNaN(val)) {
        appendEntry(raw, `<p class="tty-err">Estrato inválido "${esc(args[i] || '')}". Válidos: ${STRATA_IDS.join(', ')}</p>`);
        return;
      }
      state.simMob[id] = Math.max(-20, Math.min(20, val));
    }
    updatePromptBadge();
  }

  await cmdSwing(raw, ['PP', String(state.simSwings.PP || 0)]);
}

async function cmdMc(raw, args) {
  let iterations = 5000;
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (/^\d+$/.test(tok)) {
      iterations = Math.max(500, Math.min(20000, parseInt(tok, 10)));
    } else if (tok === '--method' && args[i + 1]) {
      const m = normStr(args[++i]);
      state.simMethod = m.startsWith('sainte') ? 'sainte-lague' : 'dhondt';
    } else if (tok === '--threshold' && args[i + 1]) {
      const t = parseFloat(args[++i]);
      if (!Number.isNaN(t)) state.simThreshold = Math.max(0, Math.min(10, t));
    } else if (tok === '--no-cis') {
      state.simExcludeCIS = true;
    } else if (tok === '--no-he') {
      state.simHouseEffects = false;
    }
  }
  updatePromptBadge();

  const entry = appendEntry(raw, `<p class="c-muted">Corriendo ${formatInt(iterations)} simulaciones (${state.simMethod}, umbral ${state.simThreshold}%${state.simExcludeCIS ? ', sin CIS' : ''})...</p>`);
  try {
    const res = await runWorkerMonteCarlo(iterations);
    const p = res.probabilities;
    entry.querySelector('.tty-block').innerHTML = `
      <div class="tty-sec-head">
        <span>MONTE CARLO · ${formatInt(res.iterations)} ITERACIONES</span>
        <span class="tty-sec-meta">${res.elapsedMs} ms · ${state.simMethod} · umbral ${formatDec(state.simThreshold, 1)}%</span>
      </div>
      <div class="tty-kv-grid">
        <div class="tty-kv"><span class="c-muted">P(PP mayoría abs.)</span><strong>${formatPct(p.ppAlone, 1)}</strong></div>
        <div class="tty-kv"><span class="c-muted">P(PP + VOX ≥ 176)</span><strong class="${p.ppVox >= 50 ? 'c-green' : 'c-amber'}">${formatPct(p.ppVox, 1)}</strong></div>
        <div class="tty-kv"><span class="c-muted">P(PP+VOX+SALF ≥ 176)</span><strong>${formatPct(p.ppVoxSalf, 1)}</strong></div>
        <div class="tty-kv"><span class="c-muted">P(Plurinacional ≥ 176)</span><strong>${formatPct(p.pluriNoJunts, 1)}</strong></div>
        <div class="tty-kv"><span class="c-muted">P(Pluri + Junts ≥ 176)</span><strong>${formatPct(p.pluriWithJunts, 1)}</strong></div>
        <div class="tty-kv"><span class="c-muted">P(PP 1ª fuerza)</span><strong>${formatPct(p.ppFirst, 1)}</strong></div>
      </div>
      <div class="tty-note">Prueba variaciones institucionales: ${cmdButton('mc 5000 --method sainte-lague')} · ${cmdButton('mc 5000 --threshold 0')} · ${cmdButton('mc 5000 --no-cis')}</div>
    `;
    scrollTtyBottom();
    renderViewportMC();
  } catch (err) {
    entry.querySelector('.tty-block').innerHTML = `<p class="tty-err">${esc(err.message)}</p>`;
  }
}

function cmdPact(raw, args) {
  const seats = getActiveSeatsMap();
  const power = computeCoalitionPower(seats, 176);

  if (!args.length) {
    const rows = Object.entries(seats)
      .sort((a, b) => b[1] - a[1])
      .map(([p, s]) => `
        <tr>
          <td>${partyBadge(p)}</td>
          <td class="num c-bold">${s}</td>
          <td class="num">${formatDec((s / 350) * 100, 1)}%</td>
          <td class="num c-cyan">${formatDec((power.shapley[p] || 0) * 100, 1)}%</td>
          <td class="num c-purple">${formatDec((power.banzhaf[p] || 0) * 100, 1)}%</td>
        </tr>
      `).join('');

    appendEntry(raw, `
      <div class="tty-sec-head"><span>PODER DE COALICIÓN · SHAPLEY-SHUBIK &amp; BANZHAF (CUOTA 176)</span><span class="tty-sec-meta">${power.mwcs?.length || 0} MWC halladas</span></div>
      <div class="tty-table-wrap">
        <table class="tty-table">
          <thead><tr><th>Partido</th><th class="num">Escaños</th><th class="num">Cuota</th><th class="num">Shapley</th><th class="num">Banzhaf</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="tty-note">Prueba pactos: ${cmdButton('pact PP+VOX')} · ${cmdButton('pact PSOE+FA+ERC+BILDU+PNV+BNG')} · ${cmdButton('pact PSOE+FA+ERC+BILDU+PNV+BNG+JUNTS')}</div>
    `);
    renderViewportHemicycle();
    return;
  }

  const rawExpr = args.join('+');
  const members = [...new Set(rawExpr.split(/[+,\s]+/).map(x => x.trim().toUpperCase()).filter(Boolean))];
  const invalid = members.filter(m => !PARTIES[m]);
  if (invalid.length) {
    appendEntry(raw, `<p class="tty-err">Partidos desconocidos: ${esc(invalid.join(', '))}</p>`);
    return;
  }

  const sumSeats = members.reduce((acc, m) => acc + (seats[m] || 0), 0);
  const gap = sumSeats - 176;
  const ideo = coalitionIdeologyMetrics(members, seats);
  const ok = sumSeats >= 176;

  appendEntry(raw, `
    <div class="tty-sec-head">
      <span>PACTÓMETRO · ${members.join(' + ')}</span>
      <span class="${ok ? 'c-green' : 'c-red'}">${ok ? `MAYORÍA ABSOLUTA (+${gap})` : `INSUFICIENTE (${gap} para 176)`}</span>
    </div>
    <p class="tty-line">${members.map(m => `${partyBadge(m)} <strong>${seats[m] || 0}</strong>`).join(' + ')} = <strong class="${ok ? 'c-green' : 'c-amber'}">${sumSeats} / 350 escaños</strong></p>
    <div class="tty-kv-grid">
      <div class="tty-kv"><span class="c-muted">Centro izq–der (0–10)</span><span>${formatDec(ideo.centerLR, 2)}</span></div>
      <div class="tty-kv"><span class="c-muted">Rango ideológico</span><span>${formatDec(ideo.rangeLR, 2)} pts</span></div>
      <div class="tty-kv"><span class="c-muted">Tensión territorial</span><span>${formatDec(ideo.rangeTerr, 2)} pts</span></div>
      <div class="tty-kv"><span class="c-muted">Diámetro 2D socios</span><span>${formatDec(ideo.spread2d, 2)}</span></div>
    </div>
  `);

  renderViewportHemicycle({
    title: `pact · ${members.join('+')}`,
    cardTitle: `Coalición ${members.join(' + ')} · ${sumSeats} escaños (${ok ? '≥ 176' : `${gap} vs 176`})`,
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
    const first = vals[0];
    const last = vals[vals.length - 1];
    const delta = last - first;
    // Muestreo de 20 puntos para sparkline limpio
    const step = Math.max(1, Math.floor(vals.length / 20));
    const sampled = vals.filter((_, i) => i % step === 0);
    return `
      <tr>
        <td>${partyBadge(p)}</td>
        <td class="num c-muted">${formatDec(first, 1)}%</td>
        <td class="num c-bold">${formatDec(last, 1)}%</td>
        <td class="num ${delta >= 0 ? 'c-green' : 'c-red'}">${formatSigned(delta, 1)}</td>
        <td style="color:${partyColor(p)};letter-spacing:1px">${sparkline(sampled)}</td>
      </tr>
    `;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>SERIE TEMPORAL 2023–2026</span><span class="tty-sec-meta">${ts.length} cortes · ${formatInt(state.polls.polls.length)} encuestas</span></div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Partido</th><th class="num">Inicio</th><th class="num">Último</th><th class="num">Tend.</th><th>Sparkline</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `);
  renderViewportSeries(list);
}

function cmdPolls(raw, args) {
  let limit = 12;
  let firmFilter = '';
  for (const a of args) {
    if (/^\d+$/.test(a)) limit = Math.max(1, Math.min(40, parseInt(a, 10)));
    else firmFilter = normStr(a);
  }

  let list = state.polls.polls;
  if (firmFilter) {
    list = list.filter(p => normStr(p.firm).includes(firmFilter) || normStr(p.media).includes(firmFilter));
  }
  const slice = list.slice(0, limit);
  const agg = aggregatePolls(state.polls.polls, state.polls.house_effects, { halfLifeDays: 30, applyHouseEffects: true, windowDays: 90 });

  const rows = slice.map(p => `
    <tr>
      <td class="c-muted">${esc(p.date)}</td>
      <td>${esc(p.firm)}</td>
      <td class="c-muted">${esc(p.media || '—')}</td>
      <td class="num c-blue">${formatDec(p.v.PP, 1)}</td>
      <td class="num c-red">${formatDec(p.v.PSOE, 1)}</td>
      <td class="num c-green">${formatDec(p.v.VOX, 1)}</td>
      <td class="num">${formatDec(p.v.FA ?? p.v.SUMAR, 1)}</td>
      <td class="num c-muted">${p.n ? formatInt(p.n) : '—'}</td>
    </tr>
  `).join('');

  appendEntry(raw, `
    <div class="tty-sec-head">
      <span>ENCUESTAS REALES (${formatInt(list.length)} registros${firmFilter ? ` · filtro "${esc(firmFilter)}"` : ''})</span>
      <span class="tty-sec-meta">Media 90d HE: PP ${formatDec(agg.means.PP, 1)}% · PSOE ${formatDec(agg.means.PSOE, 1)}% · VOX ${formatDec(agg.means.VOX, 1)}%</span>
    </div>
    ${slice.length ? `
      <div class="tty-table-wrap">
        <table class="tty-table">
          <thead><tr><th>Fecha</th><th>Casa</th><th>Medio</th><th class="num">PP</th><th class="num">PSOE</th><th class="num">VOX</th><th class="num">FA/Sum</th><th class="num">N</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    ` : `<p class="tty-err">Sin encuestas para "${esc(firmFilter)}".</p>`}
    <div class="tty-note">Filtra por casa: ${cmdButton('polls cis')} · ${cmdButton('polls 40db')} · ${cmdButton('polls sigma')} · ${cmdButton('polls 20')}</div>
  `);
  renderViewportSeries();
}

function cmdShap(raw, args) {
  const code = (args[0] || 'PP').toUpperCase();
  const items = state.bundle.explainability?.[code];
  if (!items) {
    const avail = Object.keys(state.bundle.explainability || {}).map(p => cmdButton(`shap ${p}`, p)).join(' · ');
    appendEntry(raw, `<p class="tty-err">Sin SHAP disponible para "${esc(code)}". Disponibles: ${avail}</p>`);
    return;
  }
  const prof = state.bundle.voter_profiles?.[code];

  const rows = items.slice(0, 8).map(it => {
    const dir = it.directional_pp;
    return `
      <tr>
        <td>${esc(it.label)}</td>
        <td class="num c-muted">${formatDec(it.importance_pp, 2)} pp</td>
        <td class="num ${dir >= 0 ? 'c-green' : 'c-red'}">${formatSigned(dir, 2)}</td>
      </tr>
    `;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>SHAP &amp; PERFIL CENSAL · ${esc(partyLabel(code).toUpperCase())}</span><span class="tty-sec-meta">GBDT · 36.512 secciones INE</span></div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Variable socioeconómica INE</th><th class="num">|SHAP|</th><th class="num">Efecto p75−p25</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${prof ? `<p class="tty-note">Perfil MRP: renta media hogar <strong>${formatInt(prof.renta_media_hogar)} €</strong> · edad media <strong>${formatDec(prof.edad_media, 1)} años</strong> · estudios sup. <strong>${formatDec(prof.estudios.superiores, 1)}%</strong> · gran ciudad <strong>${formatDec(prof.habitat.gran_ciudad, 1)}%</strong>.</p>` : ''}
    <div class="tty-note">Cambiar partido: ${['PP', 'PSOE', 'VOX', 'FA', 'ERC', 'JUNTS', 'BILDU', 'PNV'].map(p => cmdButton(`shap ${p}`, p)).join(' · ')}</div>
  `);
  renderViewportShap(code);
}

function cmdBacktest(raw) {
  const bt = state.bundle.backtest;
  const v29 = bt.validation_29n;
  const sumRows = Object.entries(bt.summary).map(([k, m]) => `
    <tr class="${k === 'ensemble' ? 'is-highlight' : ''}">
      <td class="${k === 'ensemble' ? 'c-bold c-green' : ''}">${esc(k.toUpperCase())}</td>
      <td class="num">${formatDec(m.section_mae_pp, 2)} pp</td>
      <td class="num">${formatDec(m.province_mae_pp, 2)} pp</td>
      <td class="num">${formatDec(m.seat_mae_major, 2)}</td>
      <td class="num">${formatDec(m.ci90_coverage_pct, 1)}%</td>
    </tr>
  `).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>BACKTESTING OOS (2015–2023) + VALIDACIÓN CIEGA 29-N 2026</span><span class="tty-sec-meta">5 folds sin fuga temporal</span></div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Modelo</th><th class="num">MAE Secc.</th><th class="num">MAE Prov.</th><th class="num">MAE Esc.</th><th class="num">Cob. IC90</th></tr></thead>
        <tbody>${sumRows}</tbody>
      </table>
    </div>
    <p class="tty-line"><span class="c-cyan">Validación ciega 29-N:</span> <strong>${v29.blind_jul25.winner_hits}/${v29.blind_jul25.winner_total}</strong> provincias acertadas · MAE provincial <strong>${formatDec(v29.blind_jul25.province_mae_pp, 2)} pp</strong> · Bloque PP+VOX real <strong>${v29.blocks_real.pp_vox}</strong> vs prev. ${v29.blocks_jul25.pp_vox}.</p>
  `);
  renderViewportBacktest();
}

function cmdDiff(raw, args) {
  const keyRaw = (args[0] || '2023J').toUpperCase();
  const mapKeys = { '23J': '2023J', '2023': '2023J', '2023J': '2023J', '19N': '2019N', '2019N': '2019N', '19A': '2019A', '2019A': '2019A', '16J': '2016', '2016': '2016', '15D': '2015', '2015': '2015', '11N': '2011', '2011': '2011', '29N': '2026N', '2026N': '2026N' };
  const targetKey = mapKeys[keyRaw];
  const hist = targetKey ? state.elections.elections[targetKey] : null;
  if (!hist) {
    appendEntry(raw, `<p class="tty-err">Elección no reconocida: "${esc(keyRaw)}". Válidas: 23J, 19N, 19A, 16J, 15D, 11N, 29N.</p>`);
    return;
  }

  // Agregar votos y escaños de la elección histórica
  const histVotes = {};
  const histSeats = {};
  let histTotal = 0;
  for (const prov of state.elections.provinces) {
    const rec = hist[prov.code];
    if (!rec) continue;
    histTotal += rec.val || 0;
    for (const [p, v] of Object.entries(rec.v || {})) histVotes[p] = (histVotes[p] || 0) + v;
    const alloc = allocateDistrict(rec.v || {}, targetKey === '2026N' ? prov.seats : (prov.seats_2023 || prov.seats), { method: 'dhondt', threshold: 3.0, validTotal: rec.val });
    for (const [p, s] of Object.entries(alloc)) histSeats[p] = (histSeats[p] || 0) + s;
  }
  const histShares = {};
  for (const [p, v] of Object.entries(histVotes)) histShares[p] = (v / Math.max(1, histTotal)) * 100;

  const nat = getActiveNationalData();
  const curShares = Object.fromEntries(nat.parties.map(p => [p.party, p.vote_mean]));
  const curSeats = getActiveSeatsMap();
  const pedersen = pedersenVolatility(histShares, curShares);

  const allP = [...new Set([...Object.keys(curSeats), ...Object.keys(histSeats)])]
    .filter(p => (curSeats[p] || 0) > 0 || (histSeats[p] || 0) > 0)
    .sort((a, b) => (curSeats[b] || 0) - (curSeats[a] || 0) || (histSeats[b] || 0) - (histSeats[a] || 0));

  const rows = allP.map(p => {
    const hS = histSeats[p] || 0;
    const cS = curSeats[p] || 0;
    const dS = cS - hS;
    const dV = (curShares[p] || 0) - (histShares[p] || 0);
    const cls = dS > 0 ? 'c-green' : (dS < 0 ? 'c-red' : 'c-muted');
    return `
      <tr>
        <td>${partyBadge(p)}</td>
        <td class="num c-muted">${formatDec(histShares[p] || 0, 1)}%</td>
        <td class="num">${formatDec(curShares[p] || 0, 1)}%</td>
        <td class="num ${dV >= 0 ? 'c-green' : 'c-red'}">${formatSigned(dV, 1)}</td>
        <td class="num c-muted">${hS}</td>
        <td class="num c-bold">${cS}</td>
        <td class="num ${cls}">${dS > 0 ? '+' : ''}${dS}</td>
      </tr>
    `;
  }).join('');

  appendEntry(raw, `
    <div class="tty-sec-head">
      <span>COMPARATIVA HISTÓRICA · ${targetKey} → ACTUAL</span>
      <span class="tty-sec-meta">Volatilidad de Pedersen: ${formatDec(pedersen, 1)} pts</span>
    </div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Partido</th><th class="num">${targetKey} %</th><th class="num">Actual %</th><th class="num">Δ pp</th><th class="num">${targetKey}</th><th class="num">Actual</th><th class="num">Δ Esc</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div class="tty-note">Otras elecciones: ${cmdButton('diff 23J')} · ${cmdButton('diff 19N')} · ${cmdButton('diff 19A')} · ${cmdButton('diff 15D')}</div>
  `);
  renderViewportHemicycle();
}

function cmdDhondt(raw, args) {
  if (args.length < 2) {
    appendEntry(raw, `
      <p class="tty-line">Uso: <span class="c-cyan">dhondt &lt;escaños&gt; &lt;P1=votos&gt; &lt;P2=votos&gt; ... [--method sainte-lague] [--threshold 3]</span></p>
      <p class="tty-note">Ejemplo: ${cmdButton('dhondt 38 PP=40 PSOE=25.5 VOX=16.5 FA=12.3 SALF=1.6')}</p>
    `);
    return;
  }
  const seats = parseInt(args[0], 10);
  if (Number.isNaN(seats) || seats < 1 || seats > 500) {
    appendEntry(raw, `<p class="tty-err">Número de escaños inválido: "${esc(args[0])}".</p>`);
    return;
  }
  let method = 'dhondt';
  let threshold = 3.0;
  const votes = {};
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--method' && args[i + 1]) {
      method = normStr(args[++i]).startsWith('sainte') ? 'sainte-lague' : 'dhondt';
    } else if (args[i] === '--threshold' && args[i + 1]) {
      threshold = parseFloat(args[++i]) || 0;
    } else if (args[i].includes('=')) {
      const [k, v] = args[i].split('=');
      const num = parseFloat(v.replace(',', '.'));
      if (k && !Number.isNaN(num) && num >= 0) votes[k.toUpperCase()] = num;
    }
  }
  const total = Object.values(votes).reduce((a, b) => a + b, 0);
  if (total <= 0) {
    appendEntry(raw, `<p class="tty-err">Introduce al menos un par PARTIDO=VALOR (ej. PP=40 PSOE=25).</p>`);
    return;
  }

  const alloc = allocateDistrict(votes, seats, { method, threshold, validTotal: total });
  const rows = Object.entries(votes)
    .sort((a, b) => (alloc[b[0]] || 0) - (alloc[a[0]] || 0) || b[1] - a[1])
    .map(([p, v]) => `
      <tr>
        <td>${partyBadge(p)}</td>
        <td class="num">${formatDec(v, 2)}</td>
        <td class="num c-muted">${formatDec((v / total) * 100, 1)}%</td>
        <td class="num c-bold">${alloc[p] || 0}</td>
      </tr>
    `).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>CALCULADORA ${method.toUpperCase()} · ${seats} ESCAÑOS</span><span class="tty-sec-meta">umbral ${threshold}%</span></div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <thead><tr><th>Candidatura</th><th class="num">Votos / %</th><th class="num">Cuota</th><th class="num">Escaños</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `);
}

function cmdExport(raw, args) {
  const fmt = normStr(args[0] || 'json');
  const nat = getActiveNationalData();
  let blob, filename;
  if (fmt === 'csv') {
    const lines = ['party,vote_mean,seats_p50,seats_p5,seats_p95'];
    for (const r of nat.parties) {
      lines.push(`${r.party},${r.vote_mean.toFixed(2)},${r.seats_p50},${r.seats_p5},${r.seats_p95}`);
    }
    blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    filename = 'escrutinio_forecast.csv';
  } else {
    const payload = {
      exported_at: new Date().toISOString(),
      scenario: hasActiveScenario() ? { swings: state.simSwings, mob: state.simMob, method: state.simMethod, threshold: state.simThreshold } : 'baseline_29n_2026',
      national: nat
    };
    blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    filename = 'escrutinio_forecast.json';
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  appendEntry(raw, `<p class="tty-ok">Exportado ${esc(filename)} (${formatInt(blob.size)} bytes).</p>`);
}

function cmdHelp(raw) {
  const cmds = [
    ['forecast', 'Pronóstico nacional 350 escaños + hemiciclo en viewport'],
    ['map [winner|uncertainty|PSOE|valencia]', 'Mapa coroplético TopoJSON (52 prov. o 584 secc. València)'],
    ['prov <nombre|código>', 'Desglose D\'Hondt, margen último escaño y datos INE de una provincia'],
    ['swing <P> <±pp> [...]', 'Choque de voto + 5.000 Monte Carlo en vivo (ej. swing PP +2 PSOE -1)'],
    ['mob <estrato> <±pp>', 'Movilización por estrato MRP (jovenes, mayores_65, renta_baja, rural...)'],
    ['mc [N] [--method sainte-lague] [--threshold 0] [--no-cis]', 'Simulación Monte Carlo con reglas institucionales'],
    ['pact [P1+P2+...]', 'Pactómetro, índices Shapley-Shubik / Banzhaf y cohesión ideológica'],
    ['series [PP PSOE ...]', 'Tendencia 2023–2026 con sparklines y curva SVG en viewport'],
    ['polls [N|casa]', 'Últimas encuestas de las 681 reales (ej. polls cis, polls 40db)'],
    ['shap <PARTIDO>', 'Explicabilidad SHAP + perfil sociodemográfico MRP del partido'],
    ['backtest', 'Métricas OOS (2015–2023) y validación ciega 29-N 2026'],
    ['diff <23J|19N|19A|15D>', 'Diferencias de voto/escaños y volatilidad de Pedersen'],
    ['dhondt <esc> <P=v ...>', 'Calculadora D\'Hondt / Sainte-Laguë instantánea en terminal'],
    ['layout <split|full|visual>', 'Cambia la disposición tmux (también Ctrl+B z)'],
    ['render <ascii|svg>', 'Alterna los visuales entre ASCII/Braille puro (defecto) y SVG'],
    ['export <json|csv> · reset · clear · gui', 'Exporta resultados, reinicia escenario, limpia o abre GUI clásica']
  ];

  const rows = cmds.map(([c, d]) => `
    <tr>
      <td class="c-cyan">${esc(c)}</td>
      <td class="c-soft">${esc(d)}</td>
    </tr>
  `).join('');

  appendEntry(raw, `
    <div class="tty-sec-head"><span>MANUAL DE COMANDOS · ESCRUTINIO // TTY</span><span class="tty-sec-meta">Tab: autocompletar · ↑↓: historial</span></div>
    <div class="tty-table-wrap">
      <table class="tty-table">
        <tbody>${rows}</tbody>
      </table>
    </div>
  `);
}

function cmdLs(raw) {
  appendEntry(raw, `
    <pre class="tty-pre"><span class="c-blue">drwxr-xr-x</span>  engine/                 <span class="c-muted"># Ensemble Log-Odds + MRP + GBDT (Python)</span>
<span class="c-blue">drwxr-xr-x</span>  provinces/              <span class="c-muted"># 52 circunscripciones · LOREG 2026 (350 esc.)</span>
<span class="c-green">-rw-r--r--</span>  forecast_bundle.json    <span class="c-muted"># 36.512 secciones INE · base 29-N 2026</span>
<span class="c-green">-rw-r--r--</span>  spain_polls.json        <span class="c-muted"># 681 encuestas reales 2023–2026</span>
<span class="c-green">-rw-r--r--</span>  spain_elections.json    <span class="c-muted"># 2011 · 2015 · 2016 · 2019A · 2019N · 2023J · 2026N</span>
<span class="c-green">-rw-r--r--</span>  valencia_secciones.json <span class="c-muted"># 584 secciones censales georreferenciadas</span>
<span class="c-cyan">-rw-r--r--</span>  README.md               <span class="c-muted"># cat README.md para ver especificación técnica</span></pre>
  `);
}

function cmdCat(raw, args) {
  const file = normStr(args[0] || '');
  if (!file || file === 'readme.md' || file === 'readme') {
    const m = state.bundle.meta;
    appendEntry(raw, `
      <div class="tty-sec-head"><span>README.md · ESCRUTINIO v${esc(m.version)}</span></div>
      <p class="tty-line">Motor predictivo electoral de España entrenado sobre <strong>${formatInt(m.n_train_rows)}</strong> secciones-elección (2015–2023) y anclado a los resultados del <strong>29-N 2026</strong> con <strong>${formatInt(m.n_polls_live)}</strong> encuestas reales.</p>
      <p class="tty-line">Combina 4 modelos: <span class="c-cyan">Log-Odds Baseline</span> + <span class="c-cyan">Estructural con flujos</span> + <span class="c-cyan">MRP Censal INE</span> + <span class="c-cyan">Gradient Boosting (SHAP)</span>, con asignación oficial D'Hondt sobre 52 circunscripciones (Madrid 38, Cádiz 8) y simulación Monte Carlo en Web Worker.</p>
    `);
  } else {
    appendEntry(raw, `<p class="tty-err">cat: ${esc(args[0])}: prueba con ${cmdButton('cat README.md')}, ${cmdButton('forecast')}, ${cmdButton('polls')} o ${cmdButton('prov madrid')}.</p>`);
  }
}

/* ============================================================================
 * DISPATCHER PRINCIPAL DE COMANDOS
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

  // Soportar comandos encadenados con ';'
  if (trimmed.includes(';') && !trimmed.startsWith('#')) {
    const parts = trimmed.split(';').map(s => s.trim()).filter(Boolean);
    for (const part of parts) await executeCommand(part, { silentHistory: true });
    return;
  }

  const tokens = trimmed.split(/\s+/);
  const cmd = normStr(tokens[0]);
  const args = tokens.slice(1);

  switch (cmd) {
    case 'help':
    case '?':
    case 'man':
      cmdHelp(trimmed);
      break;
    case 'forecast':
    case 'hemi':
    case 'hemicycle':
    case 'status':
      cmdForecast(trimmed);
      break;
    case 'map':
    case 'mapa':
      cmdMap(trimmed, args);
      break;
    case 'prov':
    case 'provincia':
    case 'distrito':
      cmdProv(trimmed, args);
      break;
    case 'swing':
    case 'shock':
    case 'sim':
      await cmdSwing(trimmed, args);
      break;
    case 'mob':
    case 'movilizacion':
      await cmdMob(trimmed, args);
      break;
    case 'mc':
    case 'montecarlo':
      await cmdMc(trimmed, args);
      break;
    case 'pact':
    case 'pacto':
    case 'coalition':
    case 'coalicion':
      cmdPact(trimmed, args);
      break;
    case 'series':
    case 'trend':
    case 'evolucion':
      cmdSeries(trimmed, args);
      break;
    case 'polls':
    case 'encuestas':
      cmdPolls(trimmed, args);
      break;
    case 'shap':
    case 'explain':
    case 'perfil':
      cmdShap(trimmed, args);
      break;
    case 'backtest':
    case 'oos':
    case '29n':
      cmdBacktest(trimmed);
      break;
    case 'diff':
    case 'compare':
      cmdDiff(trimmed, args);
      break;
    case 'dhondt':
    case 'reparto':
      cmdDhondt(trimmed, args);
      break;
    case 'reset':
      state.simSwings = {};
      state.simMob = {};
      state.simMethod = 'dhondt';
      state.simThreshold = 3.0;
      state.simExcludeCIS = false;
      state.simHouseEffects = true;
      state.simResult = null;
      updatePromptBadge();
      appendEntry(trimmed, `<p class="tty-ok">Sesión restaurada al baseline 29-N 2026 (D'Hondt · umbral 3% · house effects activos).</p>`);
      renderViewportHemicycle();
      break;
    case 'layout':
      if (['split', 'full', 'visual'].includes(normStr(args[0]))) {
        setLayout(normStr(args[0]));
        appendEntry(trimmed, `<p class="c-muted">Layout cambiado a <strong>${esc(args[0])}</strong>.</p>`);
      } else {
        appendEntry(trimmed, `<p class="tty-line">Uso: <span class="c-cyan">layout split | full | visual</span></p>`);
      }
      break;
    case 'render': {
      const m = normStr(args[0] || '');
      if (m === 'ascii' || m === 'svg') {
        state.renderMode = m;
        appendEntry(trimmed, `<p class="tty-ok">Motor gráfico cambiado a <strong>${m.toUpperCase()}</strong>.</p>`);
        renderViewportHemicycle();
      } else {
        appendEntry(trimmed, `<p class="tty-line">Modo actual: <strong>${state.renderMode.toUpperCase()}</strong>. Uso: ${cmdButton('render ascii')} · ${cmdButton('render svg')}</p>`);
      }
      break;
    }
    case 'export':
      cmdExport(trimmed, args);
      break;
    case 'clear':
    case 'cls':
      $('#tty-output').innerHTML = '';
      break;
    case 'history':
      appendEntry(trimmed, state.history.map((h, i) => `<div class="tty-line"><span class="c-dim">${String(i + 1).padStart(3, ' ')}</span>  ${cmdButton(h)}</div>`).join(''));
      break;
    case 'ls':
    case 'll':
      cmdLs(trimmed);
      break;
    case 'cat':
      cmdCat(trimmed, args);
      break;
    case 'whoami':
      appendEntry(trimmed, `<p class="tty-line">escrutinio-analyst · LOREG 350 · Madrid (38) / Cádiz (8)</p>`);
      break;
    case 'uname':
      appendEntry(trimmed, `<p class="tty-line">ESCRUTINIO/TTY ${esc(state.bundle.meta.version)} WebWorker-MC TopoJSON-SVG ESM/2026</p>`);
      break;
    case 'gui':
    case 'dashboard':
      window.location.href = 'dashboard.html';
      break;
    default: {
      // Si el usuario escribe directamente el nombre de una provincia o un partido, ayudamos con inteligencia
      const maybeProv = findProvince(trimmed);
      if (maybeProv) {
        cmdProv(trimmed, [trimmed]);
        return;
      }
      if (PARTIES[trimmed.toUpperCase()]) {
        cmdShap(trimmed, [trimmed.toUpperCase()]);
        return;
      }
      const suggestion = COMMAND_LIST.find(c => c.startsWith(cmd.slice(0, 2)));
      appendEntry(trimmed, `<p class="tty-err">zsh: comando no encontrado: ${esc(tokens[0])}.${suggestion ? ` ¿Quisiste decir ${cmdButton(suggestion)}?` : ''} Escribe ${cmdButton('help')}.</p>`);
    }
  }
}

/* ============================================================================
 * AUTOCOMPLETADO TAB + GHOST SUGGESTION
 * ========================================================================== */

function getCompletions(val) {
  if (!val) return [];
  const hasTrailingSpace = /\s$/.test(val);
  const parts = val.trimStart().split(/\s+/);
  const cmd = normStr(parts[0]);

  if (parts.length === 1 && !hasTrailingSpace) {
    return COMMAND_LIST.filter(c => c.startsWith(cmd)).map(c => ({ replace: c, label: c }));
  }

  const last = hasTrailingSpace ? '' : parts[parts.length - 1];
  const lastNorm = normStr(last);
  const prefix = hasTrailingSpace ? val : val.slice(0, val.length - last.length);

  let pool = [];
  if (cmd === 'prov' || cmd === 'provincia') {
    pool = (state.elections?.provinces || []).map(p => p.name);
  } else if (['shap', 'swing', 'shock', 'series', 'pact'].includes(cmd)) {
    pool = PARTY_CODES;
  } else if (cmd === 'map') {
    pool = ['winner', 'uncertainty', 'valencia', ...PARTY_CODES];
  } else if (cmd === 'mob') {
    pool = [...STRATA_IDS, 'list', 'reset'];
  } else if (cmd === 'diff') {
    pool = ['23J', '19N', '19A', '16J', '15D', '11N'];
  } else if (cmd === 'layout') {
    pool = ['split', 'full', 'visual'];
  } else if (cmd === 'render') {
    pool = ['ascii', 'svg'];
  } else if (cmd === 'export') {
    pool = ['json', 'csv'];
  } else if (cmd === 'mc') {
    pool = ['5000', '10000', '--method sainte-lague', '--threshold 0', '--no-cis', '--no-he'];
  }

  return pool
    .filter(item => normStr(item).startsWith(lastNorm))
    .slice(0, 12)
    .map(item => ({ replace: prefix + item, label: item }));
}

function updateGhost() {
  const inp = $('#tty-input');
  const ghost = $('#tty-ghost');
  const val = inp.value;
  if (!val) {
    ghost.textContent = '';
    return;
  }
  const matches = getCompletions(val);
  if (matches.length && normStr(matches[0].replace).startsWith(normStr(val))) {
    ghost.textContent = val + matches[0].replace.slice(val.length);
  } else {
    ghost.textContent = '';
  }
}

function showCompletions(matches) {
  const box = $('#tty-completions');
  if (!matches.length) {
    box.hidden = true;
    return;
  }
  box.innerHTML = matches.map(m => `<span class="comp-item" data-fill="${esc(m.replace)}">${esc(m.label)}</span>`).join('');
  box.hidden = false;
  scrollTtyBottom();
}

function hideCompletions() {
  const box = $('#tty-completions');
  if (box) box.hidden = true;
}

/* ============================================================================
 * EVENTOS DE TECLADO, RATÓN Y ARRANQUE
 * ========================================================================== */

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

  // IME-safe Enter submit (incluye fallback keyCode === 229 para Safari)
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
        hideCompletions();
        updateGhost();
      } else if (matches.length > 1) {
        // Completar prefijo común más largo si avanza, si no mostrar lista
        const first = matches[0].replace;
        let common = first;
        for (const m of matches.slice(1)) {
          let i = 0;
          while (i < common.length && i < m.replace.length && common[i].toLowerCase() === m.replace[i].toLowerCase()) i++;
          common = common.slice(0, i);
        }
        if (common.length > inp.value.length) {
          inp.value = common;
          updateGhost();
        }
        showCompletions(matches);
      }
      return;
    }

    if (e.key === 'ArrowRight' && inp.selectionStart === inp.value.length) {
      const ghost = $('#tty-ghost').textContent;
      if (ghost && ghost.length > inp.value.length) {
        e.preventDefault();
        inp.value = ghost;
        updateGhost();
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!state.history.length) return;
      if (state.histCursor === state.history.length) state.draftInput = inp.value;
      if (state.histCursor > 0) {
        state.histCursor -= 1;
        inp.value = state.history[state.histCursor];
        updateGhost();
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (state.histCursor < state.history.length - 1) {
        state.histCursor += 1;
        inp.value = state.history[state.histCursor];
      } else {
        state.histCursor = state.history.length;
        inp.value = state.draftInput;
      }
      updateGhost();
      return;
    }

    if (e.ctrlKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      $('#tty-output').innerHTML = '';
      hideCompletions();
      return;
    }

    if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      if (inp.value) {
        appendEntry(`${inp.value}^C`, '');
        inp.value = '';
        updateGhost();
      }
      hideCompletions();
      return;
    }

    if (e.ctrlKey && e.key.toLowerCase() === 'u') {
      e.preventDefault();
      inp.value = '';
      updateGhost();
      return;
    }

    if (e.key === 'Escape') {
      hideCompletions();
    }
  });

  inp.addEventListener('input', () => {
    hideCompletions();
    updateGhost();
  });

  // Atajos globales estilo tmux (Ctrl+B z para zoom, Ctrl+K para enfocar prompt)
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      state.ctrlBPrefix = true;
      setTimeout(() => { state.ctrlBPrefix = false; }, 1200);
      return;
    }
    if (state.ctrlBPrefix && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      state.ctrlBPrefix = false;
      setLayout(state.layout === 'full' ? 'split' : 'full');
      focusInput();
      return;
    }
    if (e.ctrlKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (state.layout === 'visual') setLayout('split');
      focusInput();
    }
  });

  // Clic en área libre de la terminal enfoca el prompt sin impedir seleccionar texto
  scroll.addEventListener('click', (e) => {
    if (e.target.closest('button, a, .comp-item')) return;
    if (window.getSelection()?.toString()) return;
    focusInput();
  });

  // Delegación global de botones [data-run], [data-fill] y layout
  document.addEventListener('click', (e) => {
    const runBtn = e.target.closest('[data-run]');
    if (runBtn) {
      const cmd = runBtn.dataset.run;
      if (cmd) {
        executeCommand(cmd);
        focusInput();
      }
      return;
    }

    const fillEl = e.target.closest('[data-fill]');
    if (fillEl) {
      inp.value = fillEl.dataset.fill + ' ';
      hideCompletions();
      updateGhost();
      focusInput();
      return;
    }

    const layBtn = e.target.closest('[data-layout-cmd]');
    if (layBtn) {
      setLayout(layBtn.dataset.layoutCmd);
      focusInput();
    }
  });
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

  try {
    const saved = JSON.parse(sessionStorage.getItem('escrutinio_tty_hist') || '[]');
    if (Array.isArray(saved)) {
      state.history = saved;
      state.histCursor = saved.length;
    }
  } catch {}

  try {
    state.simWorker = new Worker(new URL('./worker-mc.js', import.meta.url), { type: 'module' });
  } catch (err) {
    console.warn('Web Worker no disponible:', err);
  }

  try {
    const [bundle, elections, polls, topo, valencia] = await Promise.all([
      fetchJSON('data/forecast_bundle.json'),
      fetchJSON('data/spain_elections.json'),
      fetchJSON('data/spain_polls.json'),
      fetchJSON('data/spain_provinces.topojson'),
      fetchJSON('data/valencia_secciones.json')
    ]);

    state.bundle = bundle;
    state.elections = elections;
    state.polls = polls;
    state.topo = topo;
    state.valencia = valencia;

    const m = bundle.meta;
    $('#meta-sections').textContent = `${formatInt(m.n_sections_live)} SECC`;
    $('#meta-polls').textContent = `${formatInt(polls.polls.length)} POLLS`;

    // Banner de arranque conciso y técnico
    appendEntry(null, `
      <div class="tty-banner">
        <div class="tty-banner-title">ESCRUTINIO // TTY v${esc(m.version)} — Terminal Predictiva Electoral de España</div>
        <div class="tty-banner-sub">Base 29-N 2026 · ${formatInt(m.n_sections_live)} secciones INE · ${formatInt(polls.polls.length)} encuestas reales · LOREG 350 (MAD 38 / CAD 8) · Ensemble OOS ${formatDec(bundle.backtest.summary.ensemble.province_mae_pp, 2)} pp</div>
      </div>
      <p class="tty-note">Escribe un comando abajo (ej. ${cmdButton('map')}, ${cmdButton('prov madrid')}, ${cmdButton('swing PP +2 PSOE -1')}, ${cmdButton('pact PP+VOX')}, ${cmdButton('help')}) o usa <span class="c-cyan">Tab</span> para autocompletar.</p>
    `);

    await executeCommand('forecast', { silentHistory: true });
    focusInput();
  } catch (err) {
    appendEntry(null, `<p class="tty-err">Error al inicializar datasets: ${esc(err.message)}</p>`);
    console.error(err);
  }
}

init();
