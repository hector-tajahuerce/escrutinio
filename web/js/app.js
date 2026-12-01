/**
 * ESCRUTINIO · Controlador principal de la estación de inteligencia electoral
 */

import {
  partyColor, partyLabel, partyMeta, SOCIO_METRICS, CCAA_SHORT,
  formatInt, formatDec, formatPct, formatSigned
} from './constants.js';
import {
  simulateSpainElection, computeCoalitionPower, olsRegression,
  pedersenVolatility, systemNationalizationPSNS, estimateEcologicalTransfers,
  benfordSecondDigitTest, forensicKlimekAndOutliers, computeTargetingScores,
  aggregatePolls
} from './math.js';
import { renderSpainMap, renderValenciaMap } from './maps.js';
import {
  renderHemicycle, renderScatterOLS, renderPollTrendChart, renderMCHistogram,
  renderTransferMatrix, renderUrbanRuralChart, renderPowerComparisonChart,
  renderIdeology2DMap, renderBenfordChart, renderKlimekChart,
  renderShapChart, renderForecastSeriesChart
} from './charts.js';
import {
  parseCSV, autoMapElectoralCSV, buildCustomDataset,
  buildSampleCSVFromProvinces, generateMarkdownReport, downloadTextFile
} from './importer.js';

/* ============================================================================
 * ESTADO GLOBAL DE LA ESTACIÓN
 * ========================================================================== */

const MODULE_META = {
  territory:   { title: 'Territorio y targeting',    meta: '52 provincias · 8.183 municipios · 584 secciones València (INE 2024)', showElection: true },
  forecast:    { title: 'Predicción algorítmica',    meta: 'Ensemble Estructural + MRP + ML · 36.512 secciones censales · Backtesting OOS', showElection: false },
  ecology:     { title: 'Inferencia ecológica',      meta: 'Goodman + IPF · Volatilidad de Pedersen · Brecha urbano–rural',       showElection: false },
  engineering: { title: 'Ingeniería y coaliciones',  meta: 'Reformas LOREG · Gallagher & NEP · Banzhaf, Shapley-Shubik y MWC',    showElection: true },
  forensics:   { title: 'Auditoría forense',         meta: 'Benford 2.º dígito (2BL) · Huella Klimek · Z-scores contextuales',    showElection: false }
};

