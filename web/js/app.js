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
  overview:  'Congreso de los Diputados · 350 escaños · Ensemble OOS',
  map:       'Proyección territorial · 52 provincias y 584 secciones censales de València',
  simulator: 'Simulador de escenarios · Movilización por estratos + Web Worker',
  explain:   'Explicabilidad SHAP y perfiles sociodemográficos MRP · 36.512 secciones INE',
  backtest:  'Validación temporal estricta · 2019-A, 2019-N y 2023-J sin fuga futura'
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
  simPollDelta: { PP: 0, PSOE: 0, VOX: 0, SUMAR: 0, PODEMOS: 0, SALF: 0 },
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
  $('#meta-sections').textContent = formatInt(m.n_sections_live);
  $('#meta-polls').textContent = formatInt(m.n_polls_live);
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
    statCard('Mayoría PP + VOX', formatPct(pr.pp_vox, 1), `Mediana ${b.national.blocks.pp_vox.p50} esc. · IC 90 %: ${b.national.blocks.pp_vox.p5}–${b.national.blocks.pp_vox.p95}`, true),
    statCard('Bloque plurinacional', formatPct(pr.pluri_no_junts, 1), `Con Junts: ${formatPct(pr.pluri_with_junts, 1)} · Mediana ${b.national.blocks.pluri.p50} esc.`),
    statCard('Participación prevista', formatPct(b.national.turnout_mean, 1), `IC 90 %: ${formatDec(b.national.turnout_p5, 1)}–${formatDec(b.national.turnout_p95, 1)} %`),
    statCard('Error OOS (backtesting)', `${formatDec(btEns.section_mae_pp, 2)} pp`, `vs. baseline ${formatDec(btBase.section_mae_pp, 2)} pp · IC 90 %: ${formatDec(btEns.ci90_coverage_pct, 1)} %`)
  ].join('');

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
  renderMCHistogram($('#ov-hist-right'), b.national.blocks.pp_vox, { title: 'Bloque PP + VOX', color: '#1b6ca8', majorityLine: 176 });
  renderMCHistogram($('#ov-hist-left'), b.national.blocks.pluri, { title: 'Bloque plurinacional sin Junts', color: '#c93338', majorityLine: 176 });

  // Coaliciones viables y poder pivote del Congreso previsto (mediana normalizada a 350)
  const seatsMap = normalizeSeatsTo350(b.national.parties);
  const power = computeCoalitionPower(seatsMap, 176);

  $('#ov-coalitions-list').innerHTML = power.mwcs.slice(0, 4).map(c => `
    <div class="coalition-row">
      <div class="coalition-members">
        ${c.members.map(m => `<span class="party-name"><i class="party-dot" style="background:${partyColor(m)}"></i>${partyLabel(m)}</span>`).join('')}
      </div>
      <span class="coalition-seats">${c.seats} esc.</span>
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
          <div class="pivot-track"><div class="pivot-fill" style="width:${(p.seatShare / maxP * 100).toFixed(1)}%;background:rgba(26,24,22,0.22)"></div></div>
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
    $('#hero-card-title').textContent = 'Composición prevista del Congreso';
    $('#hero-card-sub').textContent = 'Mediana de 4.000 simulaciones correlacionadas en las 52 provincias con reparto D\'Hondt';
    renderHemicycle($('#ov-hero-visual'), normalizeSeatsTo350(b.national.parties), 350);
  } else {
    $('#hero-card-title').textContent = 'Evolución del pronóstico (2023–2025)';
    $('#hero-card-sub').textContent = `${b.forecast_timeseries.length} cortes quincenales calibrados por sesgos empíricos de encuestadoras`;
    renderForecastSeriesChart($('#ov-hero-visual'), b.forecast_timeseries, ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS']);
  }

  const bc = b.national.by_component;
  const w = b.backtest.ensemble_weights;
  $('#ov-components').innerHTML = [
    { name: `Estructural · ${formatPct(w.structural * 100, 1)}`, v: bc.structural, final: false },
    { name: `MRP censal · ${formatPct(w.mrp * 100, 1)}`, v: bc.mrp, final: false },
    { name: `ML GBDT · ${formatPct(w.ml * 100, 1)}`, v: bc.ml, final: false },
    { name: 'Ensemble · 100,0 %', v: bc.ensemble, final: true }
  ].map(c => `
    <div class="comp-cell${c.final ? ' is-final' : ''}">
      <span class="comp-name">${c.name}</span>
      <span class="comp-vals">PP ${formatDec(c.v.PP, 1)} · PSOE ${formatDec(c.v.PSOE, 1)}</span>
      <span class="comp-vals" style="color:var(--ink-3)">VOX ${formatDec(c.v.VOX, 1)} · Sumar ${formatDec(c.v.SUMAR, 1)}</span>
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
    ? 'Predicción censal de València (584 secciones)'
    : 'Predicción por provincia en España (52 circunscripciones)';
  $('#fmap-sub').textContent = isVal
    ? 'Arrastra para desplazar, usa la rueda para zoom y selecciona una sección'
    : 'Selecciona cualquier provincia, Canarias, Ceuta o Melilla para inspeccionar el pronóstico';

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

  const parties = ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS', 'SALF'];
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
  if (!state.polls || !state.elections || !state.simWorker) return;

  state.simAgg = aggregatePolls(state.polls.polls, state.polls.house_effects, {
    halfLifeDays: 45,
    applyHouseEffects: state.simHouseEffects,
    excludeCIS: state.simExcludeCIS,
    windowDays: 180,
    customAdjust: state.simPollDelta
  });

  const { means } = computeMobilizationAdjustedMeans(state.simAgg.means);
  state.simRunId += 1;
  state.simWorker.postMessage({
    runId: state.simRunId,
    iterations: 5000,
    means,
    stds: state.simAgg.stds,
    provinces: state.elections.provinces,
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

    $('#sim-runtime').textContent = `Escenario personalizado · ${formatInt(r.iterations)} elecciones D'Hondt en ${r.elapsedMs} ms`;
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

    renderMCHistogram($('#sim-hist-block'), r.blocks.ppVox, { title: 'Bloque PP + VOX (escenario activo)', color: '#1b4d3e', majorityLine: 176 });
    return;
  }

  const pr = b.national.probabilities;
  $('#sim-stats').innerHTML = [
    statCard('Base · PP + VOX', formatPct(pr.pp_vox, 1), `Mediana ${b.national.blocks.pp_vox.p50} esc.`, true),
    statCard('Bloque plurinacional', formatPct(pr.pluri_no_junts, 1), `Con Junts: ${formatPct(pr.pluri_with_junts, 1)}`),
    statCard('Participación base', formatPct(b.national.turnout_mean, 1), 'Etapa 1 sobre 36.512 secciones'),
    statCard('Estado del simulador', 'Base OOS', 'Mueve un control para simular')
  ].join('');

  $('#sim-runtime').textContent = 'Mostrando el pronóstico base del ensemble (mueve cualquier control para simular)';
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

  renderMCHistogram($('#sim-hist-block'), b.national.blocks.pp_vox, { title: 'Bloque PP + VOX (pronóstico base)', color: '#1b6ca8', majorityLine: 176 });
}

/* ============================================================================
 * VISTA 4 · ESTRATOS SOCIALES, EXPLICABILIDAD SHAP Y MRP
 * ========================================================================== */

function renderExplainView() {
  const b = state.bundle;
  const p = state.shapParty;

  $('#shap-title').textContent = `Factores determinantes · ${partyLabel(p)}`;
  renderShapChart($('#shap-chart'), b.explainability[p] || [], p);

  const cmp = ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS'];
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
    ? `MRP individual entrenado sobre ${formatInt(cis.n_respondents)} entrevistas del CIS y 36.512 secciones INE`
    : 'Postestratificación multinivel sobre 36.512 secciones del INE (sin microdatos CIS en data/raw/cis/)';

  const base = b.voter_profiles._ELECTORADO;
  const order = ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS', 'SALF', 'ERC', 'JUNTS', 'BILDU', 'PNV']
    .filter(k => b.voter_profiles[k]);

  $('#mrp-profiles-grid').innerHTML = order.map(code => {
    const pr = b.voter_profiles[code];
    const dRenta = pr.renta_media_hogar - base.renta_media_hogar;
    const dEdu = pr.estudios.superiores - base.estudios.superiores;
    return `
      <div class="profile-card">
        <div class="profile-head">
          <strong><i class="party-dot" style="background:${partyColor(code)}"></i>${partyLabel(code)}</strong>
          <span class="mono-muted">${formatInt(pr.renta_media_hogar)} € (${dRenta >= 0 ? '+' : ''}${formatInt(dRenta)} €) · ${formatDec(pr.edad_media, 1)} a.</span>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Edad (18–34 / 35–64 / ≥65)</span><span>${formatDec(pr.edad.jovenes_18_34, 0)} / ${formatDec(pr.edad.adultos_35_64, 0)} / ${formatDec(pr.edad.mayores_65, 0)} %</span></div>
          <div class="stacked-bar">
            <span style="width:${pr.edad.jovenes_18_34}%;background:#84a397"></span>
            <span style="width:${pr.edad.adultos_35_64}%;background:#476e60"></span>
            <span style="width:${pr.edad.mayores_65}%;background:#1b4d3e"></span>
          </div>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Renta (Baja / Media / Alta)</span><span>${formatDec(pr.renta.baja, 0)} / ${formatDec(pr.renta.media, 0)} / ${formatDec(pr.renta.alta, 0)} %</span></div>
          <div class="stacked-bar">
            <span style="width:${pr.renta.baja}%;background:#c2955e"></span>
            <span style="width:${pr.renta.media}%;background:#969188"></span>
            <span style="width:${pr.renta.alta}%;background:#4a5e56"></span>
          </div>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Hábitat (Rural / Interm. / Ciudad)</span><span>${formatDec(pr.habitat.rural, 0)} / ${formatDec(pr.habitat.intermedio, 0)} / ${formatDec(pr.habitat.gran_ciudad, 0)} %</span></div>
          <div class="stacked-bar">
            <span style="width:${pr.habitat.rural}%;background:#79936d"></span>
            <span style="width:${pr.habitat.intermedio}%;background:#a8a298"></span>
            <span style="width:${pr.habitat.gran_ciudad}%;background:#494540"></span>
          </div>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Estudios superiores (Censo 2021)</span><span>${formatDec(pr.estudios.superiores, 1)} % (${dEdu >= 0 ? '+' : ''}${formatDec(dEdu, 1)} pp)</span></div>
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
    statCard('MAE sección (Ensemble)', `${formatDec(ens.section_mae_pp, 2)} pp`, `vs. baseline ${formatDec(base.section_mae_pp, 2)} pp`, true),
    statCard('MAE provincia', `${formatDec(ens.province_mae_pp, 2)} pp`, `vs. baseline ${formatDec(base.province_mae_pp, 2)} pp`),
    statCard('MAE escaños Congreso', formatDec(ens.seat_mae_major, 2), `vs. baseline ${formatDec(base.seat_mae_major, 2)} escaños`),
    statCard('Calibración IC 90 %', formatPct(ens.ci90_coverage_pct, 1), 'Objetivo nominal: 90,0 %')
  ].join('');

  // Bloque de validación prospectiva real 29-N 2026
  const v29 = bt.validation_29n;
  const card29 = $('#bt-29n-card');
  if (v29 && card29) {
    card29.hidden = false;
    $('#bt-29n-kpis').innerHTML = [
      { name: 'Bloque PP + VOX (+UPN)', v1: `${v29.blocks_jul25.pp_vox} pred. · ${v29.blocks_real.pp_vox} real`, v2: 'Pronóstico ciego a 16 meses', accent: true },
      { name: 'Ganador provincial (52)', v1: `${v29.blind_jul25.winner_hits} / 52 (${formatPct(v29.blind_jul25.winner_hits / 52 * 100, 1)})`, v2: `MAE prov. Jul-25: ${formatDec(v29.blind_jul25.province_mae_pp, 2)} pp`, accent: false },
      { name: 'MAE escaños (sondeos Nov-26)', v1: `${formatDec(v29.preveda_nov26.ensemble.seat_mae_major, 2)} Ensemble`, v2: `vs. ${formatDec(v29.preveda_nov26.baseline.seat_mae_major, 2)} Baseline 23-J`, accent: true },
      { name: 'Participación real 29-N', v1: `${formatPct(v29.turnout_real_pct, 1)} real`, v2: `vs. ${formatPct(v29.turnout_jul25_pct, 1)} estructural sin campaña`, accent: false }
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

  $('#bt-weights-bar').innerHTML = `
    <div class="weights-seg" style="width:${(w.structural * 100).toFixed(1)}%;background:#1b4d3e">Estructural ${formatPct(w.structural * 100, 1)}</div>
    <div class="weights-seg" style="width:${(w.mrp * 100).toFixed(1)}%;background:#4c6e62">MRP ${formatPct(w.mrp * 100, 1)}</div>
    <div class="weights-seg" style="width:${(w.ml * 100).toFixed(1)}%;background:#8f6532">ML GBDT ${formatPct(w.ml * 100, 1)}</div>
  `;

  const labels = {
    baseline: 'Baseline (encuestas + swing uniforme)',
    structural: 'Modelo 1 · Estructural jerárquico',
    mrp: 'Modelo 2 · MRP censal (INE / CIS)',
    ml: 'Modelo 3 · ML Gradient Boosting',
    ensemble: 'Ensemble ponderado OOS'
  };
  const wMap = {
    baseline: 'Referencia',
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
        <td class="num ${beats ? 'delta-pos' : ''}"><strong>${formatDec(s.section_mae_pp, 2)} pp</strong></td>
        <td class="num">${formatDec(s.province_mae_pp, 2)} pp</td>
        <td class="num">${formatDec(s.seat_mae_major, 2)}</td>
        <td class="num">${formatDec(s.seat_misallocated_avg, 1)}</td>
        <td class="num">${formatPct(s.ci90_coverage_pct, 1)}</td>
      </tr>
    `;
  }).join('');

  $('#bt-folds-tbody').innerHTML = bt.folds.map(f => `
    <tr>
      <td>${f.election_id} <span class="mono-muted">${f.date}</span></td>
      <td class="num">${formatInt(f.n_polls_used)}</td>
      <td class="num">${formatDec(f.turnout_mae_pp, 2)} pp</td>
      <td class="num">${formatDec(f.models.baseline.section_mae_pp, 2)} pp</td>
      <td class="num"><strong>${formatDec(f.models.ensemble.section_mae_pp, 2)} pp</strong></td>
      <td class="num">${formatDec(f.models.ensemble.seat_mae_major, 2)}</td>
    </tr>
  `).join('');

  const cw = b.meta.crosswalk_stats || {};
  $('#bt-crosswalk-row').innerHTML = Object.entries(cw).map(([pair, st]) => `
    <div class="kv-item">
      <span class="kv-label">${pair}</span>
      <span class="kv-val">${formatPct(st.exact_match_pct, 2)}</span>
    </div>
  `).join('');

  const heRows = Object.entries(state.polls.house_effects).sort((a, b2) => (b2[1].n || 0) - (a[1].n || 0));
  $('#bt-he-tbody').innerHTML = heRows.map(([firm, d]) => `
    <tr>
      <td>${firm}</td>
      <td class="num">${formatInt(d.n)}</td>
      <td class="num ${biasClass(d.PP)}">${formatSigned(d.PP, 2, '')}</td>
      <td class="num ${biasClass(d.PSOE)}">${formatSigned(d.PSOE, 2, '')}</td>
      <td class="num ${biasClass(d.VOX)}">${formatSigned(d.VOX, 2, '')}</td>
      <td class="num ${biasClass(d.SUMAR)}">${formatSigned(d.SUMAR, 2, '')}</td>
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
