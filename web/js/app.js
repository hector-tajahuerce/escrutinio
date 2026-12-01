/**
 * ESCRUTINIO · Interfaz del motor algorítmico de predicción electoral (5 vistas puras)
 * Vistas: Pronóstico · Mapa predictivo · Simulador · Estratos y SHAP · Backtesting
 */

import {
  partyColor, partyLabel, CCAA_SHORT,
  formatInt, formatDec, formatPct, formatSigned
} from './constants.js';
import { computeCoalitionPower, aggregatePolls } from './math.js';
import { renderSpainMap, renderValenciaMap } from './maps.js';
import {
  renderHemicycle, renderForecastSeriesChart, renderMCHistogram, renderShapChart
} from './charts.js';

const VIEW_CRUMBS = {
  overview:  'CONGRESO 350 · BASE 29-N 2026 · ENSEMBLE LOG-ODDS + ML',
  map:       'MAPA PREDICTIVO · 52 PROVINCIAS · 584 SECCIONES VALÈNCIA',
  simulator: 'SIMULADOR · BASE 29-N 2026 + WEB WORKER 5.000 MC',
  explain:   'SHAP + MRP CENSAL · 36.512 SECCIONES INE',
  backtest:  'BACKTESTING OOS · 2015-D..2023-J + VALIDACIÓN 29-N 2026'
};

const state = {
  activeView: 'overview',
  heroMode: 'hemicycle', // 'hemicycle' | 'timeseries'

  // Datasets del motor predictivo
  bundle: null,
  elections: null,
  polls: null,
  topo: null,
  valencia: null,

  // Mapa predictivo
  fmapScope: 'provinces',
  fmapMode: 'winner',
  fmapParty: 'PP',
  fmapSelectedProv: '28',
  fmapSelectedVal: '4625001001',

  // Simulador interactivo (Web Worker)
  simHouseEffects: true,
  simExcludeCIS: false,
  simMobDelta: { jovenes: 0, mayores_65: 0, renta_baja: 0, renta_alta: 0, rural: 0, urbano: 0 },
  simPollDelta: { PP: 0, PSOE: 0, VOX: 0, FA: 0, COMPROMIS: 0, ADELANTE: 0, SALF: 0 },
  simDirty: false,
  simWorker: null,
  simRunId: 0,
  simResult: null,
  simAgg: null,

  // Explicabilidad SHAP
  shapParty: 'PP'
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/* ============================================================================
 * ARRANQUE Y CARGA
 * ========================================================================== */

async function init() {
  bindEvents();
  initWorker();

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

    populateSidebarMeta();
    buildSimulatorSliders();

    $('#loading-banner').hidden = true;
    switchView('overview');
  } catch (err) {
    $('#loading-banner').textContent = `Error al cargar el pronóstico: ${err.message}`;
    console.error(err);
  }
}