const state = {
  activeModule: 'territory',
  electionId: '2023J',

  // Datos cargados
  elections: null,
  topo: null,
  polls: null,
  valencia: null,
  munis: null,
  forecastBundle: null,
  customDataset: null,

  // Módulo 1: Territorio
  terrScope: 'provinces',
  terrMode: 'winner',
  terrParty: 'PP',
  terrSocio: 'renta_hh',
  selectedProv: '46',
  selectedValSec: '4625001001',
  selectedMuni: '46250',
  valDistrict: 'ALL',
  valFullExtent: false,
  muniSearch: '',
  muniProvFilter: 'ALL',
  muniSizeFilter: 'ALL',

  // Módulo 2: Motor Predictivo (Ensemble + Escenarios)
  fview: 'overview', // 'overview' | 'map' | 'shap' | 'profiles' | 'backtest'
  fmapScope: 'provinces',
  fmapMode: 'winner',
  fmapParty: 'PP',
  fmapSelectedProv: '28',
  fmapSelectedVal: '4625001001',
  shapParty: 'PP',
  mcHalfLife: 45,
  mcErrorScale: 1.0,
  mcIters: 5000,
  mcHouseEffects: true,
  mcExcludeCIS: false,
  mcWhatIf: { PP: 0, PSOE: 0, VOX: 0, SUMAR: 0, PODEMOS: 0, SALF: 0 },
  mcMobDelta: { jovenes: 0, mayores_65: 0, renta_baja: 0, renta_alta: 0, rural: 0, urbano: 0 },
  mcWorker: null,
  mcRunId: 0,
  mcResult: null,
  mcAgg: null,
  mcScenarioDirty: false,

  // Módulo 3: Ecología
  ecoPair: '19N-23J-munis',

  // Módulo 4: Ingeniería y Coaliciones
  engUseForecast: false,
  engDistrict: 'provinces',
  engMethod: 'dhondt',
  engThreshold: 3.0,
  engSeats: 350,
  engMinProv: 2,
  engResult: null,
  engBaseline: null,
  powerResult: null,
  selectedMWCIdx: 0,

  // Módulo 5: Forense
  forDataset: 'spain_munis',
  forParty: 'PP',
  forensicResult: null,

  // Importador CSV temporal
  pendingCSV: null
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

/* ============================================================================
 * ARRANQUE Y CARGA DE DATASETS OFICIALES
 * ========================================================================== */

async function init() {
  bindEvents();
  initWorker();

  try {
    const [elections, topo, polls, valencia, munis, forecastBundle] = await Promise.all([
      fetchJSON('data/spain_elections.json'),
      fetchJSON('data/spain_provinces.topojson'),
      fetchJSON('data/spain_polls.json'),
      fetchJSON('data/valencia_secciones.json'),
      fetchJSON('data/spain_municipalities.json'),
      fetchJSON('data/forecast_bundle.json').catch(() => null)
    ]);

    state.elections = elections;
    state.topo = topo;
    state.polls = polls;
    state.valencia = valencia;
    state.munis = munis;
    state.forecastBundle = forecastBundle;

    populateStaticSelects();
    buildWhatIfSliders();
    buildMobilizationSliders();

    $('#loading-banner').hidden = true;
    switchModule('territory');

    computeEngineeringState();
  } catch (err) {
    $('#loading-banner').textContent = `Error al cargar los datasets oficiales: ${err.message}`;
    console.error(err);
  }
}

async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} en ${url}`);
  return res.json();
}

function populateStaticSelects() {
  // Distritos de València
  const distSel = $('#val-district');
  for (const [code, name] of Object.entries(state.valencia.districts)) {
    const opt = document.createElement('option');
    opt.value = code;
    opt.textContent = `${code} · ${name}`;
    distSel.appendChild(opt);
  }

  // Filtro provincial de municipios
  const provSel = $('#muni-prov-filter');
  const sortedProvs = [...state.elections.provinces].sort((a, b) => a.name.localeCompare(b.name, 'es'));
  for (const p of sortedProvs) {
    const opt = document.createElement('option');
    opt.value = p.code;
    opt.textContent = p.name;
    provSel.appendChild(opt);
  }
}

function initWorker() {
  try {
    state.mcWorker = new Worker(new URL('./worker-mc.js', import.meta.url), { type: 'module' });
    state.mcWorker.onmessage = (e) => {
      if (e.data.runId !== state.mcRunId) return;
      state.mcResult = e.data;
      if (state.activeModule === 'forecast') renderForecastResults();
    };
  } catch (err) {
    console.warn('Web Worker no disponible:', err);
  }
}

/* ============================================================================
 * NAVEGACIÓN, EVENTOS Y ACCESIBILIDAD
 * ========================================================================== */

function switchModule(modId) {
  if (!MODULE_META[modId]) return;
  state.activeModule = modId;

  $$('.nav-item').forEach(btn => {
    const active = btn.dataset.module === modId;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });

  $$('.module-view').forEach(sec => {
    sec.hidden = sec.id !== `view-${modId}`;
  });

  const info = MODULE_META[modId];
  $('#topbar-title').textContent = info.title;
  $('#topbar-meta').textContent = info.meta;
  $('#global-election-wrap').hidden = !info.showElection;

  if (!state.elections) return;

  if (modId === 'territory') renderTerritoryModule();
  else if (modId === 'forecast') renderForecastModule();
  else if (modId === 'ecology') renderEcologyModule();
  else if (modId === 'engineering') renderEngineeringModule();
  else if (modId === 'forensics') renderForensicsModule();
}

function bindEvents() {
  // Navegación sidebar
  $$('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => switchModule(btn.dataset.module));
  });

  // Atajos de teclado 1–5 (si no estamos escribiendo en un input/select)
  window.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const map = { '1': 'territory', '2': 'forecast', '3': 'ecology', '4': 'engineering', '5': 'forensics' };
    if (map[e.key]) switchModule(map[e.key]);
  });

  // Selector global de elección
  $('#global-election-select').addEventListener('change', (e) => {
    state.electionId = e.target.value;
    state.engUseForecast = false;
    if (state.activeModule === 'territory') renderTerritoryModule();
    if (state.activeModule === 'engineering') renderEngineeringModule();
  });

  // Pestañas accesibles de Territorio (con navegación por flechas)
  const tabs = $$('#territory-tabs .tab-btn');
  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => setTerritoryScope(tab.dataset.scope));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const next = e.key === 'ArrowRight' ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
        tabs[next].focus();
        setTerritoryScope(tabs[next].dataset.scope);
      }
    });
  });

  // Controles Módulo 1
  $('#terr-mode').addEventListener('change', (e) => { state.terrMode = e.target.value; renderTerritoryModule(); });
  $('#terr-party').addEventListener('change', (e) => { state.terrParty = e.target.value; renderTerritoryModule(); });
  $('#terr-socio').addEventListener('change', (e) => { state.terrSocio = e.target.value; renderTerritoryModule(); });
  $('#val-district').addEventListener('change', (e) => { state.valDistrict = e.target.value; renderTerritoryModule(); });
  $('#val-full-extent').addEventListener('change', (e) => { state.valFullExtent = e.target.checked; renderTerritoryModule(); });

  let searchTimer = null;
  $('#muni-search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.muniSearch = e.target.value.trim(); renderMunicipalitiesView(); }, 120);
  });
  $('#muni-prov-filter').addEventListener('change', (e) => { state.muniProvFilter = e.target.value; renderMunicipalitiesView(); });
  $('#muni-size-filter').addEventListener('change', (e) => { state.muniSizeFilter = e.target.value; renderMunicipalitiesView(); });

  // Controles Módulo 2 (Motor Predictivo Ensemble + 5 subvistas)
  const ftabs = $$('#forecast-tabs .tab-btn');
  ftabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => setForecastSubview(tab.dataset.fview));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const next = e.key === 'ArrowRight' ? (idx + 1) % ftabs.length : (idx - 1 + ftabs.length) % ftabs.length;
        ftabs[next].focus();
        setForecastSubview(ftabs[next].dataset.fview);
      }
    });
  });

  $('#mc-send-coalitions').addEventListener('click', () => {
    state.engUseForecast = true;
    switchModule('engineering');
  });

  $('#mc-house').addEventListener('change', (e) => { state.mcHouseEffects = e.target.checked; state.mcScenarioDirty = true; runMonteCarlo(); });
  $('#mc-no-cis').addEventListener('change', (e) => { state.mcExcludeCIS = e.target.checked; state.mcScenarioDirty = true; runMonteCarlo(); });
  $('#mc-reset-whatif').addEventListener('click', () => {
    for (const k of Object.keys(state.mcWhatIf)) state.mcWhatIf[k] = 0;
    for (const k of Object.keys(state.mcMobDelta)) state.mcMobDelta[k] = 0;
    state.mcHouseEffects = true;
    state.mcExcludeCIS = false;
    state.mcScenarioDirty = false;
    state.mcResult = null;
    $('#mc-house').checked = true;
    $('#mc-no-cis').checked = false;
    buildWhatIfSliders();
    buildMobilizationSliders();
    renderForecastModule();
  });

  $('#fmap-scope').addEventListener('change', (e) => { state.fmapScope = e.target.value; renderForecastMapSubview(); });
  $('#fmap-mode').addEventListener('change', (e) => { state.fmapMode = e.target.value; renderForecastMapSubview(); });
  $('#fmap-party').addEventListener('change', (e) => { state.fmapParty = e.target.value; renderForecastMapSubview(); });
  $('#shap-party').addEventListener('change', (e) => { state.shapParty = e.target.value; renderShapSubview(); });

  // Controles Módulo 3 (Ecología)
  $('#eco-pair').addEventListener('change', (e) => { state.ecoPair = e.target.value; renderEcologyModule(); });

  // Controles Módulo 4 (Ingeniería)
  $('#eng-district').addEventListener('change', (e) => { state.engDistrict = e.target.value; renderEngineeringModule(); });
  $('#eng-method').addEventListener('change', (e) => { state.engMethod = e.target.value; renderEngineeringModule(); });
  $('#eng-threshold').addEventListener('input', (e) => {
    state.engThreshold = Number(e.target.value);
    $('#eng-thr-val').textContent = `${formatDec(state.engThreshold, 1)}%`;
    renderEngineeringModule();
  });
  $('#eng-seats').addEventListener('input', (e) => {
    state.engSeats = Number(e.target.value);
    $('#eng-seats-val').textContent = String(state.engSeats);
    renderEngineeringModule();
  });
  $('#eng-minprov').addEventListener('change', (e) => { state.engMinProv = Number(e.target.value); renderEngineeringModule(); });
  $('#eng-reset').addEventListener('click', () => {
    state.engDistrict = 'provinces';
    state.engMethod = 'dhondt';
    state.engThreshold = 3.0;
    state.engSeats = 350;
    state.engMinProv = 2;
    $('#eng-district').value = 'provinces';
    $('#eng-method').value = 'dhondt';
    $('#eng-threshold').value = '3';
    $('#eng-thr-val').textContent = '3,0%';
    $('#eng-seats').value = '350';
    $('#eng-seats-val').textContent = '350';
    $('#eng-minprov').value = '2';
    renderEngineeringModule();
  });

  // Controles Módulo 5 (Forense)
  $('#for-dataset').addEventListener('change', (e) => {
    state.forDataset = e.target.value;
    syncForensicPartySelect();
    renderForensicsModule();
  });
  $('#for-party').addEventListener('change', (e) => { state.forParty = e.target.value; renderForensicsModule(); });
  $('#for-btn-upload').addEventListener('click', () => openImportDialog());

  // Diálogos nativos (<dialog>)
  $('#btn-open-import').addEventListener('click', () => openImportDialog());
  $('#btn-open-methods').addEventListener('click', () => $('#dialog-methods').showModal());
  $$('[data-close-dialog]').forEach(btn => {
    btn.addEventListener('click', () => btn.closest('dialog')?.close());
  });
  // Cierre al hacer clic fuera del cuadro (fallback progresivo para navegadores sin closedby)
  $$('dialog.modal').forEach(dlg => {
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close();
    });
  });

  // Exportar informe técnico
  $('#btn-export-report').addEventListener('click', () => {
    if (!state.elections) return;
    if (!state.engResult) computeEngineeringState();
    if (!state.forensicResult) computeForensicState();
    const elMeta = state.elections.meta.elections.find(e => e.id === state.electionId);
    const md = generateMarkdownReport({
      electionLabel: elMeta?.label || state.electionId,
      engResult: state.engResult,
      powerResult: state.powerResult,
      mcResult: state.mcResult,
      forensicResult: state.forensicResult
    });
    downloadTextFile(`escrutinio-informe-${state.electionId.toLowerCase()}.md`, md, 'text/markdown;charset=utf-8');
  });

  bindImportDialogEvents();
}

function setTerritoryScope(scope) {
  state.terrScope = scope;
  $$('#territory-tabs .tab-btn').forEach(t => {
    t.setAttribute('aria-selected', t.dataset.scope === scope ? 'true' : 'false');
  });
  renderTerritoryModule();
}

/* ============================================================================
 * MÓDULO 1: TERRITORIO Y TARGETING
 * ========================================================================== */

function renderTerritoryModule() {
  const isVal = state.terrScope === 'valencia';
  const isMuni = state.terrScope === 'municipalities';

  $('#val-district-wrap').hidden = !isVal;
  $('#val-extent-wrap').hidden = !isVal;
  $('#terr-map-grid').hidden = isMuni;
  $('#terr-muni-panel').hidden = !isMuni;

  if (isMuni) {
    renderMunicipalitiesView();
    return;
  }

  const units = isVal ? buildValenciaUnits() : buildProvinceUnits();
  const scored = computeTargetingScores(units, state.terrParty);
  const byId = new Map(scored.map(u => [u.id, u]));

  // Asegurar selección válida
  if (isVal && !byId.has(state.selectedValSec)) state.selectedValSec = scored[0]?.id;
  if (!isVal && !byId.has(state.selectedProv)) state.selectedProv = scored[0]?.id;
  const activeId = isVal ? state.selectedValSec : state.selectedProv;

  // KPIs
  const totCenso = scored.reduce((s, u) => s + (u.censo || 0), 0);
  const totVot = scored.reduce((s, u) => s + (u.vot || 0), 0);
  const totVal = scored.reduce((s, u) => s + (u.val || 0), 0);
  const totFocus = scored.reduce((s, u) => s + (u.votes?.[state.terrParty] || 0), 0);
  const turnout = totCenso > 0 ? (totVot / totCenso) * 100 : 0;
  const focusShare = totVal > 0 ? (totFocus / totVal) * 100 : 0;
  const bisagraCount = scored.filter(u => Math.abs(u.marginToLead) <= 5.5).length;
  const avgRenta = weightedAvg(scored, u => u.socio?.renta_hh, u => u.socio?.pop || u.censo || 1);

  $('#terr-kpis').innerHTML = [
    kpiCard(isVal ? 'Secciones censales' : 'Circunscripciones', formatInt(scored.length), isVal ? 'València · 23-J 2023' : electionLabel(state.electionId)),
    kpiCard('Participación media', formatPct(turnout, 1), `${formatInt(totVot)} votantes`),
    kpiCard(`Voto ${partyLabel(state.terrParty)}`, formatPct(focusShare, 1), `${formatInt(totFocus)} votos válidos`),
    kpiCard('Territorios bisagra', formatInt(bisagraCount), 'Margen ≤ 5,5 pp respecto al líder'),
    kpiCard('Renta media hogar', `${formatInt(avgRenta)} €`, 'INE ADRH 2024 ponderado')
  ].join('');

  // Títulos y renderizado de mapa
  $('#terr-map-title').textContent = isVal
    ? 'Mapa censal de València (584 secciones · 23-J vs. INE 2024)'
    : `Mapa provincial de España (${electionLabel(state.electionId)})`;
  $('#terr-map-sub').textContent = isVal
    ? 'Arrastra para desplazar, usa la rueda para zoom o selecciona un distrito para inspeccionar secciones censales.'
    : '52 provincias con recuadro de Canarias y marcadores de Ceuta/Melilla. Haz clic para inspeccionar.';

  const mapOpts = {
    mode: state.terrMode,
    focusParty: state.terrParty,
    socioKey: state.terrSocio,
    selectedId: activeId,
    tooltipEl: $('#terr-tooltip'),
    onSelect: (id) => {
      if (isVal) state.selectedValSec = id;
      else state.selectedProv = id;
      renderTerritoryModule();
    }
  };

  if (isVal) {
    renderValenciaMap($('#terr-map-stage'), $('#terr-map-legend'), state.valencia, scored, {
      ...mapOpts,
      districtFilter: state.valDistrict,
      fullExtent: state.valFullExtent
    });
  } else {
    renderSpainMap($('#terr-map-stage'), $('#terr-map-legend'), state.topo, scored, mapOpts);
  }

  // Inspector lateral
  renderTerrInspector($('#terr-inspector'), byId.get(activeId), isVal);

  // Scatter OLS + Ranking de Targeting
  renderTerrScatterAndRanking(scored, activeId, isVal ? 'secciones de València' : '52 provincias');
}

function buildProvinceUnits() {
  const cur = state.elections.elections[state.electionId] || {};
  const prev = state.elections.elections['2019N'] || {};
  return state.elections.provinces.map(p => {
    const e = cur[p.code] || { censo: 0, vot: 0, val: 0, v: {} };
    const e19 = prev[p.code] || { val: 0, v: {} };
    const shares = {};
    const swing = {};
    for (const [k, v] of Object.entries(e.v || {})) {
      if (k === 'OTROS') continue;
      shares[k] = e.val > 0 ? (v / e.val) * 100 : 0;
    }
    for (const k of Object.keys(shares)) {
      const s19 = e19.val > 0 ? ((e19.v?.[k] || 0) / e19.val) * 100 : 0;
      swing[k] = shares[k] - s19;
    }
    const ranked = Object.entries(shares).sort((a, b) => b[1] - a[1]);
    return {
      id: p.code,
      name: p.name,
      sub: `${CCAA_SHORT[p.ccaa] || p.ccaa} · ${p.seats} escaños`,
      seats: p.seats,
      censo: e.censo,
      vot: e.vot,
      val: e.val,
      turnout: e.censo > 0 ? (e.vot / e.censo) * 100 : 0,
      votes: e.v || {},
      shares,
      swing,
      winner: ranked[0]?.[0] || null,
      margin: ranked.length >= 2 ? ranked[0][1] - ranked[1][1] : (ranked[0]?.[1] || 0),
      socio: p.socio || {}
    };
  });
}

function buildValenciaUnits() {
  return state.valencia.sections
    .filter(s => state.valDistrict === 'ALL' || s.d === state.valDistrict)
    .map(s => {
      const e23 = s.e23 || {};
      const e19 = s.e19 || {};
      const val = e23.val || 0;
      const votes = { PP: e23.PP || 0, PSOE: e23.PSOE || 0, VOX: e23.VOX || 0, SUMAR: e23.SUMAR || 0 };
      const shares = {};
      for (const [k, v] of Object.entries(votes)) shares[k] = val > 0 ? (v / val) * 100 : 0;

      const val19 = e19.val || 0;
      const s19 = {
        PP: val19 > 0 ? ((e19.PP || 0) / val19) * 100 : 0,
        PSOE: val19 > 0 ? ((e19.PSOE || 0) / val19) * 100 : 0,
        VOX: val19 > 0 ? ((e19.VOX || 0) / val19) * 100 : 0,
        SUMAR: val19 > 0 ? (((e19.UP || 0) + (e19.MP || 0)) / val19) * 100 : 0
      };
      const swing = {};
      for (const k of Object.keys(shares)) swing[k] = shares[k] - (s19[k] || 0);

      const ranked = Object.entries(shares).sort((a, b) => b[1] - a[1]);
      return {
        id: s.t,
        name: `Sección ${s.d}-${s.s}`,
        sub: `${s.dn} · Código INE ${s.t}`,
        censo: e23.c || 0,
        vot: e23.vot || 0,
        val,
        turnout: e23.c > 0 ? (e23.vot / e23.c) * 100 : 0,
        votes,
        shares,
        swing,
        winner: ranked[0]?.[0] || null,
        margin: ranked.length >= 2 ? ranked[0][1] - ranked[1][1] : 0,
        socio: s.socio || {}
      };
    });
}

function renderTerrInspector(container, u, isVal) {
  if (!u) {
    container.innerHTML = `<div class="empty-chart">Selecciona una unidad en el mapa.</div>`;
    return;
  }

  const topParties = Object.entries(u.shares)
    .filter(([, pct]) => pct >= 0.4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7);

  const barsHtml = topParties.map(([code, pct]) => `
    <div class="bar-row">
      <span class="bar-name"><i class="party-dot" style="background:${partyColor(code)}"></i>${partyLabel(code)}</span>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, pct * 1.65).toFixed(1)}%;background:${partyColor(code)}"></div></div>
      <span class="bar-val">${formatDec(pct, 1)}%</span>
    </div>
  `).join('');

  const s = u.socio || {};
  container.innerHTML = `
    <div class="inspector-head">
      <h2 class="inspector-title">${u.name}</h2>
      <p class="inspector-sub">${u.sub}</p>
    </div>

    <div class="kv-grid">
      <div class="kv-item"><span class="kv-label">Participación</span><span class="kv-val">${formatPct(u.turnout, 1)}</span></div>
      <div class="kv-item"><span class="kv-label">Censo electoral</span><span class="kv-val">${formatInt(u.censo)}</span></div>
      <div class="kv-item"><span class="kv-label">Targeting (${partyLabel(state.terrParty)})</span><span class="kv-val">${formatDec(u.targetScore, 0)} / 100</span></div>
      <div class="kv-item"><span class="kv-label">Perfil táctico</span><span class="kv-val" style="font-family:var(--font-sans);font-size:12px">${u.profile}</span></div>
    </div>

    <div class="inspector-section">
      <h3>Resultados electorales (${isVal ? '23-J 2023' : electionLabel(state.electionId)})</h3>
      <div class="bar-list">${barsHtml}</div>
    </div>

    <div class="inspector-section">
      <h3>Perfil socioeconómico (INE ADRH 2024)</h3>
      <div class="kv-grid">
        <div class="kv-item"><span class="kv-label">Renta hogar</span><span class="kv-val">${s.renta_hh ? formatInt(s.renta_hh) + ' €' : '—'}</span></div>
        <div class="kv-item"><span class="kv-label">Renta/persona</span><span class="kv-val">${s.renta_pc ? formatInt(s.renta_pc) + ' €' : '—'}</span></div>
        <div class="kv-item"><span class="kv-label">Edad media</span><span class="kv-val">${s.edad ? formatDec(s.edad, 1) + ' a.' : '—'}</span></div>
        <div class="kv-item"><span class="kv-label">Pob. ≥ 65 años</span><span class="kv-val">${s.pct_65 != null ? formatPct(s.pct_65, 1) : '—'}</span></div>
        <div class="kv-item"><span class="kv-label">Extranjera</span><span class="kv-val">${s.pct_ext != null ? formatPct(s.pct_ext, 1) : '—'}</span></div>
        <div class="kv-item"><span class="kv-label">Índice Gini</span><span class="kv-val">${s.gini != null ? formatDec(s.gini, 1) : '—'}</span></div>
      </div>
    </div>
  `;
}

function renderTerrScatterAndRanking(scored, activeId, scopeLabel) {
  const socioMeta = SOCIO_METRICS[state.terrSocio] || SOCIO_METRICS.renta_hh;
  const pts = [];
  const xs = [], ys = [], ws = [];

  for (const u of scored) {
    const xv = u.socio?.[state.terrSocio];
    const yv = u.shares?.[state.terrParty];
    if (xv != null && Number.isFinite(xv) && xv > 0 && Number.isFinite(yv)) {
      pts.push({ id: u.id, label: u.name, x: xv, y: yv });
      xs.push(xv);
      ys.push(yv);
      ws.push(Math.max(1, u.val || 1));
    }
  }

  const reg = olsRegression(xs, ys, ws);
  $('#terr-scatter-title').textContent = `Regresión OLS: ${partyLabel(state.terrParty)} vs. ${socioMeta.short} (${scopeLabel})`;
  renderScatterOLS($('#terr-scatter'), pts, reg, {
    xLabel: socioMeta.label,
    yLabel: `Voto ${partyLabel(state.terrParty)} (%)`,
    color: partyColor(state.terrParty),
    xFmt: (v) => socioMeta.unit === '€' ? formatInt(v) + '€' : formatDec(v, 1),
    highlightId: activeId
  });

  // Top 40 por Targeting Score
  const ranked = [...scored].sort((a, b) => b.targetScore - a.targetScore).slice(0, 40);
  $('#terr-rank-title').textContent = `Priorización de targeting · ${partyLabel(state.terrParty)}`;
  $('#terr-rank-tbody').innerHTML = ranked.map(u => `
    <tr class="is-clickable${u.id === activeId ? ' is-active-row' : ''}" data-pick="${u.id}">
      <td><strong>${u.name}</strong></td>
      <td><span class="pill">${u.profile}</span></td>
      <td class="num">${formatDec(Math.abs(u.marginToLead), 1)} pp</td>
      <td class="num">${formatDec(100 - u.turnout, 1)}%</td>
      <td class="num"><strong>${formatDec(u.targetScore, 0)}</strong></td>
    </tr>
  `).join('');

  $$('#terr-rank-tbody tr').forEach(tr => {
    tr.addEventListener('click', () => {
      const id = tr.dataset.pick;
      if (state.terrScope === 'valencia') state.selectedValSec = id;
      else if (state.terrScope === 'provinces') state.selectedProv = id;
      else state.selectedMuni = id;
      renderTerritoryModule();
    });
  });
}

function renderMunicipalitiesView() {
  const provNameMap = new Map(state.elections.provinces.map(p => [p.code, p.name]));
  const p23 = state.munis.p23;
  const pIdx = Math.max(0, p23.indexOf(state.terrParty));
  const query = state.muniSearch.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  const filtered = [];
  for (const r of state.munis.rows) {
    // [code, name, prov, pop, renta_hh, renta_pc, edad, pct65, gini, c23, vot23, val23, v23, c19, vot19, val19, v19]
    if (state.muniProvFilter !== 'ALL' && r[2] !== state.muniProvFilter) continue;
    const pop = r[3] || 0;
    if (state.muniSizeFilter === 'gt50k' && pop < 50000) continue;
    if (state.muniSizeFilter === '10k50k' && (pop < 10000 || pop >= 50000)) continue;
    if (state.muniSizeFilter === '2k10k' && (pop < 2000 || pop >= 10000)) continue;
    if (state.muniSizeFilter === 'lt2k' && pop >= 2000) continue;
    if (query) {
      const normName = r[1].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      if (!normName.includes(query)) continue;
    }

    const val23 = r[11] || 0;
    const v23 = r[12] || [];
    const shares = {};
    const votes = {};
    let winP = 'PP', winV = -1, secV = -1;
    for (let i = 0; i < p23.length; i++) {
      const k = p23[i];
      const vv = v23[i] || 0;
      votes[k] = vv;
      if (k !== 'OTROS') {
        const sh = val23 > 0 ? (vv / val23) * 100 : 0;
        shares[k] = sh;
        if (vv > winV) { secV = winV; winV = vv; winP = k; }
        else if (vv > secV) { secV = vv; }
      }
    }
    filtered.push({
      id: r[0],
      name: r[1],
      sub: `${provNameMap.get(r[2]) || r[2]} · ${formatInt(pop)} hab.`,
      provName: provNameMap.get(r[2]) || r[2],
      pop,
      censo: r[9] || 0,
      vot: r[10] || 0,
      val: val23,
      turnout: r[9] > 0 ? (r[10] / r[9]) * 100 : 0,
      votes,
      shares,
      winner: winP,
      margin: val23 > 0 ? ((winV - Math.max(0, secV)) / val23) * 100 : 0,
      socio: { pop, renta_hh: r[4], renta_pc: r[5], edad: r[6], pct_65: r[7], gini: r[8] }
    });
  }

  const scored = computeTargetingScores(filtered, state.terrParty);
  scored.sort((a, b) => b.pop - a.pop);

  // KPIs municipales
  const totPop = scored.reduce((s, u) => s + u.pop, 0);
  const totVot = scored.reduce((s, u) => s + u.vot, 0);
  const totCenso = scored.reduce((s, u) => s + u.censo, 0);
  const totFocus = scored.reduce((s, u) => s + (u.votes[state.terrParty] || 0), 0);
  const totVal = scored.reduce((s, u) => s + u.val, 0);

  $('#terr-kpis').innerHTML = [
    kpiCard('Municipios filtrados', formatInt(scored.length), 'De 8.183 municipios oficiales'),
    kpiCard('Población cubierta', formatInt(totPop), 'Padrón / INE ADRH 2024'),
    kpiCard('Participación 23-J', formatPct(totCenso > 0 ? (totVot / totCenso) * 100 : 0, 1), `${formatInt(totVot)} votantes`),
    kpiCard(`Voto ${partyLabel(state.terrParty)}`, formatPct(totVal > 0 ? (totFocus / totVal) * 100 : 0, 1), `${formatInt(totFocus)} votos`)
  ].join('');

  $('#muni-th-party').textContent = `${partyLabel(state.terrParty)} (%)`;
  const shown = scored.slice(0, 120);
  if (!shown.some(u => u.id === state.selectedMuni) && shown.length) state.selectedMuni = shown[0].id;
  const activeUnit = scored.find(u => u.id === state.selectedMuni) || shown[0];

  $('#muni-tbody').innerHTML = shown.map(u => `
    <tr class="is-clickable${u.id === activeUnit?.id ? ' is-active-row' : ''}" data-muni="${u.id}">
      <td><strong>${u.name}</strong></td>
      <td>${u.provName}</td>
      <td class="num">${formatInt(u.pop)}</td>
      <td class="num">${u.socio.renta_hh ? formatInt(u.socio.renta_hh) + ' €' : '—'}</td>
      <td class="num">${formatPct(u.turnout, 1)}</td>
      <td><span class="pill"><i class="party-dot" style="background:${partyColor(u.winner)}"></i>${partyLabel(u.winner)}</span></td>
      <td class="num">${formatDec(u.shares[state.terrParty] || 0, 1)}%</td>
      <td class="num">${formatDec(u.targetScore, 0)}</td>
    </tr>
  `).join('') || `<tr><td colspan="8" class="empty-chart">Sin municipios que coincidan con el filtro.</td></tr>`;

  $$('#muni-tbody tr[data-muni]').forEach(tr => {
    tr.addEventListener('click', () => {
      state.selectedMuni = tr.dataset.muni;
      renderMunicipalitiesView();
    });
  });

  renderTerrInspector($('#muni-detail'), activeUnit, false);

  // Scatter sobre muestra de hasta 500 mayores municipios filtrados para fluidez instantánea
  renderTerrScatterAndRanking(scored.slice(0, 500), activeUnit?.id, `${formatInt(Math.min(500, scored.length))} municipios`);
}

/* ============================================================================
 * MÓDULO 2: MOTOR PREDICTIVO ALGORÍTMICO (ENSEMBLE 8 SALIDAS + ESCENARIOS)
 * ========================================================================== */

function setForecastSubview(viewId) {
  state.fview = viewId;
  $$('#forecast-tabs .tab-btn').forEach(btn => {
    btn.setAttribute('aria-selected', btn.dataset.fview === viewId ? 'true' : 'false');
  });
  $$('.subview-panel').forEach(panel => {
    panel.hidden = panel.id !== `fview-${viewId}`;
  });
  renderForecastActiveSubview();
}

function buildWhatIfSliders() {
  const list = ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS', 'SALF'];
  const grid = $('#mc-whatif-grid');
  if (!grid) return;
  grid.innerHTML = list.map(p => {
    const val = state.mcWhatIf[p] || 0;
    return `
      <label class="whatif-item">
        <span class="whatif-top">
          <span><i class="party-dot" style="background:${partyColor(p)}"></i> ${partyLabel(p)}</span>
          <strong id="wi-val-${p}">${val > 0 ? '+' : ''}${formatDec(val, 1)} pp</strong>
        </span>
        <input type="range" min="-5" max="5" step="0.5" value="${val}" data-whatif="${p}" />
      </label>
    `;
  }).join('');

  grid.querySelectorAll('input[data-whatif]').forEach(inp => {
    inp.addEventListener('input', (e) => {
      const p = e.target.dataset.whatif;
      const v = Number(e.target.value);
      state.mcWhatIf[p] = v;
      state.mcScenarioDirty = true;
      $(`#wi-val-${p}`).textContent = `${v > 0 ? '+' : ''}${formatDec(v, 1)} pp`;
      runMonteCarlo();
    });
  });
}

function buildMobilizationSliders() {
  const grid = $('#mc-mob-grid');
  const strata = state.forecastBundle?.mobilization_simulator?.strata || [];
  if (!grid || !strata.length) return;
  grid.innerHTML = strata.map(s => {
    const val = state.mcMobDelta[s.id] || 0;
    return `
      <label class="whatif-item">
        <span class="whatif-top">
          <span>${s.label}</span>
          <strong id="mob-val-${s.id}">${val > 0 ? '+' : ''}${formatDec(val, 0)} pp</strong>
        </span>
        <input type="range" min="-10" max="10" step="1" value="${val}" data-mob="${s.id}" />
      </label>
    `;
  }).join('');

  grid.querySelectorAll('input[data-mob]').forEach(inp => {
    inp.addEventListener('input', (e) => {
      const id = e.target.dataset.mob;
      const v = Number(e.target.value);
      state.mcMobDelta[id] = v;
      state.mcScenarioDirty = true;
      $(`#mob-val-${id}`).textContent = `${v > 0 ? '+' : ''}${formatDec(v, 0)} pp`;
      runMonteCarlo();
    });
  });
}

function computeMobilizationAdjustedMeans(baseMeans) {
  const strata = state.forecastBundle?.mobilization_simulator?.strata;
  if (!strata || !strata.length) return { means: { ...baseMeans }, turnoutDelta: 0 };

  const baseTurnout = state.forecastBundle.national?.turnout_mean || 67.5;
  let extraVoters = 0;
  const partyAdded = {};

  for (const s of strata) {
    const d = state.mcMobDelta[s.id] || 0;
    if (d === 0) continue;
    // Peso censal del estrato × desplazamiento de participación (en puntos sobre 100)
    const dv = (s.censo_share_pct / 100) * d;
    extraVoters += dv;
    for (const [p, sh] of Object.entries(s.party_shares || {})) {
      partyAdded[p] = (partyAdded[p] || 0) + dv * (sh / 100);
    }
  }

  if (Math.abs(extraVoters) < 1e-6) return { means: { ...baseMeans }, turnoutDelta: 0 };

  const newTurnout = Math.max(40, Math.min(88, baseTurnout + extraVoters));
  const out = {};
  for (const [p, baseSh] of Object.entries(baseMeans)) {
    const baseVotes = baseTurnout * (baseSh / 100);
    const nextVotes = Math.max(0.02, baseVotes + (partyAdded[p] || 0));
    out[p] = (nextVotes / newTurnout) * 100;
  }
  return { means: out, turnoutDelta: newTurnout - baseTurnout };
}