async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} en ${url}`);
  return res.json();
}

function populateSidebarMeta() {
  const m = state.bundle.meta;
  const bt = state.bundle.backtest.summary.ensemble;
  const verEl = $('#brand-ver');
  if (verEl) verEl.textContent = `v${m.version || '2.0'} · OOS`;
  $('#meta-sections').textContent = formatInt(m.n_sections_live);
  const trEl = $('#meta-train');
  if (trEl) trEl.textContent = formatInt(m.n_train_rows || 145480);
  $('#meta-oos').textContent = `${formatDec(bt.section_mae_pp, 2)} pp`;
  const dt = new Date(m.reference_date + 'T12:00:00Z');
  $('#meta-date').textContent = dt.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
}

function initWorker() {
  try {
    state.simWorker = new Worker(new URL('./worker-mc.js', import.meta.url), { type: 'module' });
    state.simWorker.onmessage = (e) => {
      if (e.data.runId !== state.simRunId) return;
      state.simResult = e.data;
      if (state.activeView === 'simulator') renderSimulatorView();
    };
  } catch (err) {
    console.warn('Web Worker no disponible:', err);
  }
}

/* ============================================================================
 * NAVEGACIÓN Y EVENTOS
 * ========================================================================== */

function switchView(viewId) {
  if (!VIEW_CRUMBS[viewId]) return;
  state.activeView = viewId;

  $$('.nav-item').forEach(btn => {
    const active = btn.dataset.view === viewId;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  $$('.view-section').forEach(sec => {
    sec.hidden = sec.id !== `view-${viewId}`;
  });

  $('#topbar-crumb').textContent = VIEW_CRUMBS[viewId];
  if (!state.bundle) return;

  if (viewId === 'overview') renderOverviewView();
  else if (viewId === 'map') renderMapView();
  else if (viewId === 'simulator') renderSimulatorView();
  else if (viewId === 'explain') renderExplainView();
  else if (viewId === 'backtest') renderBacktestView();
}

function bindEvents() {
  $$('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  window.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const map = { '1': 'overview', '2': 'map', '3': 'simulator', '4': 'explain', '5': 'backtest' };
    if (map[e.key]) switchView(map[e.key]);
  });

  // Control segmentado Hemiciclo / Evolución
  const segBtns = $$('#hero-chart-switch .seg-btn');
  segBtns.forEach((btn, idx) => {
    btn.addEventListener('click', () => setHeroMode(btn.dataset.hero));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const next = (idx + 1) % segBtns.length;
        segBtns[next].focus();
        setHeroMode(segBtns[next].dataset.hero);
      }
    });
  });

  // Controles de mapa predictivo
  $('#fmap-scope').addEventListener('change', (e) => { state.fmapScope = e.target.value; renderMapView(); });
  $('#fmap-mode').addEventListener('change', (e) => {
    state.fmapMode = e.target.value;
    $('#fmap-party-wrap').hidden = state.fmapMode !== 'party';
    renderMapView();
  });
  $('#fmap-party').addEventListener('change', (e) => { state.fmapParty = e.target.value; renderMapView(); });

  // Controles del simulador
  $('#sim-house').addEventListener('change', (e) => { state.simHouseEffects = e.target.checked; state.simDirty = true; runSimulator(); });
  $('#sim-no-cis').addEventListener('change', (e) => { state.simExcludeCIS = e.target.checked; state.simDirty = true; runSimulator(); });
  $('#sim-reset').addEventListener('click', () => {
    for (const k of Object.keys(state.simMobDelta)) state.simMobDelta[k] = 0;
    for (const k of Object.keys(state.simPollDelta)) state.simPollDelta[k] = 0;
    state.simHouseEffects = true;
    state.simExcludeCIS = false;
    state.simDirty = false;
    state.simResult = null;
    $('#sim-house').checked = true;
    $('#sim-no-cis').checked = false;
    buildSimulatorSliders();
    renderSimulatorView();
  });

  // Selector SHAP
  $('#shap-party').addEventListener('change', (e) => { state.shapParty = e.target.value; renderExplainView(); });

  // Diálogo de metodología
  const openMethods = () => $('#dialog-methods').showModal();
  $('#btn-open-methods').addEventListener('click', openMethods);
  $('#btn-top-methods').addEventListener('click', openMethods);
  $$('[data-close-dialog]').forEach(btn => btn.addEventListener('click', () => btn.closest('dialog')?.close()));
  $$('dialog.modal').forEach(dlg => {
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  });

  // Exportar informe técnico Markdown
  $('#btn-export-report').addEventListener('click', exportForecastMarkdown);
}

function setHeroMode(mode) {
  state.heroMode = mode;
  $$('#hero-chart-switch .seg-btn').forEach(b => {
    b.setAttribute('aria-selected', b.dataset.hero === mode ? 'true' : 'false');
  });
  renderOverviewHero();
}

/* ============================================================================
 * DETALLE FIRMA: REGLETA DE INTERVALO DE CONFIANZA IC 90 %
 * ========================================================================== */

function renderCIWhisker(p5, p50, p95, maxScale, color) {
  const left = Math.max(0, Math.min(100, (p5 / maxScale) * 100));
  const right = Math.max(left + 2, Math.min(100, (p95 / maxScale) * 100));
  const mid = Math.max(0, Math.min(100, (p50 / maxScale) * 100));
  return `
    <div class="ci-cell">
      <div class="ci-whisker" aria-hidden="true">
        <span class="ci-axis"></span>
        <span class="ci-band" style="left:${left.toFixed(1)}%;width:${(right - left).toFixed(1)}%;background:${color}"></span>
        <span class="ci-dot" style="left:${mid.toFixed(1)}%;background:${color}"></span>
      </div>
      <span class="ci-range-text">${p5}–${p95}</span>
    </div>
  `;
}

/* ============================================================================
 * VISTA 1 · PRONÓSTICO GENERAL
 * ========================================================================== */

function renderOverviewView() {
  const b = state.bundle;
  const pr = b.national.probabilities;
  const btEns = b.backtest.summary.ensemble;
  const btBase = b.backtest.summary.baseline;

  $('#ov-stats').innerHTML = [
    statCard('Mayoría PP + VOX', formatPct(pr.pp_vox, 1), `p50 ${b.national.blocks.pp_vox.p50} · [${b.national.blocks.pp_vox.p5}–${b.national.blocks.pp_vox.p95}]`, true),
    statCard('Bloque plurinacional', formatPct(pr.pluri_no_junts, 1), `c/ Junts ${formatPct(pr.pluri_with_junts, 1)} · p50 ${b.national.blocks.pluri.p50}`),
    statCard('Participación', formatPct(b.national.turnout_mean, 1), `IC 90 % [${formatDec(b.national.turnout_p5, 1)}–${formatDec(b.national.turnout_p95, 1)}]`),
    statCard('MAE OOS (sección)', `${formatDec(btEns.section_mae_pp, 2)} pp`, `base ${formatDec(btBase.section_mae_pp, 2)} · esc ${formatDec(btEns.seat_mae_major, 2)}`)
  ].join('');

  const subEl = $('#ov-subtitle');
  if (subEl) subEl.textContent = `${formatInt(b.meta.n_sections_live)} secciones · ${formatInt(b.meta.n_polls_live)} sondeos · ref. ${b.meta.reference_date}`;

  renderOverviewHero();

  // Tabla lateral de escaños con regleta IC 90 %
  const maxSeatScale = Math.max(175, ...b.national.parties.map(p => p.seats_p95));
  $('#ov-seats-tbody').innerHTML = b.national.parties.map(p => `
    <tr>
      <td><span class="party-name"><i class="party-dot" style="background:${partyColor(p.party)}"></i>${partyLabel(p.party)}</span></td>
      <td class="num">${formatDec(p.vote_mean, 1)} %</td>
      <td class="num"><strong>${p.seats_p50}</strong></td>
      <td>${renderCIWhisker(p.seats_p5, p.seats_p50, p.seats_p95, maxSeatScale, partyColor(p.party))}</td>
    </tr>
  `).join('');

  // Distribuciones probabilísticas de bloques
  renderMCHistogram($('#ov-hist-right'), b.national.blocks.pp_vox, { title: 'PP + VOX', color: '#3b8eea', majorityLine: 176 });
  renderMCHistogram($('#ov-hist-left'), b.national.blocks.pluri, { title: 'Plurinacional (sin Junts)', color: '#e0484d', majorityLine: 176 });

  // Coaliciones viables y poder pivote del Congreso previsto (mediana normalizada a 350)
  const seatsMap = normalizeSeatsTo350(b.national.parties);
  const power = computeCoalitionPower(seatsMap, 176);

  $('#ov-coalitions-list').innerHTML = power.mwcs.slice(0, 4).map(c => `
    <div class="coalition-row">
      <div class="coalition-members">
        ${c.members.map(m => `<span class="party-name"><i class="party-dot" style="background:${partyColor(m)}"></i>${partyLabel(m)}</span>`).join('')}
      </div>
      <span class="coalition-seats">${c.seats}</span>
    </div>
  `).join('');

  const topPivots = power.parties.slice(0, 5);
  const maxP = Math.max(40, ...topPivots.flatMap(p => [p.seatShare, p.shapley]));
  $('#ov-pivot-bars').innerHTML = topPivots.map(p => {
    const diff = p.shapley - p.seatShare;
    return `
      <div class="pivot-row">
        <span class="party-name"><i class="party-dot" style="background:${partyColor(p.code)}"></i>${partyLabel(p.code)}</span>
        <div class="pivot-tracks">
          <div class="pivot-track"><div class="pivot-fill" style="width:${(p.seatShare / maxP * 100).toFixed(1)}%;background:rgba(236,240,246,0.24)"></div></div>
          <div class="pivot-track"><div class="pivot-fill" style="width:${(p.shapley / maxP * 100).toFixed(1)}%;background:${partyColor(p.code)}"></div></div>
        </div>
        <span class="pivot-meta">${formatDec(p.shapley, 1)} % ${Math.abs(diff) >= 1.5 ? `(${diff > 0 ? '+' : ''}${formatDec(diff, 1)})` : ''}</span>
      </div>
    `;
  }).join('');
}

function renderOverviewHero() {
  const b = state.bundle;
  if (state.heroMode === 'hemicycle') {
    $('#hero-card-title').textContent = 'Congreso · 350';
    $('#hero-card-sub').textContent = 'p50 · 5.000 MC · base 29-N';
    renderHemicycle($('#ov-hero-visual'), normalizeSeatsTo350(b.national.parties), 350);
  } else {
    $('#hero-card-title').textContent = 'Serie · 2023–2026';
    $('#hero-card-sub').textContent = `${b.forecast_timeseries.length} cortes · ${formatInt(b.meta.n_polls_live)} sondeos`;
    renderForecastSeriesChart($('#ov-hero-visual'), b.forecast_timeseries, ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS', 'SALF']);
  }

  const bc = b.national.by_component;
  const w = b.backtest.ensemble_weights;
  $('#ov-components').innerHTML = [
    { name: `ESTRUCTURAL · ${formatPct(w.structural * 100, 1)}`, v: bc.structural, final: false },
    { name: `MRP · ${formatPct(w.mrp * 100, 1)}`, v: bc.mrp, final: false },
    { name: `ML GBDT · ${formatPct(w.ml * 100, 1)}`, v: bc.ml, final: false },
    { name: 'ENSEMBLE · 100 %', v: bc.ensemble, final: true }
  ].map(c => `
    <div class="comp-cell${c.final ? ' is-final' : ''}">
      <span class="comp-name">${c.name}</span>
      <span class="comp-vals">PP ${formatDec(c.v.PP, 1)} · PSOE ${formatDec(c.v.PSOE, 1)}</span>
      <span class="comp-vals" style="color:var(--ink-3)">VOX ${formatDec(c.v.VOX, 1)} · FA ${formatDec(c.v.FA ?? c.v.SUMAR, 1)}</span>
    </div>
  `).join('');
}

function normalizeSeatsTo350(parties) {
  const out = {};
  let sum = 0;
  for (const p of parties) {
    if (p.seats_p50 > 0) {
      out[p.party] = p.seats_p50;
      sum += p.seats_p50;
    }
  }
  const diff = 350 - sum;
  if (diff !== 0 && parties.length) {
    // Ajustar el 1–2 escaños de redondeo de medianas en la candidatura más próxima por media
    const sorted = [...parties].sort((a, b) => Math.abs((b.seats_mean - b.seats_p50) * Math.sign(diff)) - Math.abs((a.seats_mean - a.seats_p50) * Math.sign(diff)));
    const target = sorted[0]?.party || 'PP';
    out[target] = Math.max(0, (out[target] || 0) + diff);
  }
  return out;
}

/* ============================================================================
 * VISTA 2 · MAPA PREDICTIVO E INCERTIDUMBRE
 * ========================================================================== */

function renderMapView() {
  const b = state.bundle;
  const isVal = state.fmapScope === 'valencia';
  $('#fmap-party-wrap').hidden = state.fmapMode !== 'party';

  let units = [];
  if (isVal) {
    units = state.valencia.sections.map(s => {
      const pred = b.valencia_sections?.[s.t];
      const sh = pred?.shares || {};
      const ranked = Object.entries(sh).sort((a, b2) => b2[1] - a[1]);
      return {
        id: s.t,
        name: `Sección ${s.d}-${s.s}`,
        sub: `${s.dn} · Código INE ${s.t}`,
        turnout: pred?.turnout ?? 70,
        shares: sh,
        winner: pred?.winner || ranked[0]?.[0] || 'PP',
        margin: pred?.margin ?? 0,
        targetScore: pred?.uncertainty ?? 0,
        profile: (pred?.uncertainty ?? 0) >= 25 ? 'Alta incertidumbre' : ((pred?.uncertainty ?? 0) >= 10 ? 'Competida' : 'Sólida'),
        socio: s.socio || {},
        predMeta: pred
      };
    });
  } else {
    units = state.elections.provinces.map(p => {
      const pred = b.provinces?.[p.code];
      const sh = pred?.shares || {};
      const ranked = Object.entries(sh).sort((a, b2) => b2[1] - a[1]);
      const margin = ranked.length >= 2 ? ranked[0][1] - ranked[1][1] : 0;
      return {
        id: p.code,
        name: p.name,
        sub: `${CCAA_SHORT[p.ccaa] || p.ccaa} · ${p.seats} escaños`,
        seatsTotal: p.seats,
        turnout: pred?.turnout ?? 68,
        shares: sh,
        winner: pred?.winner || 'PP',
        margin,
        targetScore: pred?.uncertainty ?? 0,
        profile: (pred?.uncertainty ?? 0) >= 25 ? 'Disputada' : ((pred?.uncertainty ?? 0) >= 10 ? 'Competida' : 'Consolidada'),
        socio: p.socio || {},
        predMeta: pred
      };
    });
  }

  const byId = new Map(units.map(u => [u.id, u]));
  const activeId = isVal ? state.fmapSelectedVal : state.fmapSelectedProv;
  const u = byId.get(activeId) || units[0];

  $('#fmap-title').textContent = isVal
    ? 'València · 584 secciones'
    : 'España · 52 circunscripciones';
  const fspec = $('#fmap-spec');
  if (fspec) fspec.textContent = isVal ? 'arrastrar / rueda = zoom' : 'clic = inspeccionar';

  const opts = {
    mode: state.fmapMode,
    focusParty: state.fmapParty,
    selectedId: u.id,
    tooltipEl: $('#fmap-tooltip'),
    onSelect: (id) => {
      if (isVal) state.fmapSelectedVal = id;
      else state.fmapSelectedProv = id;
      renderMapView();
    }
  };

  if (isVal) {
    renderValenciaMap($('#fmap-stage'), $('#fmap-legend'), state.valencia, units, { ...opts, districtFilter: 'ALL', fullExtent: false });
  } else {
    renderSpainMap($('#fmap-stage'), $('#fmap-legend'), state.topo, units, opts);
  }

  // Inspector derecho con regletas IC 90 % por escaño provincial
  const pm = u.predMeta || {};
  const topSh = Object.entries(u.shares || {}).sort((a, b2) => b2[1] - a[1]).slice(0, 6);
  let seatsHtml = '';
  if (!isVal && pm.seats) {
    const maxS = Math.max(4, u.seatsTotal || 10);
    const list = Object.entries(pm.seats).sort((a, b2) => b2[1].p50 - a[1].p50);
    seatsHtml = `
      <div class="inspector-section">
        <h3 class="subhead-sm">Escaños previstos e IC 90 %</h3>
        <div class="bar-list">
          ${list.map(([p, s]) => `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px">
              <span class="party-name"><i class="party-dot" style="background:${partyColor(p)}"></i>${partyLabel(p)}</span>
              <div style="display:flex;align-items:center;gap:12px">
                <strong style="font-family:var(--font-mono);font-weight:500">${s.p50}</strong>
                ${renderCIWhisker(s.p5, s.p50, s.p95, maxS, partyColor(p))}
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  $('#fmap-inspector').innerHTML = `
    <div class="inspector-head">
      <h2 class="inspector-title">${u.name}</h2>
      <p class="inspector-sub">${u.sub}</p>
    </div>
    <div class="kv-grid">
      <div class="kv-item"><span class="kv-label">Ganador previsto</span><span class="kv-val" style="color:${partyColor(u.winner)}">${partyLabel(u.winner)}</span></div>
      <div class="kv-item"><span class="kv-label">Riesgo de vuelco</span><span class="kv-val">${formatPct(u.targetScore, 1)}</span></div>
      <div class="kv-item"><span class="kv-label">Participación</span><span class="kv-val">${formatPct(u.turnout, 1)}</span></div>
      <div class="kv-item"><span class="kv-label">Margen 1.º–2.º</span><span class="kv-val">${formatDec(u.margin, 1)} pp</span></div>
    </div>
    <div class="inspector-section">
      <h3 class="subhead-sm">Cuota prevista (Ensemble)</h3>
      <div class="bar-list">
        ${topSh.map(([p, pct]) => `
          <div class="bar-row">
            <span class="party-name"><i class="party-dot" style="background:${partyColor(p)}"></i>${partyLabel(p)}</span>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, pct * 1.65).toFixed(1)}%;background:${partyColor(p)}"></div></div>
            <span class="bar-val">${formatDec(pct, 1)} %</span>
          </div>
        `).join('')}
      </div>
    </div>
    ${seatsHtml}
    ${u.socio?.renta_hh ? `
      <div class="inspector-section">
        <h3 class="subhead-sm">Contexto censal INE 2024</h3>
        <div class="kv-grid">
          <div class="kv-item"><span class="kv-label">Renta hogar</span><span class="kv-val">${formatInt(u.socio.renta_hh)} €</span></div>
          <div class="kv-item"><span class="kv-label">Edad media</span><span class="kv-val">${formatDec(u.socio.edad, 1)} años</span></div>
        </div>
      </div>
    ` : ''}
  `;
}

/* ============================================================================
 * VISTA 3 · SIMULADOR DE ESCENARIOS (MOVILIZACIÓN + CHOQUES)
 * ========================================================================== */

function buildSimulatorSliders() {
  const strata = state.bundle?.mobilization_simulator?.strata || [];
  $('#sim-mob-sliders').innerHTML = strata.map(s => {
    const val = state.simMobDelta[s.id] || 0;
    return `
      <label class="slider-row">
        <span class="slider-top">
          <span>${s.label} <span class="mono-muted">(${formatDec(s.censo_share_pct, 0)} % censo)</span></span>
          <strong id="sim-mob-val-${s.id}">${val > 0 ? '+' : ''}${val} pp</strong>
        </span>
        <input type="range" min="-10" max="10" step="1" value="${val}" data-mob="${s.id}" />
      </label>
    `;
  }).join('');

  $$('#sim-mob-sliders input').forEach(inp => {
    inp.addEventListener('input', (e) => {
      const id = e.target.dataset.mob;
      const v = Number(e.target.value);
      state.simMobDelta[id] = v;
      state.simDirty = true;
      $(`#sim-mob-val-${id}`).textContent = `${v > 0 ? '+' : ''}${v} pp`;
      runSimulator();
    });
  });

  const parties = ['PP', 'PSOE', 'VOX', 'FA', 'COMPROMIS', 'ADELANTE', 'SALF'];
  $('#sim-poll-sliders').innerHTML = parties.map(p => {
    const val = state.simPollDelta[p] || 0;
    return `
      <label class="slider-row">
        <span class="slider-top">
          <span class="party-name"><i class="party-dot" style="background:${partyColor(p)}"></i>${partyLabel(p)}</span>
          <strong id="sim-poll-val-${p}">${val > 0 ? '+' : ''}${formatDec(val, 1)} pp</strong>
        </span>
        <input type="range" min="-5" max="5" step="0.5" value="${val}" data-shock="${p}" />
      </label>
    `;
  }).join('');

  $$('#sim-poll-sliders input').forEach(inp => {
    inp.addEventListener('input', (e) => {
      const p = e.target.dataset.shock;
      const v = Number(e.target.value);
      state.simPollDelta[p] = v;
      state.simDirty = true;
      $(`#sim-poll-val-${p}`).textContent = `${v > 0 ? '+' : ''}${formatDec(v, 1)} pp`;
      runSimulator();
    });
  });
}