function runMonteCarlo() {
  if (!state.polls || !state.elections) return;

  state.mcAgg = aggregatePolls(state.polls.polls, state.polls.house_effects, {
    halfLifeDays: state.mcHalfLife,
    applyHouseEffects: state.mcHouseEffects,
    excludeCIS: state.mcExcludeCIS,
    windowDays: 180,
    customAdjust: state.mcWhatIf
  });

  const { means: simMeans } = computeMobilizationAdjustedMeans(state.mcAgg.means);

  if (state.mcWorker) {
    state.mcRunId += 1;
    state.mcWorker.postMessage({
      runId: state.mcRunId,
      iterations: state.mcIters,
      means: simMeans,
      stds: state.mcAgg.stds,
      provinces: state.elections.provinces,
      base23: state.elections.elections['2023J'],
      base19: state.elections.elections['2019N'],
      pollingErrorScale: state.mcErrorScale
    });
  }
}

function renderForecastModule() {
  renderForecastKPIs();
  renderForecastActiveSubview();
}

function renderForecastActiveSubview() {
  if (state.fview === 'overview') renderForecastOverviewSubview();
  else if (state.fview === 'map') renderForecastMapSubview();
  else if (state.fview === 'shap') renderShapSubview();
  else if (state.fview === 'profiles') renderVoterProfilesSubview();
  else if (state.fview === 'backtest') renderBacktestSubview();
}

function renderForecastKPIs() {
  const b = state.forecastBundle;
  const useCustom = state.mcScenarioDirty && state.mcResult;

  if (useCustom) {
    const r = state.mcResult;
    const pr = r.probabilities;
    const { turnoutDelta } = computeMobilizationAdjustedMeans(state.mcAgg?.means || {});
    const tNow = (b?.national?.turnout_mean || 67.5) + turnoutDelta;
    $('#mc-kpis').innerHTML = [
      kpiCard('Escenario · PP + VOX ≥176', formatPct(pr.ppVox, 1), `Mediana ${r.blocks.ppVox.p50} esc. (IC 90%: ${r.blocks.ppVox.p5}–${r.blocks.ppVox.p95})`),
      kpiCard('Bloque plurinacional', formatPct(pr.pluriNoJunts, 1), `Mediana ${r.blocks.pluri.p50} esc. (sin Junts)`),
      kpiCard('Plurinacional + Junts', formatPct(pr.pluriWithJunts, 1), 'PSOE + Sumar + Pod. + ERC + Bildu + PNV + BNG + Junts'),
      kpiCard('Participación escenario', formatPct(tNow, 1), `${formatSigned(turnoutDelta, 1)} vs. base estructural`),
      kpiCard('Simulación Web Worker', `${formatInt(r.iterations)} sim.`, `Recalculado en ${r.elapsedMs} ms`, 'is-warn')
    ].join('');
    return;
  }

  if (!b) return;
  const pr = b.national.probabilities;
  const btEns = b.backtest.summary.ensemble;
  const btBase = b.backtest.summary.baseline;
  $('#mc-kpis').innerHTML = [
    kpiCard('Mayoría PP + VOX (≥176)', formatPct(pr.pp_vox, 1), `Mediana ${b.national.blocks.pp_vox.p50} esc. (IC 90%: ${b.national.blocks.pp_vox.p5}–${b.national.blocks.pp_vox.p95})`),
    kpiCard('Bloque plurinacional', formatPct(pr.pluri_no_junts, 1), `Mediana ${b.national.blocks.pluri.p50} esc. · Con Junts: ${formatPct(pr.pluri_with_junts, 1)}`),
    kpiCard('Participación prevista', formatPct(b.national.turnout_mean, 1), `IC 90%: ${formatDec(b.national.turnout_p5, 1)}–${formatDec(b.national.turnout_p95, 1)}% (Etapa 1)`),
    kpiCard('PP primera fuerza', formatPct(pr.pp_first, 1), `PSOE primera fuerza: ${formatPct(pr.psoe_first, 1)}`),
    kpiCard('MAE backtesting OOS', `${formatDec(btEns.section_mae_pp, 2)} pp`, `vs. baseline ${formatDec(btBase.section_mae_pp, 2)} pp · IC 90% = ${formatDec(btEns.ci90_coverage_pct, 1)}%`, 'is-ok')
  ].join('');
}

function renderForecastResults() {
  renderForecastKPIs();
  if (state.fview === 'overview') renderForecastOverviewSubview();
}