function computeMobilizationAdjustedMeans(baseMeans) {
  const strata = state.bundle?.mobilization_simulator?.strata || [];
  const baseT = state.bundle?.national?.turnout_mean || 67.5;
  let extraV = 0;
  const added = {};

  for (const s of strata) {
    const d = state.simMobDelta[s.id] || 0;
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

function runSimulator() {
  if (!state.polls || !state.elections || !state.simWorker || !state.bundle) return;

  // Base post-29-N 2026: parte de la predicción base del Ensemble (anclada al 29-N) + choques de usuario;
  // si el usuario cambia house effects o excluye CIS, refleja la desviación de la media de encuestas 2026.
  const baseMeans = Object.fromEntries(state.bundle.national.parties.map(p => [p.party, p.vote_mean]));
  const baseStds = state.bundle.backtest?.calibrated_party_sd || {};

  state.simAgg = aggregatePolls(state.polls.polls, state.polls.house_effects, {
    halfLifeDays: 30,
    applyHouseEffects: state.simHouseEffects,
    excludeCIS: state.simExcludeCIS,
    windowDays: 90,
    customAdjust: {}
  });
  const refAgg = aggregatePolls(state.polls.polls, state.polls.house_effects, {
    halfLifeDays: 30,
    applyHouseEffects: true,
    excludeCIS: false,
    windowDays: 90,
    customAdjust: {}
  });

  const shifted = {};
  for (const [p, v] of Object.entries(baseMeans)) {
    const filterShift = (state.simAgg.means[p] != null && refAgg.means[p] != null)
      ? (state.simAgg.means[p] - refAgg.means[p])
      : 0;
    const shock = state.simPollDelta[p] || 0;
    shifted[p] = Math.max(0.05, v + filterShift + shock);
  }

  const { means } = computeMobilizationAdjustedMeans(shifted);
  state.simRunId += 1;
  state.simWorker.postMessage({
    runId: state.simRunId,
    iterations: 5000,
    means,
    stds: baseStds,
    provinces: state.elections.provinces,
    base26: state.elections.elections['2026N'],
    base23: state.elections.elections['2023J'],
    base19: state.elections.elections['2019N'],
    pollingErrorScale: 1.0
  });
}

function renderSimulatorView() {
  const b = state.bundle;
  const baseByParty = Object.fromEntries(b.national.parties.map(p => [p.party, p]));
  const useSim = state.simDirty && state.simResult;

  if (useSim) {
    const r = state.simResult;
    const pr = r.probabilities;
    const { turnoutDelta } = computeMobilizationAdjustedMeans(state.simAgg?.means || {});
    const tNow = b.national.turnout_mean + turnoutDelta;
    const dPPVox = pr.ppVox - b.national.probabilities.pp_vox;

    $('#sim-stats').innerHTML = [
      statCard('Escenario · PP + VOX', formatPct(pr.ppVox, 1), `${formatSigned(dPPVox, 1)} vs. base (${formatPct(b.national.probabilities.pp_vox, 1)})`, true),
      statCard('Bloque plurinacional', formatPct(pr.pluriNoJunts, 1), `Con Junts: ${formatPct(pr.pluriWithJunts, 1)}`),
      statCard('Participación escenario', formatPct(tNow, 1), `${formatSigned(turnoutDelta, 1)} vs. base`),
      statCard('Simulaciones activas', formatInt(r.iterations), `Recalculado en ${r.elapsedMs} ms`)
    ].join('');

    $('#sim-runtime').textContent = `Escenario activo · ${formatInt(r.iterations)} MC en ${r.elapsedMs} ms`;
    const list = [...r.partySummaries].filter(p => p.voteMean >= 0.1 || p.p95 > 0).sort((a, b2) => b2.mean - a.mean);
    const maxS = Math.max(175, ...list.map(p => p.p95));

    $('#sim-tbody').innerHTML = list.map(p => {
      const baseMed = baseByParty[p.party]?.seats_p50 ?? 0;
      const d = p.p50 - baseMed;
      const dCls = d > 0 ? 'delta-pos' : (d < 0 ? 'delta-neg' : '');
      return `
        <tr>
          <td><span class="party-name"><i class="party-dot" style="background:${partyColor(p.party)}"></i>${partyLabel(p.party)}</span></td>
          <td class="num">${formatDec(p.voteMean, 1)} %</td>
          <td class="num"><strong>${p.p50}</strong></td>
          <td class="num ${dCls}">${d === 0 ? '0' : (d > 0 ? `+${d}` : d)}</td>
          <td>${renderCIWhisker(p.p5, p.p50, p.p95, maxS, partyColor(p.party))}</td>
        </tr>
      `;
    }).join('');

    renderMCHistogram($('#sim-hist-block'), r.blocks.ppVox, { title: 'PP + VOX (escenario)', color: '#58a6ff', majorityLine: 176 });
    return;
  }

  const pr = b.national.probabilities;
  $('#sim-stats').innerHTML = [
    statCard('Base · PP + VOX', formatPct(pr.pp_vox, 1), `p50 ${b.national.blocks.pp_vox.p50}`, true),
    statCard('Plurinacional', formatPct(pr.pluri_no_junts, 1), `c/ Junts ${formatPct(pr.pluri_with_junts, 1)}`),
    statCard('Participación', formatPct(b.national.turnout_mean, 1), 'Etapa 1 · 36.512 sec.'),
    statCard('Modo', 'Base OOS', '5.000 MC listo')
  ].join('');

  $('#sim-runtime').textContent = 'Base OOS · Web Worker 5.000 MC';
  const maxS = Math.max(175, ...b.national.parties.map(p => p.seats_p95));
  $('#sim-tbody').innerHTML = b.national.parties.map(p => `
    <tr>
      <td><span class="party-name"><i class="party-dot" style="background:${partyColor(p.party)}"></i>${partyLabel(p.party)}</span></td>
      <td class="num">${formatDec(p.vote_mean, 1)} %</td>
      <td class="num"><strong>${p.seats_p50}</strong></td>
      <td class="num mono-muted">0</td>
      <td>${renderCIWhisker(p.seats_p5, p.seats_p50, p.seats_p95, maxS, partyColor(p.party))}</td>
    </tr>
  `).join('');

  renderMCHistogram($('#sim-hist-block'), b.national.blocks.pp_vox, { title: 'PP + VOX (base)', color: '#3b8eea', majorityLine: 176 });
}

/* ============================================================================
 * VISTA 4 · ESTRATOS SOCIALES, EXPLICABILIDAD SHAP Y MRP
 * ========================================================================== */

function renderExplainView() {
  const b = state.bundle;
  const p = state.shapParty;

  $('#shap-title').textContent = `SHAP · ${partyLabel(p)}`;
  renderShapChart($('#shap-chart'), b.explainability[p] || [], p);

  const cmp = ['PP', 'PSOE', 'VOX', 'FA', 'COMPROMIS'];
  const fMap = new Map();
  for (const cp of cmp) {
    for (const it of (b.explainability[cp] || [])) {
      if (!fMap.has(it.feature)) fMap.set(it.feature, { label: it.label, vals: {}, score: 0 });
      fMap.get(it.feature).vals[cp] = it.directional_pp;
      fMap.get(it.feature).score += it.importance_pp;
    }
  }
  const rows = [...fMap.values()].sort((a, b2) => b2.score - a.score).slice(0, 10);
  $('#shap-matrix-tbody').innerHTML = rows.map(r => `
    <tr>
      <td>${r.label}</td>
      ${cmp.map(cp => {
        const v = r.vals[cp];
        if (v == null) return '<td class="num">—</td>';
        const cls = v > 0.6 ? 'delta-pos' : (v < -0.6 ? 'delta-neg' : '');
        return `<td class="num ${cls}">${v > 0 ? '+' : ''}${formatDec(v, 2)}</td>`;
      }).join('')}
    </tr>
  `).join('');

  // Perfiles MRP
  const cis = b.meta.cis_mrp;
  $('#mrp-mode-note').textContent = cis.mode === 'cis_individual_mrp'
    ? `CIS MRP (${formatInt(cis.n_respondents)} obs.) · 36.512 secciones INE`
    : 'INE ADRH + Censo 2021 · 36.512 secciones (sin microdatos CIS)';

  const base = b.voter_profiles._ELECTORADO;
  const order = ['PP', 'PSOE', 'VOX', 'FA', 'COMPROMIS', 'ADELANTE', 'SALF', 'ERC', 'JUNTS', 'BILDU', 'PNV']
    .filter(k => b.voter_profiles[k]);

  $('#mrp-profiles-grid').innerHTML = order.map(code => {
    const pr = b.voter_profiles[code];
    const dRenta = pr.renta_media_hogar - base.renta_media_hogar;
    const dEdu = pr.estudios.superiores - base.estudios.superiores;
    return `
      <div class="profile-card">
        <div class="profile-head">
          <strong><i class="party-dot" style="background:${partyColor(code)}"></i>${partyLabel(code)}</strong>
          <span class="mono-muted">${formatInt(pr.renta_media_hogar)} € (${dRenta >= 0 ? '+' : ''}${formatInt(dRenta)}) · ${formatDec(pr.edad_media, 1)} a.</span>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Edad 18–34 / 35–64 / ≥65</span><span>${formatDec(pr.edad.jovenes_18_34, 0)} / ${formatDec(pr.edad.adultos_35_64, 0)} / ${formatDec(pr.edad.mayores_65, 0)} %</span></div>
          <div class="stacked-bar">
            <span style="width:${pr.edad.jovenes_18_34}%;background:#58a6ff"></span>
            <span style="width:${pr.edad.adultos_35_64}%;background:#3a5674"></span>
            <span style="width:${pr.edad.mayores_65}%;background:#263445"></span>
          </div>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Renta T1 / T2 / T3</span><span>${formatDec(pr.renta.baja, 0)} / ${formatDec(pr.renta.media, 0)} / ${formatDec(pr.renta.alta, 0)} %</span></div>
          <div class="stacked-bar">
            <span style="width:${pr.renta.baja}%;background:#d29922"></span>
            <span style="width:${pr.renta.media}%;background:#545d6c"></span>
            <span style="width:${pr.renta.alta}%;background:#3fb950"></span>
          </div>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Rural / Interm. / Ciudad</span><span>${formatDec(pr.habitat.rural, 0)} / ${formatDec(pr.habitat.intermedio, 0)} / ${formatDec(pr.habitat.gran_ciudad, 0)} %</span></div>
          <div class="stacked-bar">
            <span style="width:${pr.habitat.rural}%;background:#4d8b55"></span>
            <span style="width:${pr.habitat.intermedio}%;background:#4b5563"></span>
            <span style="width:${pr.habitat.gran_ciudad}%;background:#8b949e"></span>
          </div>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Estudios sup.</span><span>${formatDec(pr.estudios.superiores, 1)} % (${dEdu >= 0 ? '+' : ''}${formatDec(dEdu, 1)})</span></div>
          <div class="stacked-bar">
            <span style="width:${Math.min(100, pr.estudios.superiores)}%;background:${partyColor(code)}"></span>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

/* ============================================================================
 * VISTA 5 · BACKTESTING TEMPORAL ESTRICTO
 * ========================================================================== */

function renderBacktestView() {
  const b = state.bundle;
  const bt = b.backtest;
  const w = bt.ensemble_weights;
  const ens = bt.summary.ensemble;
  const base = bt.summary.baseline;

  $('#bt-stats').innerHTML = [
    statCard('MAE sección', `${formatDec(ens.section_mae_pp, 3)} pp`, `base ${formatDec(base.section_mae_pp, 3)} · Δ ${formatSigned(ens.section_mae_pp - base.section_mae_pp, 3)}`, true),
    statCard('MAE provincia', `${formatDec(ens.province_mae_pp, 3)} pp`, `base ${formatDec(base.province_mae_pp, 3)} · Δ ${formatSigned(ens.province_mae_pp - base.province_mae_pp, 3)}`),
    statCard('MAE escaños', formatDec(ens.seat_mae_major, 2), `base ${formatDec(base.seat_mae_major, 2)} · Δ ${formatSigned(ens.seat_mae_major - base.seat_mae_major, 2, '')}`),
    statCard('Cobertura IC 90 %', formatPct(ens.ci90_coverage_pct, 1), `base ${formatPct(base.ci90_coverage_pct, 1)} · nom. 90,0 %`)
  ].join('');

  const v29 = bt.validation_29n;
  const card29 = $('#bt-29n-card');
  if (v29 && card29) {
    card29.hidden = false;
    $('#bt-29n-kpis').innerHTML = [
      { name: 'BLOQUE PP + VOX (+UPN)', v1: `${v29.blocks_jul25.pp_vox} pred · ${v29.blocks_real.pp_vox} real`, v2: 'Ciego 16m (Jul-25)', accent: true },
      { name: 'GANADOR PROV. (52)', v1: `${v29.blind_jul25.winner_hits}/52 (${formatPct(v29.blind_jul25.winner_hits / 52 * 100, 1)})`, v2: `MAE Jul-25: ${formatDec(v29.blind_jul25.province_mae_pp, 2)} pp`, accent: false },
      { name: 'MAE ESC. (NOV-26)', v1: `${formatDec(v29.preveda_nov26.ensemble.seat_mae_major, 2)} Ens.`, v2: `vs ${formatDec(v29.preveda_nov26.baseline.seat_mae_major, 2)} Base 23-J`, accent: true },
      { name: 'PARTICIPACIÓN 29-N', v1: `${formatPct(v29.turnout_real_pct, 1)} real`, v2: `pred ${formatPct(v29.turnout_jul25_pct, 1)}`, accent: false }
    ].map(c => `
      <div class="comp-cell${c.accent ? ' is-final' : ''}">
        <span class="comp-name">${c.name}</span>
        <span class="comp-vals">${c.v1}</span>
        <span class="comp-vals" style="color:var(--ink-3)">${c.v2}</span>
      </div>
    `).join('');

    $('#bt-29n-tbody').innerHTML = v29.rows.map(r => {
      const hitCls = r.in_vote_ci90 ? 'delta-pos' : '';
      const diffNov = Math.abs(r.nov26_ens_seats - r.real_seats);
      const ensBetter = diffNov <= Math.abs(r.nov26_base_seats - r.real_seats);
      return `
        <tr>
          <td><span class="party-name"><i class="party-dot" style="background:${partyColor(r.code)}"></i>${r.label}</span></td>
          <td class="num"><strong>${formatDec(r.real_pct, 2)} %</strong></td>
          <td class="num ${hitCls}">${formatDec(r.jul25_pct, 1)} % <span class="mono-muted">(${formatDec(r.jul25_vote_ci[0], 1)}–${formatDec(r.jul25_vote_ci[1], 1)})</span></td>
          <td class="num"><strong>${r.real_seats}</strong></td>
          <td class="num">${r.jul25_seats} <span class="mono-muted">(${r.jul25_seats_ci[0]}–${r.jul25_seats_ci[1]})</span></td>
          <td class="num ${ensBetter ? 'delta-pos' : ''}"><strong>${r.nov26_ens_seats}</strong></td>
          <td class="num mono-muted">${r.nov26_base_seats}</td>
        </tr>
      `;
    }).join('');
  }

  const segLabel = (full, short, pct) => (pct >= 18 ? `${full} ${formatPct(pct, 1)}` : `${short} ${formatPct(pct, 1)}`);
  const wS = w.structural * 100, wM = w.mrp * 100, wG = w.ml * 100;
  $('#bt-weights-bar').innerHTML = `
    <div class="weights-seg" title="Estructural Log-Odds: ${formatPct(wS, 1)}" style="width:${wS.toFixed(1)}%;background:#264c73">${segLabel('Estructural', 'M1', wS)}</div>
    <div class="weights-seg" title="MRP censal Log-Odds: ${formatPct(wM, 1)}" style="width:${wM.toFixed(1)}%;background:#265b4a">${segLabel('MRP', 'M2', wM)}</div>
    <div class="weights-seg" title="ML GBDT Log-Odds: ${formatPct(wG, 1)}" style="width:${wG.toFixed(1)}%;background:#755226">${segLabel('ML GBDT', 'M3', wG)}</div>
  `;

  const labels = {
    baseline: 'Baseline (45d + swing prop.)',
    structural: 'M1 · Estructural Log-Odds',
    mrp: 'M2 · MRP censal Log-Odds',
    ml: 'M3 · ML GBDT Log-Odds',
    ensemble: 'Ensemble v2.0 OOS'
  };
  const wMap = {
    baseline: 'Ref.',
    structural: formatPct(w.structural * 100, 1),
    mrp: formatPct(w.mrp * 100, 1),
    ml: formatPct(w.ml * 100, 1),
    ensemble: '100,0 %'
  };

  $('#bt-summary-tbody').innerHTML = ['baseline', 'structural', 'mrp', 'ml', 'ensemble'].map(k => {
    const s = bt.summary[k];
    const beats = k !== 'baseline' && s.section_mae_pp < base.section_mae_pp;
    return `
      <tr class="${k === 'ensemble' ? 'is-highlight' : ''}">
        <td>${labels[k]}</td>
        <td class="num">${wMap[k]}</td>
        <td class="num ${beats ? 'delta-pos' : ''}"><strong>${formatDec(s.section_mae_pp, 3)}</strong></td>
        <td class="num mono-muted">${s.section_rmse_pp != null ? formatDec(s.section_rmse_pp, 3) : '—'}</td>
        <td class="num ${k !== 'baseline' && s.province_mae_pp < base.province_mae_pp ? 'delta-pos' : ''}">${formatDec(s.province_mae_pp, 3)}</td>
        <td class="num ${k !== 'baseline' && s.seat_mae_major < base.seat_mae_major ? 'delta-pos' : ''}">${formatDec(s.seat_mae_major, 2)}</td>
        <td class="num">${formatDec(s.seat_misallocated_avg, 1)}</td>
        <td class="num">${formatPct(s.ci90_coverage_pct, 1)}</td>
      </tr>
    `;
  }).join('');

  $('#bt-folds-tbody').innerHTML = bt.folds.map(f => `
    <tr>
      <td>${f.election_id} <span class="mono-muted">${f.date}</span></td>
      <td class="num">${formatInt(f.n_polls_used)}</td>
      <td class="num">${formatDec(f.turnout_mae_pp, 2)}</td>
      <td class="num mono-muted">${formatDec(f.models.baseline.section_mae_pp, 2)}</td>
      <td class="num ${f.models.ensemble.section_mae_pp < f.models.baseline.section_mae_pp ? 'delta-pos' : ''}"><strong>${formatDec(f.models.ensemble.section_mae_pp, 2)}</strong></td>
      <td class="num mono-muted">${formatDec(f.models.baseline.seat_mae_major, 2)}</td>
      <td class="num ${f.models.ensemble.seat_mae_major < f.models.baseline.seat_mae_major ? 'delta-pos' : ''}"><strong>${formatDec(f.models.ensemble.seat_mae_major, 2)}</strong></td>
    </tr>
  `).join('');

  const cw = b.meta.crosswalk_stats || {};
  $('#bt-crosswalk-row').innerHTML = Object.entries(cw).map(([pair, st]) => `
    <div class="kv-item">
      <span class="kv-label">${pair}</span>
      <span class="kv-val">${formatPct(st.exact_match_pct, 2)}</span>
    </div>
  `).join('');

  const heSource = (state.polls.house_effects_29n && Object.keys(state.polls.house_effects_29n).length)
    ? state.polls.house_effects_29n
    : state.polls.house_effects;
  const heRows = Object.entries(heSource).sort((a, b2) => (b2[1].n || 0) - (a[1].n || 0));
  $('#bt-he-tbody').innerHTML = heRows.map(([firm, d]) => `
    <tr>
      <td>${firm}</td>
      <td class="num">${formatInt(d.n)}</td>
      <td class="num ${biasClass(d.PP)}">${formatSigned(d.PP, 2, '')}</td>
      <td class="num ${biasClass(d.PSOE)}">${formatSigned(d.PSOE, 2, '')}</td>
      <td class="num ${biasClass(d.VOX)}">${formatSigned(d.VOX, 2, '')}</td>
      <td class="num ${biasClass(d.FA ?? d.SUMAR)}">${formatSigned(d.FA ?? d.SUMAR, 2, '')}</td>
    </tr>
  `).join('');
}

/* ============================================================================
 * EXPORTACIÓN DE INFORME TÉCNICO (MARKDOWN) Y UTILIDADES
 * ========================================================================== */

function exportForecastMarkdown() {
  const b = state.bundle;
  if (!b) return;
  const pr = b.national.probabilities;
  const bt = b.backtest;
  const lines = [
    `# Escrutinio · Informe de predicción electoral`,
    ``,
    `- **Fecha de referencia:** ${b.meta.reference_date}`,
    `- **Secciones censales modeladas:** ${formatInt(b.meta.n_sections_live)}`,
    `- **Sondeos ponderados:** ${formatInt(b.meta.n_polls_live)}`,
    `- **Participación prevista:** ${formatPct(b.national.turnout_mean, 1)} (IC 90 %: ${formatDec(b.national.turnout_p5, 1)}–${formatDec(b.national.turnout_p95, 1)} %)`,
    ``,
    `## Probabilidades de mayoría (≥ 176 escaños)`,
    ``,
    `- **PP + VOX:** ${formatPct(pr.pp_vox, 1)} (mediana ${b.national.blocks.pp_vox.p50}, IC 90 %: ${b.national.blocks.pp_vox.p5}–${b.national.blocks.pp_vox.p95})`,
    `- **Bloque plurinacional sin Junts:** ${formatPct(pr.pluri_no_junts, 1)} (mediana ${b.national.blocks.pluri.p50})`,
    `- **Bloque plurinacional con Junts:** ${formatPct(pr.pluri_with_junts, 1)}`,
    ``,
    `## Predicción central por candidatura`,
    ``,
    `| Partido | Voto % | IC 90 % voto | Mediana escaños | IC 90 % escaños |`,
    `|---|---:|---:|---:|---:|`,
    ...b.national.parties.map(p => `| ${partyLabel(p.party)} | ${formatDec(p.vote_mean, 1)} % | ${formatDec(p.vote_p5, 1)}–${formatDec(p.vote_p95, 1)} % | ${p.seats_p50} | ${p.seats_p5}–${p.seats_p95} |`),
    ``,
    `## Backtesting temporal estricto (2019-A, 2019-N, 2023-J)`,
    ``,
    `- **Pesos OOS:** Estructural ${formatPct(bt.ensemble_weights.structural * 100, 1)} · MRP ${formatPct(bt.ensemble_weights.mrp * 100, 1)} · ML ${formatPct(bt.ensemble_weights.ml * 100, 1)}`,
    `- **MAE sección Ensemble:** ${formatDec(bt.summary.ensemble.section_mae_pp, 2)} pp (vs. baseline ${formatDec(bt.summary.baseline.section_mae_pp, 2)} pp)`,
    `- **Cobertura empírica IC 90 %:** ${formatPct(bt.summary.ensemble.ci90_coverage_pct, 1)}`
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `escrutinio-prediccion-${b.meta.reference_date}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function statCard(label, figure, delta, isAccent = false) {
  return `
    <div class="stat-card${isAccent ? ' is-accent' : ''}">
      <span class="stat-label">${label}</span>
      <span class="stat-figure">${figure}</span>
      <span class="stat-delta">${delta}</span>
    </div>
  `;
}

function biasClass(v) {
  if (v == null || Math.abs(v) < 1.2) return '';
  return v > 0 ? 'delta-pos' : 'delta-neg';
}

init();