function renderForecastOverviewSubview() {
  const b = state.forecastBundle;
  const useCustom = state.mcScenarioDirty && state.mcResult;

  // Serie temporal del pronóstico (Output 7)
  if (b?.forecast_timeseries?.length) {
    renderForecastSeriesChart($('#mc-trend-chart'), b.forecast_timeseries, ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS']);
    $('#mc-trend-sub').textContent = `${b.forecast_timeseries.length} cortes temporales (ago 2023 – jul 2025) · ${b.meta.n_polls_live} encuestas activas · ${formatInt(b.meta.n_sections_live)} secciones censales.`;
  }

  if (useCustom) {
    const r = state.mcResult;
    $('#mc-runtime').textContent = `Escenario personalizado · ${formatInt(r.iterations)} sim. Web Worker (${r.elapsedMs} ms).`;
    renderMCHistogram($('#mc-hist-right'), r.blocks.ppVox, { title: 'Bloque PP + VOX (escenario)', color: '#1b6ca8', majorityLine: 176 });
    renderMCHistogram($('#mc-hist-left'), r.blocks.pluri, { title: 'Bloque plurinacional (escenario)', color: '#c93338', majorityLine: 176 });
    const sorted = [...r.partySummaries].filter(p => p.voteMean >= 0.1 || p.p95 > 0).sort((a, b2) => b2.mean - a.mean);
    $('#mc-seats-tbody').innerHTML = sorted.map(p => `
      <tr>
        <td><span class="party-dot" style="background:${partyColor(p.party)}"></span> <strong>${partyLabel(p.party)}</strong></td>
        <td class="num">${formatDec(p.voteMean, 1)}%</td>
        <td class="num"><strong>${p.p50}</strong></td>
        <td class="num">${p.p5}–${p.p95}</td>
      </tr>
    `).join('');
  } else if (b) {
    $('#mc-runtime').textContent = `Ensemble OOS (${formatInt(b.meta.n_sections_live)} secciones · ${formatInt(b.national.blocks.pp_vox.mean ? 4000 : 4000)} sim. Python).`;
    renderMCHistogram($('#mc-hist-right'), b.national.blocks.pp_vox, { title: 'Bloque PP + VOX (Ensemble)', color: '#1b6ca8', majorityLine: 176 });
    renderMCHistogram($('#mc-hist-left'), b.national.blocks.pluri, { title: 'Bloque plurinacional sin Junts', color: '#c93338', majorityLine: 176 });
    $('#mc-seats-tbody').innerHTML = b.national.parties.map(p => `
      <tr>
        <td><span class="party-dot" style="background:${partyColor(p.party)}"></span> <strong>${partyLabel(p.party)}</strong></td>
        <td class="num">${formatDec(p.vote_mean, 1)}% <span class="mono-muted">(${formatDec(p.vote_p5, 1)}–${formatDec(p.vote_p95, 1)})</span></td>
        <td class="num"><strong>${p.seats_p50}</strong></td>
        <td class="num">${p.seats_p5}–${p.seats_p95}</td>
      </tr>
    `).join('');
  }

  // Comparativa de voto por componente del Ensemble
  if (b?.national?.by_component) {
    const bc = b.national.by_component;
    const w = b.backtest.ensemble_weights;
    $('#mc-component-strip').innerHTML = `
      <h3>Aportación por modelo del ensemble (PP / PSOE / VOX)</h3>
      <div class="kv-grid">
        <div class="kv-item"><span class="kv-label">Estructural (${formatPct(w.structural * 100, 0)})</span><span class="kv-val">${formatDec(bc.structural.PP, 1)} / ${formatDec(bc.structural.PSOE, 1)} / ${formatDec(bc.structural.VOX, 1)}</span></div>
        <div class="kv-item"><span class="kv-label">MRP censal (${formatPct(w.mrp * 100, 0)})</span><span class="kv-val">${formatDec(bc.mrp.PP, 1)} / ${formatDec(bc.mrp.PSOE, 1)} / ${formatDec(bc.mrp.VOX, 1)}</span></div>
        <div class="kv-item"><span class="kv-label">ML GBDT (${formatPct(w.ml * 100, 0)})</span><span class="kv-val">${formatDec(bc.ml.PP, 1)} / ${formatDec(bc.ml.PSOE, 1)} / ${formatDec(bc.ml.VOX, 1)}</span></div>
        <div class="kv-item"><span class="kv-label">Ensemble final</span><span class="kv-val">${formatDec(bc.ensemble.PP, 1)} / ${formatDec(bc.ensemble.PSOE, 1)} / ${formatDec(bc.ensemble.VOX, 1)}</span></div>
      </div>
    `;
  }
}

function renderForecastMapSubview() {
  const b = state.forecastBundle;
  if (!b) return;
  const isVal = state.fmapScope === 'valencia';

  let units = [];
  if (isVal) {
    units = state.valencia.sections.map(s => {
      const pred = b.valencia_sections?.[s.t];
      const sh = pred?.shares || {};
      const ranked = Object.entries(sh).sort((a, b2) => b2[1] - a[1]);
      return {
        id: s.t,
        name: `Sección ${s.d}-${s.s}`,
        sub: `${s.dn} · Predicción Ensemble`,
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
  const activeUnit = byId.get(activeId) || units[0];

  $('#fmap-title').textContent = isVal
    ? 'Predicción censal de València (584 secciones · Ensemble + incertidumbre)'
    : 'Predicción por circunscripción en España (52 provincias · Ensemble + incertidumbre)';

  const mapOpts = {
    mode: state.fmapMode,
    focusParty: state.fmapParty,
    selectedId: activeUnit.id,
    tooltipEl: $('#fmap-tooltip'),
    onSelect: (id) => {
      if (isVal) state.fmapSelectedVal = id;
      else state.fmapSelectedProv = id;
      renderForecastMapSubview();
    }
  };

  if (isVal) {
    renderValenciaMap($('#fmap-stage'), $('#fmap-legend'), state.valencia, units, { ...mapOpts, districtFilter: 'ALL', fullExtent: false });
  } else {
    renderSpainMap($('#fmap-stage'), $('#fmap-legend'), state.topo, units, mapOpts);
  }

  // Inspector predictivo derecho
  const pm = activeUnit.predMeta || {};
  const topSh = Object.entries(activeUnit.shares || {}).sort((a, b2) => b2[1] - a[1]).slice(0, 7);
  const seatsRows = !isVal && pm.seats
    ? Object.entries(pm.seats).sort((a, b2) => b2[1].p50 - a[1].p50).map(([p, s]) =>
        `<div class="bar-row"><span class="bar-name"><i class="party-dot" style="background:${partyColor(p)}"></i>${partyLabel(p)}</span><span class="mono-muted">IC 90%: ${s.p5}–${s.p95}</span><span class="bar-val"><strong>${s.p50}</strong> esc.</span></div>`
      ).join('')
    : '';

  $('#fmap-inspector').innerHTML = `
    <div class="inspector-head">
      <h2 class="inspector-title">${activeUnit.name}</h2>
      <p class="inspector-sub">${activeUnit.sub}</p>
    </div>
    <div class="kv-grid">
      <div class="kv-item"><span class="kv-label">Ganador previsto</span><span class="kv-val" style="color:${partyColor(activeUnit.winner)}">${partyLabel(activeUnit.winner)}</span></div>
      <div class="kv-item"><span class="kv-label">Incertidumbre / vuelco</span><span class="kv-val">${formatPct(activeUnit.targetScore, 1)}</span></div>
      <div class="kv-item"><span class="kv-label">Participación prevista</span><span class="kv-val">${formatPct(activeUnit.turnout, 1)}</span></div>
      <div class="kv-item"><span class="kv-label">Margen 1.º–2.º</span><span class="kv-val">${formatDec(activeUnit.margin, 1)} pp</span></div>
    </div>
    <div class="inspector-section">
      <h3>Cuota de voto prevista (Ensemble)</h3>
      <div class="bar-list">
        ${topSh.map(([p, pct]) => `
          <div class="bar-row">
            <span class="bar-name"><i class="party-dot" style="background:${partyColor(p)}"></i>${partyLabel(p)}</span>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, pct * 1.65).toFixed(1)}%;background:${partyColor(p)}"></div></div>
            <span class="bar-val">${formatDec(pct, 1)}%</span>
          </div>
        `).join('')}
      </div>
    </div>
    ${seatsRows ? `<div class="inspector-section"><h3>Reparto de escaños previsto (IC 90%)</h3><div class="bar-list">${seatsRows}</div></div>` : ''}
  `;
}

function renderShapSubview() {
  const b = state.forecastBundle;
  if (!b?.explainability) return;
  const p = state.shapParty;
  $('#shap-title').textContent = `Factores sociodemográficos determinantes (SHAP · ${partyLabel(p)})`;
  renderShapChart($('#shap-chart'), b.explainability[p] || [], p);

  // Matriz comparativa de clivajes entre los 5 principales partidos nacionales
  const cmpParties = ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS'];
  const featMap = new Map();
  for (const cp of cmpParties) {
    for (const it of (b.explainability[cp] || [])) {
      if (!featMap.has(it.feature)) featMap.set(it.feature, { label: it.label, vals: {}, score: 0 });
      featMap.get(it.feature).vals[cp] = it.directional_pp;
      featMap.get(it.feature).score += it.importance_pp;
    }
  }
  const rows = [...featMap.values()].sort((a, b2) => b2.score - a.score).slice(0, 12);
  $('#shap-matrix-tbody').innerHTML = rows.map(r => `
    <tr>
      <td><strong>${r.label}</strong></td>
      ${cmpParties.map(cp => {
        const v = r.vals[cp];
        if (v == null) return '<td class="num">—</td>';
        const cls = v > 0.6 ? 'delta-pos' : (v < -0.6 ? 'delta-neg' : '');
        return `<td class="num ${cls}">${v > 0 ? '+' : ''}${formatDec(v, 2)}</td>`;
      }).join('')}
    </tr>
  `).join('');
}

function renderVoterProfilesSubview() {
  const b = state.forecastBundle;
  if (!b?.voter_profiles) return;

  const cis = b.meta.cis_mrp;
  $('#mrp-status-banner').innerHTML = `<strong>Modo MRP activo:</strong> <code>${cis.mode}</code> · ${cis.note}`;

  const base = b.voter_profiles._ELECTORADO;
  const order = ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS', 'SALF', 'ERC', 'JUNTS', 'BILDU', 'PNV']
    .filter(p => b.voter_profiles[p]);

  $('#mrp-profiles-grid').innerHTML = order.map(p => {
    const pr = b.voter_profiles[p];
    const dRenta = pr.renta_media_hogar - base.renta_media_hogar;
    const dEdu = pr.estudios.superiores - base.estudios.superiores;
    return `
      <div class="profile-card">
        <div class="profile-head">
          <strong><i class="party-dot" style="background:${partyColor(p)}"></i>${partyLabel(p)}</strong>
          <span class="mono-muted">${formatInt(pr.renta_media_hogar)} € (${dRenta >= 0 ? '+' : ''}${formatInt(dRenta)} €) · ${formatDec(pr.edad_media, 1)} a.</span>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Edad (18–34 / 35–64 / ≥65)</span><span>${formatDec(pr.edad.jovenes_18_34, 0)} / ${formatDec(pr.edad.adultos_35_64, 0)} / ${formatDec(pr.edad.mayores_65, 0)}%</span></div>
          <div class="stacked-bar">
            <span style="width:${pr.edad.jovenes_18_34}%;background:#5b8fb9"></span>
            <span style="width:${pr.edad.adultos_35_64}%;background:#355c7d"></span>
            <span style="width:${pr.edad.mayores_65}%;background:#1e3a5f"></span>
          </div>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Renta (Baja / Media / Alta)</span><span>${formatDec(pr.renta.baja, 0)} / ${formatDec(pr.renta.media, 0)} / ${formatDec(pr.renta.alta, 0)}%</span></div>
          <div class="stacked-bar">
            <span style="width:${pr.renta.baja}%;background:#c28d4e"></span>
            <span style="width:${pr.renta.media}%;background:#8096a8"></span>
            <span style="width:${pr.renta.alta}%;background:#2c5f4c"></span>
          </div>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Hábitat (Rural / Interm. / Ciudad)</span><span>${formatDec(pr.habitat.rural, 0)} / ${formatDec(pr.habitat.intermedio, 0)} / ${formatDec(pr.habitat.gran_ciudad, 0)}%</span></div>
          <div class="stacked-bar">
            <span style="width:${pr.habitat.rural}%;background:#6b8e5a"></span>
            <span style="width:${pr.habitat.intermedio}%;background:#8b95a5"></span>
            <span style="width:${pr.habitat.gran_ciudad}%;background:#374151"></span>
          </div>
        </div>
        <div class="stacked-mini">
          <div class="stacked-mini-label"><span>Estudios superiores (Censo 2021)</span><span><strong>${formatDec(pr.estudios.superiores, 1)}%</strong> (${dEdu >= 0 ? '+' : ''}${formatDec(dEdu, 1)} pp vs. media)</span></div>
          <div class="stacked-bar">
            <span style="width:${Math.min(100, pr.estudios.superiores)}%;background:${partyColor(p)}"></span>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function renderBacktestSubview() {
  const b = state.forecastBundle;
  if (!b?.backtest) return;
  const bt = b.backtest;
  const w = bt.ensemble_weights;

  $('#bt-protocol-sub').textContent = `${bt.protocol} · 3 convocatorias completas (2019-A, 2019-N, 2023-J) sobre ~36.400 secciones por ciclo.`;

  $('#bt-weights-bar').innerHTML = `
    <div class="weights-seg" style="width:${(w.structural * 100).toFixed(1)}%;background:#1e3a5f">Estructural ${formatPct(w.structural * 100, 1)}</div>
    <div class="weights-seg" style="width:${(w.mrp * 100).toFixed(1)}%;background:#2c7a47">MRP ${formatPct(w.mrp * 100, 1)}</div>
    <div class="weights-seg" style="width:${(w.ml * 100).toFixed(1)}%;background:#8f5310">ML GBDT ${formatPct(w.ml * 100, 1)}</div>
  `;

  const labels = {
    baseline: 'Baseline (encuestas + swing uniforme)',
    structural: 'Modelo 1 · Estructural jerárquico',
    mrp: 'Modelo 2 · MRP censal (INE / CIS)',
    ml: 'Modelo 3 · ML Gradient Boosting',
    ensemble: 'Ensemble ponderado OOS'
  };
  const weightMap = {
    baseline: 'Referencia',
    structural: formatPct(w.structural * 100, 1),
    mrp: formatPct(w.mrp * 100, 1),
    ml: formatPct(w.ml * 100, 1),
    ensemble: '100,0 %'
  };

  const baseSec = bt.summary.baseline.section_mae_pp;
  $('#bt-summary-tbody').innerHTML = ['baseline', 'structural', 'mrp', 'ml', 'ensemble'].map(k => {
    const s = bt.summary[k];
    const beats = k !== 'baseline' && s.section_mae_pp < baseSec;
    return `
      <tr class="${k === 'ensemble' ? 'is-active-row' : ''}">
        <td><strong>${labels[k]}</strong></td>
        <td class="num">${weightMap[k]}</td>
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
      <td><strong>${f.election_id}</strong> <span class="mono-muted">(${f.date})</span></td>
      <td class="num">${formatInt(f.n_polls_used)}</td>
      <td class="num">${formatDec(f.turnout_mae_pp, 2)} pp</td>
      <td class="num">${formatDec(f.models.baseline.section_mae_pp, 2)} pp</td>
      <td class="num"><strong>${formatDec(f.models.ensemble.section_mae_pp, 2)} pp</strong></td>
      <td class="num">${formatDec(f.models.ensemble.seat_mae_major, 2)}</td>
    </tr>
  `).join('');

  // Trazabilidad crosswalk
  const cw = b.meta.crosswalk_stats || {};
  $('#bt-crosswalk-strip').innerHTML = Object.entries(cw).map(([pair, st]) => `
    <div class="kv-item">
      <span class="kv-label">Crosswalk ${pair}</span>
      <span class="kv-val">${formatPct(st.exact_match_pct, 2)} exacto</span>
    </div>
  `).join('');

  // House effects empíricos
  const heRows = Object.entries(state.polls.house_effects).sort((a, b2) => (b2[1].n || 0) - (a[1].n || 0));
  $('#mc-he-tbody').innerHTML = heRows.map(([firm, d]) => `
    <tr>
      <td><strong>${firm}</strong></td>
      <td class="num">${formatInt(d.n)}</td>
      <td class="num ${biasClass(d.PP)}">${formatSigned(d.PP, 2, '')}</td>
      <td class="num ${biasClass(d.PSOE)}">${formatSigned(d.PSOE, 2, '')}</td>
      <td class="num ${biasClass(d.VOX)}">${formatSigned(d.VOX, 2, '')}</td>
      <td class="num ${biasClass(d.SUMAR)}">${formatSigned(d.SUMAR, 2, '')}</td>
    </tr>
  `).join('');
}

function biasClass(v) {
  if (v == null || Math.abs(v) < 1.2) return '';
  return v > 0 ? 'delta-pos' : 'delta-neg';
}

/* ============================================================================
 * MÓDULO 3: INFERENCIA ECOLÓGICA Y VOLATILIDAD
 * ========================================================================== */

function renderEcologyModule() {
  const { fromLabels, toLabels, units, totalFrom, totalTo, continuity, title, pedersen } = buildEcologyInputs(state.ecoPair);
  const eco = estimateEcologicalTransfers(units, fromLabels, toLabels, totalFrom, totalTo, continuity);

  // Nacionalización Jones-Mainwaring sobre 23-J 2023 (52 provincias)
  const nat = systemNationalizationPSNS(state.elections.elections['2023J'], ['PP', 'PSOE', 'VOX', 'SUMAR', 'ERC', 'JUNTS', 'BILDU', 'PNV', 'BNG', 'CC', 'UPN']);

  // Retención media en partidos homólogos
  let retSum = 0, retCnt = 0;
  for (let i = 0; i < fromLabels.length; i++) {
    const j = toLabels.indexOf(fromLabels[i]);
    if (j >= 0 && fromLabels[i] !== 'ABST' && fromLabels[i] !== 'OTROS') {
      retSum += eco.rowPctMatrix[i][j];
      retCnt++;
    }
  }
  const avgRetention = retCnt > 0 ? retSum / retCnt : 0;

  $('#eco-kpis').innerHTML = [
    kpiCard('Volatilidad de Pedersen', `${formatDec(pedersen, 1)} pp`, 'Trasvase neto agregado entre convocatorias'),
    kpiCard('Nacionalización (PSNS)', formatDec(nat.psns, 3), 'Índice Jones & Mainwaring (23-J · 52 prov.)'),
    kpiCard('Retención media estimada', formatPct(avgRetention, 1), 'Fidelidad en siglas homólogas (IPF)'),
    kpiCard('Unidades de estimación', formatInt(units.length), 'Base territorial de regresión ecológica')
  ].join('');

  $('#eco-matrix-title').textContent = `Matriz de transferencias · ${title}`;
  renderTransferMatrix($('#eco-matrix'), eco);

  // Barras PNS por partido
  $('#eco-pns-list').innerHTML = `<div class="bar-list">${nat.byParty.map(x => `
    <div class="bar-row">
      <span class="bar-name"><i class="party-dot" style="background:${partyColor(x.party)}"></i>${partyLabel(x.party)}</span>
      <div class="bar-track"><div class="bar-fill" style="width:${(x.pns * 100).toFixed(1)}%;background:${partyColor(x.party)}"></div></div>
      <span class="bar-val">${formatDec(x.pns, 2)}</span>
    </div>
  `).join('')}</div>`;

  // Brecha urbano–rural real (8.183 municipios)
  renderUrbanRuralChart($('#eco-urban-rural'), computeUrbanRuralBuckets(), ['PP', 'PSOE', 'VOX', 'SUMAR']);

  // Serie histórica Pedersen + NEPv + PSNS (2011 → 2023)
  const histPairs = [
    ['2011', '2015', '20-N 2011 → 20-D 2015'],
    ['2015', '2016', '20-D 2015 → 26-J 2016'],
    ['2016', '2019A', '26-J 2016 → 28-A 2019'],
    ['2019A', '2019N', '28-A 2019 → 10-N 2019'],
    ['2019N', '2023J', '10-N 2019 → 23-J 2023']
  ];
  $('#eco-history-tbody').innerHTML = histPairs.map(([aId, bId, lbl]) => {
    const shA = nationalShares(state.elections.elections[aId]);
    const shB = nationalShares(state.elections.elections[bId]);
    const ped = pedersenVolatility(shA.shares, shB.shares);
    const simB = simulateSpainElection(state.elections.provinces, state.elections.elections[bId]);
    const allP = Object.keys(shB.shares).filter(k => k !== 'OTROS');
    const psnsB = systemNationalizationPSNS(state.elections.elections[bId], allP).psns;
    return `
      <tr>
        <td><strong>${lbl}</strong></td>
        <td class="num">${formatDec(ped, 1)} pp</td>
        <td class="num">${formatPct(simB.turnout, 1)}</td>
        <td class="num">${formatDec(simB.indices.enpVotes, 2)}</td>
        <td class="num">${formatDec(psnsB, 2)}</td>
      </tr>
    `;
  }).join('');
}

function buildEcologyInputs(pair) {
  if (pair === '19N-23J-munis') {
    const fromLabels = ['PP', 'PSOE', 'VOX', 'UP', 'CS', 'OTROS', 'ABST'];
    const toLabels = ['PP', 'PSOE', 'VOX', 'SUMAR', 'OTROS', 'ABST'];
    const continuity = { PP: ['PP'], PSOE: ['PSOE'], VOX: ['VOX', 'PP'], UP: ['SUMAR', 'PSOE'], CS: ['PP', 'PSOE'], OTROS: ['OTROS'], ABST: ['ABST'] };
    const totF = new Array(fromLabels.length).fill(0);
    const totT = new Array(toLabels.length).fill(0);
    const units = [];

    for (const r of state.munis.rows) {
      const c19 = r[13] || 0, c23 = r[9] || 0;
      if (c19 < 25 || c23 < 25) continue;
      const v19 = r[16] || [], v23 = r[12] || [];
      // v19: [PP, PSOE, VOX, UP, CS, MP, OTROS]
      const fVotes = [
        v19[0] || 0,
        v19[1] || 0,
        v19[2] || 0,
        (v19[3] || 0) + (v19[5] || 0), // UP + MP -> espacio izquierda alternativa
        v19[4] || 0,
        Math.max(0, (r[15] || 0) - ((v19[0] || 0) + (v19[1] || 0) + (v19[2] || 0) + (v19[3] || 0) + (v19[4] || 0) + (v19[5] || 0))),
        Math.max(0, c19 - (r[15] || 0))
      ];
      // v23: [PP, PSOE, VOX, SUMAR, ERC, JUNTS, BILDU, PNV, BNG, OTROS]
      const tVotes = [
        v23[0] || 0,
        v23[1] || 0,
        v23[2] || 0,
        v23[3] || 0,
        Math.max(0, (r[11] || 0) - ((v23[0] || 0) + (v23[1] || 0) + (v23[2] || 0) + (v23[3] || 0))),
        Math.max(0, c23 - (r[11] || 0))
      ];
      const sF = fVotes.reduce((a, b) => a + b, 0) || 1;
      const sT = tVotes.reduce((a, b) => a + b, 0) || 1;
      for (let i = 0; i < totF.length; i++) totF[i] += fVotes[i];
      for (let j = 0; j < totT.length; j++) totT[j] += tVotes[j];
      units.push({ w: c23, from: fVotes.map(v => v / sF), to: tVotes.map(v => v / sT) });
    }
    const sh19 = nationalShares(state.elections.elections['2019N']).shares;
    const sh23 = nationalShares(state.elections.elections['2023J']).shares;
    return {
      fromLabels: ['PP', 'PSOE', 'VOX', 'UP', 'CS', 'OTROS', 'ABST'],
      toLabels,
      units,
      totalFrom: totF,
      totalTo: totT,
      continuity,
      title: '10-N 2019 → 23-J 2023 (8.183 municipios)',
      pedersen: pedersenVolatility(sh19, sh23)
    };
  }

  if (pair === '19N-23J-valencia') {
    const fromLabels = ['PP', 'PSOE', 'VOX', 'UP', 'CS', 'ABST'];
    const toLabels = ['PP', 'PSOE', 'VOX', 'SUMAR', 'ABST'];
    const continuity = { PP: ['PP'], PSOE: ['PSOE'], VOX: ['VOX', 'PP'], UP: ['SUMAR', 'PSOE'], CS: ['PP'], ABST: ['ABST'] };
    const totF = new Array(fromLabels.length).fill(0);
    const totT = new Array(toLabels.length).fill(0);
    const units = [];
    const shA = { PP: 0, PSOE: 0, VOX: 0, UP: 0, CS: 0 }, shB = { PP: 0, PSOE: 0, VOX: 0, SUMAR: 0 };
    let valA = 0, valB = 0;

    for (const s of state.valencia.sections) {
      const e19 = s.e19 || {}, e23 = s.e23 || {};
      if (!e19.c || !e23.c) continue;
      const fV = [e19.PP || 0, e19.PSOE || 0, e19.VOX || 0, (e19.UP || 0) + (e19.MP || 0), e19.CS || 0, Math.max(0, e19.c - (e19.val || 0))];
      const tV = [e23.PP || 0, e23.PSOE || 0, e23.VOX || 0, e23.SUMAR || 0, Math.max(0, e23.c - (e23.val || 0))];
      const sF = fV.reduce((a, b) => a + b, 0) || 1;
      const sT = tV.reduce((a, b) => a + b, 0) || 1;
      for (let i = 0; i < totF.length; i++) totF[i] += fV[i];
      for (let j = 0; j < totT.length; j++) totT[j] += tV[j];
      valA += e19.val || 0; valB += e23.val || 0;
      shA.PP += fV[0]; shA.PSOE += fV[1]; shA.VOX += fV[2]; shA.UP += fV[3]; shA.CS += fV[4];
      shB.PP += tV[0]; shB.PSOE += tV[1]; shB.VOX += tV[2]; shB.SUMAR += tV[3];
      units.push({ w: e23.c, from: fV.map(v => v / sF), to: tV.map(v => v / sT) });
    }
    for (const k of Object.keys(shA)) shA[k] = valA > 0 ? (shA[k] / valA) * 100 : 0;
    for (const k of Object.keys(shB)) shB[k] = valB > 0 ? (shB[k] / valB) * 100 : 0;
    return {
      fromLabels, toLabels, units, totalFrom: totF, totalTo: totT, continuity,
      title: '10-N 2019 → 23-J 2023 (584 secciones censales de València)',
      pedersen: pedersenVolatility(shA, shB)
    };
  }

  // Pares provinciales (52 provincias)
  const pairSpec = {
    '19N-23J-provs': { a: '2019N', b: '2023J', from: ['PP', 'PSOE', 'VOX', 'UP', 'CS', 'OTROS', 'ABST'], to: ['PP', 'PSOE', 'VOX', 'SUMAR', 'OTROS', 'ABST'], label: '10-N 2019 → 23-J 2023 (52 provincias)' },
    '19A-19N-provs': { a: '2019A', b: '2019N', from: ['PP', 'PSOE', 'VOX', 'UP', 'CS', 'OTROS', 'ABST'], to: ['PP', 'PSOE', 'VOX', 'UP', 'CS', 'OTROS', 'ABST'], label: '28-A 2019 → 10-N 2019 (52 provincias)' },
    '16-19A-provs':  { a: '2016',  b: '2019A', from: ['PP', 'PSOE', 'UP', 'CS', 'OTROS', 'ABST'],        to: ['PP', 'PSOE', 'VOX', 'UP', 'CS', 'OTROS', 'ABST'], label: '26-J 2016 → 28-A 2019 (52 provincias)' },
    '15-16-provs':   { a: '2015',  b: '2016',  from: ['PP', 'PSOE', 'UP', 'CS', 'OTROS', 'ABST'],        to: ['PP', 'PSOE', 'UP', 'CS', 'OTROS', 'ABST'],        label: '20-D 2015 → 26-J 2016 (52 provincias)' }
  }[pair];

  const eA = state.elections.elections[pairSpec.a];
  const eB = state.elections.elections[pairSpec.b];
  const totF = new Array(pairSpec.from.length).fill(0);
  const totT = new Array(pairSpec.to.length).fill(0);
  const units = [];

  const extractVec = (provObj, labels) => {
    const named = labels.filter(l => l !== 'OTROS' && l !== 'ABST');
    let sumNamed = 0;
    const vec = labels.map(l => {
      if (l === 'OTROS' || l === 'ABST') return 0;
      let v = provObj.v?.[l] || 0;
      if (l === 'UP') v += (provObj.v?.MP || 0) + (provObj.v?.IU || 0);
      sumNamed += v;
      return v;
    });
    const oIdx = labels.indexOf('OTROS');
    const aIdx = labels.indexOf('ABST');
    if (oIdx >= 0) vec[oIdx] = Math.max(0, (provObj.val || 0) - sumNamed);
    if (aIdx >= 0) vec[aIdx] = Math.max(0, (provObj.censo || 0) - (provObj.val || 0));
    return vec;
  };

  for (const p of state.elections.provinces) {
    const fV = extractVec(eA[p.code], pairSpec.from);
    const tV = extractVec(eB[p.code], pairSpec.to);
    const sF = fV.reduce((a, b) => a + b, 0) || 1;
    const sT = tV.reduce((a, b) => a + b, 0) || 1;
    for (let i = 0; i < totF.length; i++) totF[i] += fV[i];
    for (let j = 0; j < totT.length; j++) totT[j] += tV[j];
    units.push({ w: eB[p.code].censo || 1, from: fV.map(v => v / sF), to: tV.map(v => v / sT) });
  }

  return {
    fromLabels: pairSpec.from,
    toLabels: pairSpec.to,
    units,
    totalFrom: totF,
    totalTo: totT,
    continuity: { PP: ['PP', 'VOX'], PSOE: ['PSOE'], VOX: ['VOX', 'PP'], UP: ['UP', 'SUMAR'], CS: ['PP', 'CS', 'VOX'], OTROS: ['OTROS'], ABST: ['ABST'] },
    title: pairSpec.label,
    pedersen: pedersenVolatility(nationalShares(eA).shares, nationalShares(eB).shares)
  };
}

function computeUrbanRuralBuckets() {
  const specs = [
    { label: 'Menos de 1.000 hab.', short: '< 1k', min: 0, max: 1000 },
    { label: '1.000 – 5.000 hab.', short: '1k–5k', min: 1000, max: 5000 },
    { label: '5.000 – 20.000 hab.', short: '5k–20k', min: 5000, max: 20000 },
    { label: '20.000 – 50.000 hab.', short: '20k–50k', min: 20000, max: 50000 },
    { label: '50.000 – 250.000 hab.', short: '50k–250k', min: 50000, max: 250000 },
    { label: 'Más de 250.000 hab.', short: '> 250k', min: 250000, max: Infinity }
  ];
  const out = specs.map(s => ({ ...s, count: 0, val: 0, votes: { PP: 0, PSOE: 0, VOX: 0, SUMAR: 0 }, shares: {} }));
  for (const r of state.munis.rows) {
    const pop = r[3] || 0;
    const b = out.find(x => pop >= x.min && pop < x.max);
    if (!b) continue;
    b.count++;
    b.val += r[11] || 0;
    const v23 = r[12] || [];
    b.votes.PP += v23[0] || 0;
    b.votes.PSOE += v23[1] || 0;
    b.votes.VOX += v23[2] || 0;
    b.votes.SUMAR += v23[3] || 0;
  }
  for (const b of out) {
    for (const k of ['PP', 'PSOE', 'VOX', 'SUMAR']) {
      b.shares[k] = b.val > 0 ? (b.votes[k] / b.val) * 100 : 0;
    }
  }
  return out;
}

function nationalShares(elecByProv) {
  const votes = {};
  let totalValid = 0;
  for (const e of Object.values(elecByProv)) {
    totalValid += e.val || 0;
    for (const [k, v] of Object.entries(e.v || {})) votes[k] = (votes[k] || 0) + v;
  }
  const shares = {};
  for (const [k, v] of Object.entries(votes)) shares[k] = totalValid > 0 ? (v / totalValid) * 100 : 0;
  return { votes, shares, totalValid };
}

/* ============================================================================
 * MÓDULO 4: INGENIERÍA ELECTORAL Y PODER DE COALICIÓN
 * ========================================================================== */

function buildForecastElectionData() {
  const b = state.forecastBundle;
  const base23 = state.elections.elections['2023J'];
  const out = {};
  for (const p of state.elections.provinces) {
    const e23 = base23[p.code] || { censo: 0, vot: 0, val: 0 };
    const fp = b?.provinces?.[p.code];
    const t = fp?.turnout ?? 68;
    const vot = Math.round(e23.censo * (t / 100));
    const val = Math.round(vot * 0.99);
    const v = {};
    for (const [party, sh] of Object.entries(fp?.shares || {})) {
      v[party] = Math.round(val * (sh / 100));
    }
    out[p.code] = { censo: e23.censo, vot, val, bl: 0, nul: vot - val, v };
  }
  return out;
}

function computeEngineeringState() {
  const elecData = (state.engUseForecast && state.forecastBundle)
    ? buildForecastElectionData()
    : state.elections.elections[state.electionId];
  state.engBaseline = simulateSpainElection(state.elections.provinces, elecData, {
    districtMode: 'provinces',
    method: 'dhondt',
    threshold: 3.0,
    totalSeats: 350,
    minPerProv: 2
  });
  state.engResult = simulateSpainElection(state.elections.provinces, elecData, {
    districtMode: state.engDistrict,
    method: state.engMethod,
    threshold: state.engThreshold,
    totalSeats: state.engSeats,
    minPerProv: state.engMinProv
  });
  state.powerResult = computeCoalitionPower(state.engResult.seats, state.engResult.indices.majority);
  if (state.selectedMWCIdx >= state.powerResult.mwcs.length) state.selectedMWCIdx = 0;
}

function renderEngineeringModule() {
  computeEngineeringState();
  const r = state.engResult;
  const b = state.engBaseline;
  const idx = r.indices;
  const bIdx = b.indices;

  const dGal = idx.gallagher - bIdx.gallagher;
  $('#eng-kpis').innerHTML = [
    kpiCard('Gallagher (LSq)', formatDec(idx.gallagher, 2), `vs. LOREG ${formatDec(bIdx.gallagher, 2)} (${formatSigned(dGal, 2, '')})`, dGal < -0.5 ? 'is-ok' : (dGal > 1.5 ? 'is-warn' : '')),
    kpiCard('Loosemore-Hanby', formatDec(idx.loosemoreHanby, 2), `Índice de Rae: ${formatDec(idx.rae, 2)}`),
    kpiCard('NEP parlamentario', formatDec(idx.enpSeats, 2), `Electoral (NEPv): ${formatDec(idx.enpVotes, 2)}`),
    kpiCard('Malapportionment', formatPct(idx.malapportionment, 2), 'Sesgo poblacional por circunscripción'),
    kpiCard('Votos sin escaño', formatPct(idx.wastedPct, 2), `Mayoría absoluta: ${idx.majority} escaños`)
  ].join('');

  const srcLabel = state.engUseForecast ? 'Predicción Ensemble (36.512 secciones)' : electionLabel(state.electionId);
  $('#eng-hemi-sub').textContent = `${srcLabel} · Fórmula ${state.engMethod} · Barrera ${formatDec(state.engThreshold, 1)}% · Mayoría en ${idx.majority}`;
  renderHemicycle($('#eng-hemicycle'), r.seats, idx.totalSeats);
  renderPowerComparisonChart($('#eng-power-chart'), state.powerResult.parties);

  // Tabla de escaños + Δ LOREG + Sesgo + Coste por escaño
  const allP = new Set([...Object.keys(r.seats), ...Object.keys(b.seats)]);
  const rows = [...allP]
    .filter(p => p !== 'OTROS')
    .map(p => {
      const v = r.votes[p] || 0;
      const s = r.seats[p] || 0;
      const sb = b.seats[p] || 0;
      const vp = r.totalValid > 0 ? (v / r.totalValid) * 100 : 0;
      const sp = idx.totalSeats > 0 ? (s / idx.totalSeats) * 100 : 0;
      return { p, v, s, delta: s - sb, vp, sp, bias: sp - vp, cost: s > 0 ? v / s : null };
    })
    .sort((a, b2) => (b2.s - a.s) || (b2.v - a.v));

  $('#eng-seats-tbody').innerHTML = rows.map(row => `
    <tr>
      <td><span class="party-dot" style="background:${partyColor(row.p)}"></span> <strong>${partyLabel(row.p)}</strong></td>
      <td class="num">${formatInt(row.v)}</td>
      <td class="num">${formatDec(row.vp, 2)}%</td>
      <td class="num"><strong>${row.s}</strong></td>
      <td class="num ${row.delta > 0 ? 'delta-pos' : row.delta < 0 ? 'delta-neg' : ''}">${row.delta > 0 ? '+' : ''}${row.delta}</td>
      <td class="num">${formatSigned(row.bias, 2, '')}</td>
      <td class="num">${row.cost ? formatInt(row.cost) : '—'}</td>
    </tr>
  `).join('');

  // Mapa 2D ideológico + tabla MWC interactiva
  const selMWC = state.powerResult.mwcs[state.selectedMWCIdx] || null;
  renderIdeology2DMap($('#eng-ideology-2d'), r.seats, selMWC);

  const mwcs = state.powerResult.mwcs.slice(0, 20);
  $('#eng-mwc-tbody').innerHTML = mwcs.map((c, i) => `
    <tr class="is-clickable${i === state.selectedMWCIdx ? ' is-active-row' : ''}" data-mwc="${i}">
      <td>${c.members.map(m => `<span class="pill"><i class="party-dot" style="background:${partyColor(m)}"></i>${partyLabel(m)}</span>`).join(' ')}</td>
      <td class="num"><strong>${c.seats}</strong></td>
      <td class="num">${c.size}</td>
      <td class="num">${formatDec(c.spread2d, 2)}</td>
    </tr>
  `).join('') || `<tr><td colspan="4" class="empty-chart">Ninguna coalición alcanza la mayoría.</td></tr>`;

  $$('#eng-mwc-tbody tr[data-mwc]').forEach(tr => {
    tr.addEventListener('click', () => {
      state.selectedMWCIdx = Number(tr.dataset.mwc);
      renderEngineeringModule();
    });
  });
}

/* ============================================================================
 * MÓDULO 5: AUDITORÍA FORENSE ELECTORAL
 * ========================================================================== */

function syncForensicPartySelect() {
  const sel = $('#for-party');
  let parties = ['PP', 'PSOE', 'VOX', 'SUMAR'];
  if (state.forDataset === 'custom' && state.customDataset) {
    parties = state.customDataset.parties.slice(0, 12);
  }
  sel.innerHTML = parties.map(p => `<option value="${p}">${partyLabel(p)}</option>`).join('');
  if (!parties.includes(state.forParty)) state.forParty = parties[0];
  sel.value = state.forParty;
}

function computeForensicState() {
  let units = [];
  let datasetLabel = '';
  let hasAdvances = false;

  if (state.forDataset === 'custom' && state.customDataset) {
    units = state.customDataset.units;
    datasetLabel = `CSV importado · ${state.customDataset.filename}`;
  } else if (state.forDataset === 'valencia_mesas') {
    datasetLabel = 'València · 955 mesas electorales (23-J)';
    hasAdvances = true;
    units = state.valencia.mesas.map(m => {
      const pv = { PP: m[10], PSOE: m[11], VOX: m[12], SUMAR: m[13] };
      const top = Object.entries(pv).sort((a, b) => b[1] - a[1])[0];
      const dName = state.valencia.districts[m[2]] || `Dist. ${m[2]}`;
      return {
        id: m[0], name: `Mesa ${m[0]}`, group: dName,
        censo: m[3], b14h: m[4], b18h: m[5], vot: m[6], val: m[7], bl: m[8], nul: m[9],
        winnerParty: top[0], winnerVotes: top[1], partyVotes: pv
      };
    });
  } else if (state.forDataset === 'valencia_secciones') {
    datasetLabel = 'València · 584 secciones censales (23-J)';
    units = state.valencia.sections.map(s => {
      const e = s.e23 || {};
      const pv = { PP: e.PP || 0, PSOE: e.PSOE || 0, VOX: e.VOX || 0, SUMAR: e.SUMAR || 0 };
      const top = Object.entries(pv).sort((a, b) => b[1] - a[1])[0];
      return {
        id: s.t, name: `Sección ${s.d}-${s.s}`, group: s.dn,
        censo: e.c || 0, vot: e.vot || 0, val: e.val || 0, bl: e.bl || 0, nul: e.nul || 0,
        winnerParty: top[0], winnerVotes: top[1], partyVotes: pv
      };
    });
  } else {
    datasetLabel = 'España · 8.183 municipios (23-J)';
    const provMap = new Map(state.elections.provinces.map(p => [p.code, p.name]));
    const p23 = state.munis.p23;
    units = state.munis.rows.map(r => {
      const v = r[12] || [];
      const pv = {};
      let winP = 'PP', winV = -1;
      for (let i = 0; i < p23.length; i++) {
        pv[p23[i]] = v[i] || 0;
        if (p23[i] !== 'OTROS' && pv[p23[i]] > winV) { winV = pv[p23[i]]; winP = p23[i]; }
      }
      return {
        id: r[0], name: r[1], group: provMap.get(r[2]) || r[2],
        censo: r[9] || 0, vot: r[10] || 0, val: r[11] || 0, bl: 0, nul: Math.max(0, (r[10] || 0) - (r[11] || 0)),
        winnerParty: winP, winnerVotes: Math.max(0, winV), partyVotes: pv
      };
    });
  }

  const partyCounts = units.map(u => u.partyVotes?.[state.forParty] || 0);
  const benford = benfordSecondDigitTest(partyCounts);
  const klimek = forensicKlimekAndOutliers(units);

  state.forensicResult = { datasetLabel, party: state.forParty, benford, klimek, hasAdvances };
  return state.forensicResult;
}

function renderForensicsModule() {
  const f = computeForensicState();
  const { benford, klimek, hasAdvances } = f;

  const statusMeta = {
    conforme:      { text: 'Conforme (p ≥ 0,05)', cls: 'is-ok' },
    rango_acotado: { text: 'Rango acotado (ver nota)', cls: 'is-warn' },
    revision:      { text: 'Revisión (0,01 ≤ p < 0,05)', cls: 'is-warn' },
    alerta:        { text: 'Desviación significativa', cls: 'is-danger' },
    sin_datos:     { text: 'Sin datos ≥ 10 votos', cls: '' }
  }[benford.status];

  $('#for-kpis').innerHTML = [
    kpiCard('Unidades auditadas', formatInt(klimek.n), f.datasetLabel),
    kpiCard(`Benford 2BL (${partyLabel(f.party)})`, `p = ${formatDec(benford.pValue, 4)}`, `χ² = ${formatDec(benford.chi2, 2)} · ${statusMeta.text}`, statusMeta.cls),
    kpiCard('Media 2.º dígito', formatDec(benford.meanDigit, 3), `Teórica Benford: 4,187 · Rango ${formatDec(benford.logSpan, 2)} déc.`),
    kpiCard('Zona crítica Klimek', formatInt(klimek.stats.klimekFlagged), `${formatPct(klimek.stats.klimekPct, 2)} (>90% part. y >75% ganador)`, klimek.stats.klimekFlagged === 0 ? 'is-ok' : 'is-warn'),
    kpiCard('Atípicos contextuales', formatInt(klimek.stats.highZCount), 'Unidades con Z compuesto ≥ 3,0 intra-ámbito')
  ].join('');

  const noticeEl = $('#for-notice');
  if (benford.scaleWarning) {
    noticeEl.hidden = false;
    noticeEl.innerHTML = `<strong>Cautela metodológica (Deckert, Myagkov &amp; Ordeshook, 2011):</strong> El rango dinámico de los recuentos de <strong>${partyLabel(f.party)}</strong> en este conjunto es de solo <strong>${formatDec(benford.logSpan, 2)} décadas</strong> (&lt; 1,8). En mesas o secciones urbanas con censo administrativamente homogéneo (400–800 electores), el test de Benford 2BL pierde invariancia de escala y puede rechazar recuentos íntegros; contraste siempre con la huella de Klimek y los Z-scores contextuales.`;
  } else {
    noticeEl.hidden = true;
  }

  $('#for-benford-sub').textContent = `Partido ${partyLabel(f.party)} · n = ${formatInt(benford.n)} unidades con ≥ 10 votos · χ²(9) = ${formatDec(benford.chi2, 2)} · p = ${formatDec(benford.pValue, 4)}.`;
  renderBenfordChart($('#for-benford-chart'), benford);
  renderKlimekChart($('#for-klimek-chart'), klimek);

  // Tabla de outliers
  $('#for-outliers-head').innerHTML = `
    <th scope="col">Unidad</th>
    <th scope="col">Ámbito</th>
    <th scope="col" class="num">Censo</th>
    ${hasAdvances ? '<th scope="col" class="num">14h</th><th scope="col" class="num">18h</th>' : ''}
    <th scope="col" class="num">Participación</th>
    <th scope="col">Ganador</th>
    <th scope="col" class="num">% Gan.</th>
    <th scope="col" class="num">Z Part.</th>
    <th scope="col" class="num">Z Gan.</th>
    <th scope="col" class="num">Z comp.</th>
  `;

  $('#for-outliers-tbody').innerHTML = klimek.outliers.slice(0, 45).map(u => {
    const zClass = u.anomalyScore >= 3.5 ? 'pill-danger' : (u.anomalyScore >= 2.8 ? 'pill-warn' : '');
    const p14 = hasAdvances && u.censo > 0 ? formatPct((u.b14h / u.censo) * 100, 1) : '';
    const p18 = hasAdvances && u.censo > 0 ? formatPct((u.b18h / u.censo) * 100, 1) : '';
    return `
      <tr>
        <td><strong>${u.name}</strong></td>
        <td>${u.group}</td>
        <td class="num">${formatInt(u.censo)}</td>
        ${hasAdvances ? `<td class="num">${p14}</td><td class="num">${p18}</td>` : ''}
        <td class="num">${formatPct(u.turnout, 1)}</td>
        <td><span class="pill"><i class="party-dot" style="background:${partyColor(u.winnerParty)}"></i>${partyLabel(u.winnerParty)}</span></td>
        <td class="num">${formatPct(u.winnerShare, 1)}</td>
        <td class="num">${formatSigned(u.zTurnout, 2, '')}</td>
        <td class="num">${formatSigned(u.zWinner, 2, '')}</td>
        <td class="num"><span class="pill ${zClass}">${formatDec(u.anomalyScore, 2)}</span></td>
      </tr>
    `;
  }).join('');
}

/* ============================================================================
 * DIÁLOGO IMPORTADOR CSV PROPIO
 * ========================================================================== */

function openImportDialog() {
  $('#btn-clear-custom').hidden = !state.customDataset;
  $('#dialog-import').showModal();
}

function bindImportDialogEvents() {
  const drop = $('#csv-dropzone');
  const fileInput = $('#csv-file-input');

  $('#btn-pick-csv').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) readCSVFile(file);
  });

  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-dragover'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-dragover'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('is-dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file) readCSVFile(file);
  });

  $('#btn-load-sample-csv').addEventListener('click', () => {
    if (!state.elections) return;
    const csvText = buildSampleCSVFromProvinces(state.elections.provinces, state.elections.elections['2023J']);
    loadCSVText('ejemplo_espana_52_provincias_23j.csv', csvText);
  });

  $('#btn-download-template').addEventListener('click', () => {
    if (!state.elections) return;
    const csvText = buildSampleCSVFromProvinces(state.elections.provinces, state.elections.elections['2023J']);
    downloadTextFile('plantilla_escrutinio_23j.csv', csvText, 'text/csv;charset=utf-8');
  });

  $('#btn-apply-csv').addEventListener('click', () => {
    if (!state.pendingCSV) return;
    const ds = buildCustomDataset(state.pendingCSV.filename, state.pendingCSV.rows, state.pendingCSV.mapping);
    if (!ds.units.length) return;
    state.customDataset = ds;

    // Añadir opción al selector forense si no existe
    const forSel = $('#for-dataset');
    let opt = forSel.querySelector('option[value="custom"]');
    if (!opt) {
      opt = document.createElement('option');
      opt.value = 'custom';
      forSel.appendChild(opt);
    }
    opt.textContent = `CSV importado · ${ds.filename} (${formatInt(ds.units.length)} u.)`;
    state.forDataset = 'custom';
    forSel.value = 'custom';
    syncForensicPartySelect();

    const badge = $('#custom-dataset-badge');
    badge.hidden = false;
    badge.textContent = `CSV activo: ${ds.filename} (${formatInt(ds.units.length)} u.)`;

    $('#dialog-import').close();
    switchModule('forensics');
  });

  $('#btn-clear-custom').addEventListener('click', () => {
    state.customDataset = null;
    state.pendingCSV = null;
    $('#custom-dataset-badge').hidden = true;
    const forSel = $('#for-dataset');
    forSel.querySelector('option[value="custom"]')?.remove();
    state.forDataset = 'spain_munis';
    forSel.value = 'spain_munis';
    syncForensicPartySelect();
    $('#csv-preview-box').hidden = true;
    $('#btn-apply-csv').disabled = true;
    $('#dialog-import').close();
    if (state.activeModule === 'forensics') renderForensicsModule();
  });
}

function readCSVFile(file) {
  const reader = new FileReader();
  reader.onload = () => loadCSVText(file.name, String(reader.result || ''));
  reader.readAsText(file, 'utf-8');
}

function loadCSVText(filename, text) {
  const parsed = parseCSV(text);
  if (!parsed.headers.length || !parsed.rows.length) {
    $('#csv-preview-box').hidden = false;
    $('#csv-preview-summary').textContent = 'No se detectaron filas válidas en el archivo CSV.';
    $('#btn-apply-csv').disabled = true;
    return;
  }

  const mapping = autoMapElectoralCSV(parsed.headers, parsed.rows);
  state.pendingCSV = { filename, headers: parsed.headers, rows: parsed.rows, mapping };

  $('#csv-preview-box').hidden = false;
  $('#csv-preview-summary').textContent = `${filename} · ${formatInt(parsed.rows.length)} filas detectadas · ${mapping.partyCols.length} columnas de partidos (${mapping.partyCols.slice(0, 6).join(', ')}${mapping.partyCols.length > 6 ? '…' : ''})`;

  const makeSelect = (key, label) => {
    const opts = ['<option value="">(Ninguna)</option>', ...parsed.headers.map(h => `<option value="${h}"${mapping[key] === h ? ' selected' : ''}>${h}</option>`)].join('');
    return `<label>${label}<select data-map-key="${key}">${opts}</select></label>`;
  };

  $('#csv-mapping-grid').innerHTML = [
    makeSelect('colName', 'Unidad (mesa/municipio)'),
    makeSelect('colGroup', 'Ámbito (prov./distrito)'),
    makeSelect('colCenso', 'Censo electoral'),
    makeSelect('colVot', 'Votantes'),
    makeSelect('colVal', 'Votos válidos'),
    makeSelect('colNul', 'Votos nulos')
  ].join('');

  $$('#csv-mapping-grid select').forEach(sel => {
    sel.addEventListener('change', (e) => {
      state.pendingCSV.mapping[e.target.dataset.mapKey] = e.target.value || null;
    });
  });

  const headCols = parsed.headers.slice(0, 9);
  $('#csv-preview-table').innerHTML = `
    <thead><tr>${headCols.map(h => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${parsed.rows.slice(0, 6).map(r => `<tr>${headCols.map(h => `<td>${r[h] ?? ''}</td>`).join('')}</tr>`).join('')}</tbody>
  `;
  $('#btn-apply-csv').disabled = mapping.partyCols.length === 0;
}

/* ============================================================================
 * UTILIDADES UI
 * ========================================================================== */

function kpiCard(label, value, sub = '', toneClass = '') {
  return `
    <div class="kpi-card ${toneClass}">
      <span class="kpi-label">${label}</span>
      <span class="kpi-value">${value}</span>
      ${sub ? `<span class="kpi-sub">${sub}</span>` : ''}
    </div>
  `;
}

function electionLabel(id) {
  return state.elections?.meta?.elections?.find(e => e.id === id)?.label || id;
}

function weightedAvg(arr, valFn, weightFn) {
  let sw = 0, sv = 0;
  for (const x of arr) {
    const v = valFn(x);
    const w = weightFn(x);
    if (v != null && Number.isFinite(v) && v > 0 && w > 0) {
      sw += w;
      sv += w * v;
    }
  }
  return sw > 0 ? sv / sw : 0;
}

init();
