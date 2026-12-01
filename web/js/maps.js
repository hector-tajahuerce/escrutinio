/**
 * ESCRUTINIO · Motor cartográfico SVG (España 52 provincias TopoJSON + València 584 secciones GeoJSON)
 * Cero dependencias externas: decodificador TopoJSON nativo, proyección corregida por latitud,
 * recuadro oficial de Canarias, marcadores clicables de Ceuta/Melilla y pan/zoom en València.
 */

import { partyColor, partyLabel, formatDec, formatInt, formatPct, formatSigned, SOCIO_METRICS } from './constants.js';

/* ============================================================================
 * 1. DECODIFICADOR TOPOJSON NATIVO (LIGERO Y EXACTO)
 * ========================================================================== */

export function decodeTopoJSON(topology, objectName) {
  const obj = topology.objects[objectName];
  if (!obj) return [];

  const scale = topology.transform?.scale || [1, 1];
  const translate = topology.transform?.translate || [0, 0];

  const decodedArcs = topology.arcs.map(arc => {
    let x = 0, y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return [x * scale[0] + translate[0], y * scale[1] + translate[1]];
    });
  });

  function stitchRing(arcIndices) {
    const coords = [];
    for (const idx of arcIndices) {
      const arc = idx >= 0 ? decodedArcs[idx] : decodedArcs[~idx].slice().reverse();
      for (let i = coords.length > 0 ? 1 : 0; i < arc.length; i++) {
        coords.push(arc[i]);
      }
    }
    return coords;
  }

  return obj.geometries.map(g => {
    let polygons = [];
    if (g.type === 'Polygon') {
      polygons = [g.arcs.map(stitchRing)];
    } else if (g.type === 'MultiPolygon') {
      polygons = g.arcs.map(poly => poly.map(stitchRing));
    }
    return {
      id: g.id,
      properties: g.properties || {},
      polygons
    };
  });
}

/* ============================================================================
 * 2. ESCALAS DE COLOR CARTOGRÁFICAS (SOBRIAS Y LEGIBLES)
 * ========================================================================== */

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ];
}

function mixHex(hexA, hexB, t) {
  const clamped = Math.max(0, Math.min(1, t));
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const r = Math.round(r1 + (r2 - r1) * clamped);
  const g = Math.round(g1 + (g2 - g1) * clamped);
  const b = Math.round(b1 + (b2 - b1) * clamped);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Escala secuencial de 5 paradas sobria (papel -> azul acero profundo o tono partido).
 */
export function sequentialColor(t, palette = 'slate') {
  const c = Math.max(0, Math.min(1, t));
  if (palette === 'slate') {
    const stops = ['#eef1f4', '#c5d2e0', '#84a3c2', '#446d96', '#1e3a5f'];
    return multiStop(stops, c);
  }
  if (palette === 'teal') {
    const stops = ['#edf3f1', '#bdd8d0', '#7bb3a4', '#3f8373', '#1d5448'];
    return multiStop(stops, c);
  }
  if (palette === 'amber') {
    const stops = ['#f5f1e8', '#e5d1a7', '#d2a85f', '#b47b2a', '#7c4d12'];
    return multiStop(stops, c);
  }
  // Tinte basado en color de partido
  return mixHex('#f0f1ee', palette, 0.16 + c * 0.82);
}

/**
 * Escala divergente (negativo rojo terracota <-> neutro marfil <-> positivo azul acero).
 */
export function divergingColor(val, maxAbs = 12) {
  const t = Math.max(-1, Math.min(1, val / Math.max(0.5, maxAbs)));
  if (t >= 0) return mixHex('#f2f1ec', '#1e4e79', t);
  return mixHex('#f2f1ec', '#b03a37', -t);
}

function multiStop(stops, t) {
  const pos = t * (stops.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(stops.length - 1, lo + 1);
  return mixHex(stops[lo], stops[hi], pos - lo);
}

/**
 * Calcula color y leyenda para una unidad territorial según el modo de capa activo.
 */
function resolveChoropleth(units, mode, focusParty, socioKey) {
  const colors = new Map();
  let legend = { type: 'categorical', title: 'Candidatura ganadora', items: [] };

  if (mode === 'winner') {
    const counts = new Map();
    for (const u of units) {
      const col = u.winner ? partyColor(u.winner) : '#d5d8dc';
      // Modular suavemente por margen de victoria (35%–95% intensidad para distinguir fortalezas)
      const strength = Math.max(0.42, Math.min(0.96, 0.42 + (u.margin || 0) / 35));
      colors.set(u.id, u.winner ? mixHex('#f4f4f1', col, strength) : '#e4e6e8');
      if (u.winner) counts.set(u.winner, (counts.get(u.winner) || 0) + 1);
    }
    const topParties = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 7);
    legend = {
      type: 'categorical',
      title: 'Fuerza más votada (intensidad por margen)',
      items: topParties.map(([p, cnt]) => ({ label: `${partyLabel(p)} (${cnt})`, color: partyColor(p) }))
    };
    return { colors, legend };
  }

  // Modos cuantitativos
  const vals = [];
  for (const u of units) {
    let v = null;
    if (mode === 'party') v = u.shares?.[focusParty] ?? 0;
    else if (mode === 'turnout') v = u.turnout;
    else if (mode === 'swing') v = u.swing?.[focusParty] ?? 0;
    else if (mode === 'targeting' || mode === 'uncertainty') v = u.targetScore;
    else if (mode === 'socio') v = u.socio?.[socioKey];
    if (v != null && Number.isFinite(v)) vals.push(v);
  }

  if (!vals.length) return { colors, legend };
  const sorted = [...vals].sort((a, b) => a - b);
  const p05 = sorted[Math.floor(sorted.length * 0.04)] ?? sorted[0];
  const p95 = sorted[Math.floor(sorted.length * 0.96)] ?? sorted[sorted.length - 1];
  const lo = p05;
  const hi = p95 > lo ? p95 : lo + 1;

  if (mode === 'swing') {
    const maxAbs = Math.max(4, Math.max(Math.abs(lo), Math.abs(hi)));
    for (const u of units) {
      const v = u.swing?.[focusParty];
      colors.set(u.id, v != null ? divergingColor(v, maxAbs) : '#e4e6e8');
    }
    legend = {
      type: 'diverging',
      title: `Variación 10-N → 23-J (${partyLabel(focusParty)}, pp)`,
      minLabel: formatSigned(-maxAbs, 1, ' pp'),
      midLabel: '0,0 pp',
      maxLabel: formatSigned(maxAbs, 1, ' pp')
    };
    return { colors, legend };
  }

  let palette = 'slate';
  let title = '';
  let fmt = (v) => formatDec(v, 1);

  if (mode === 'party') {
    palette = partyColor(focusParty);
    title = `Cuota de voto · ${partyLabel(focusParty)} (%)`;
    fmt = (v) => formatPct(v, 1);
  } else if (mode === 'turnout') {
    palette = 'teal';
    title = 'Participación electoral (%)';
    fmt = (v) => formatPct(v, 1);
  } else if (mode === 'uncertainty') {
    palette = 'amber';
    title = 'Incertidumbre / probabilidad de vuelco (%)';
    fmt = (v) => formatPct(v, 1);
  } else if (mode === 'targeting') {
    palette = 'amber';
    title = `Índice de targeting · ${partyLabel(focusParty)} (0–100)`;
    fmt = (v) => formatDec(v, 0);
  } else if (mode === 'socio') {
    const m = SOCIO_METRICS[socioKey] || { label: socioKey, fmt: v => formatDec(v, 1) };
    palette = socioKey === 'gini' ? 'amber' : 'slate';
    title = `${m.label} (INE 2024)`;
    fmt = m.fmt;
  }

  for (const u of units) {
    let v = null;
    if (mode === 'party') v = u.shares?.[focusParty] ?? 0;
    else if (mode === 'turnout') v = u.turnout;
    else if (mode === 'targeting' || mode === 'uncertainty') v = u.targetScore;
    else if (mode === 'socio') v = u.socio?.[socioKey];
    if (v == null || !Number.isFinite(v)) {
      colors.set(u.id, '#e4e6e8');
    } else {
      const t = (v - lo) / (hi - lo);
      colors.set(u.id, sequentialColor(t, palette));
    }
  }

  legend = {
    type: 'sequential',
    title,
    palette,
    minLabel: fmt(lo),
    midLabel: fmt((lo + hi) / 2),
    maxLabel: fmt(hi)
  };
  return { colors, legend };
}

/* ============================================================================
 * 3. MAPA DE ESPAÑA (52 PROVINCIAS + RECUADRO CANARIAS + CEUTA/MELILLA)
 * ========================================================================== */

let cachedSpainFeatures = null;

export function renderSpainMap(container, legendContainer, topology, units, opts = {}) {
  const {
    mode = 'winner',
    focusParty = 'PP',
    socioKey = 'renta_hh',
    selectedId = null,
    onSelect = () => {},
    tooltipEl = null
  } = opts;

  if (!cachedSpainFeatures) {
    cachedSpainFeatures = decodeTopoJSON(topology, 'provinces')
      .filter(f => f.id && f.id !== '54'); // Excluir enclave no electoral
  }

  const unitMap = new Map(units.map(u => [u.id, u]));
  const { colors, legend } = resolveChoropleth(units, mode, focusParty, socioKey);

  const W = 740;
  const H = 490;

  // Proyección Península + Baleares (corrección coseno en 40° N)
  const cosPen = Math.cos((40 * Math.PI) / 180);
  const penLonMin = -9.6, penLonMax = 4.65;
  const penLatMin = 35.1, penLatMax = 43.95;
  const penScale = Math.min(
    (W - 44) / ((penLonMax - penLonMin) * cosPen),
    (H - 36) / (penLatMax - penLatMin)
  );
  const penW = (penLonMax - penLonMin) * cosPen * penScale;
  const penX0 = (W - penW) / 2 + 12;
  const penY0 = 16;

  function projPen([lon, lat]) {
    const x = penX0 + (lon - penLonMin) * cosPen * penScale;
    const y = penY0 + (penLatMax - lat) * penScale;
    return [x, y];
  }

  // Proyección recuadro Canarias (abajo izquierda)
  const cosCan = Math.cos((28.3 * Math.PI) / 180);
  const canLonMin = -18.3, canLonMax = -13.25;
  const canLatMin = 27.55, canLatMax = 29.45;
  const boxX = 14, boxY = H - 104, boxW = 196, boxH = 90;
  const canScale = Math.min(
    (boxW - 18) / ((canLonMax - canLonMin) * cosCan),
    (boxH - 22) / (canLatMax - canLatMin)
  );
  function projCan([lon, lat]) {
    const x = boxX + 9 + (lon - canLonMin) * cosCan * canScale;
    const y = boxY + 18 + (canLatMax - lat) * canScale;
    return [x, y];
  }

  const isCanary = (id) => id === '35' || id === '38';

  function polygonsToPath(polygons, proj) {
    let d = '';
    for (const poly of polygons) {
      for (const ring of poly) {
        if (ring.length < 3) continue;
        for (let i = 0; i < ring.length; i++) {
          const [px, py] = proj(ring[i]);
          d += (i === 0 ? 'M' : 'L') + px.toFixed(1) + ',' + py.toFixed(1);
        }
        d += 'Z';
      }
    }
    return d;
  }

  const pathsHtml = [];
  for (const feat of cachedSpainFeatures) {
    if (feat.id === '51' || feat.id === '52') continue; // Ceuta y Melilla con marcadores legibles abajo
    const proj = isCanary(feat.id) ? projCan : projPen;
    const d = polygonsToPath(feat.polygons, proj);
    const fill = colors.get(feat.id) || '#e4e6e8';
    const isSel = feat.id === selectedId;
    pathsHtml.push(
      `<path class="map-feature${isSel ? ' is-selected' : ''}" data-id="${feat.id}" d="${d}" fill="${fill}" />`
    );
  }

  // Marcadores clicables de Ceuta (51) y Melilla (52) con coordenadas claras al sur de Andalucía
  const enclaves = [
    { id: '51', label: 'Ceuta', x: 298, y: H - 24 },
    { id: '52', label: 'Melilla', x: 378, y: H - 24 }
  ];
  const enclavesHtml = enclaves.map(e => {
    const fill = colors.get(e.id) || '#e4e6e8';
    const isSel = e.id === selectedId;
    return `
      <g class="map-enclave${isSel ? ' is-selected' : ''}" data-id="${e.id}" transform="translate(${e.x},${e.y})">
        <rect x="-32" y="-11" width="64" height="22" rx="4" fill="${fill}" stroke="${isSel ? '#131820' : 'rgba(19,24,32,0.28)'}" stroke-width="${isSel ? 1.8 : 1}" />
        <text x="0" y="3.5" text-anchor="middle" class="enclave-label">${e.label}</text>
      </g>
    `;
  }).join('');

  container.innerHTML = `
    <svg class="geo-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Mapa electoral de las 52 provincias de España">
      <g class="canary-inset">
        <rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="4" fill="#fafaf8" stroke="rgba(19,24,32,0.14)" stroke-dasharray="3 2" />
        <text x="${boxX + 8}" y="${boxY + 13}" class="inset-label">Canarias</text>
      </g>
      <g class="map-layer">${pathsHtml.join('')}</g>
      <g class="enclaves-layer">${enclavesHtml}</g>
    </svg>
  `;

  renderLegend(legendContainer, legend);
  wireMapInteraction(container, unitMap, { mode, focusParty, socioKey, onSelect, tooltipEl });
}

/* ============================================================================
 * 4. MAPA DE VALÈNCIA (584 SECCIONES CENSALES CON PAN / ZOOM Y FILTRO DISTRITO)
 * ========================================================================== */

export function renderValenciaMap(container, legendContainer, valData, units, opts = {}) {
  const {
    mode = 'winner',
    focusParty = 'PP',
    socioKey = 'renta_hh',
    selectedId = null,
    districtFilter = 'ALL',
    fullExtent = false,
    onSelect = () => {},
    tooltipEl = null
  } = opts;

  const unitMap = new Map(units.map(u => [u.id, u]));
  const { colors, legend } = resolveChoropleth(units, mode, focusParty, socioKey);

  // Calcular bounding box según filtro de distrito o núcleo urbano vs término completo
  const focusSections = valData.sections.filter(s => {
    if (districtFilter !== 'ALL') return s.d === districtFilter;
    if (!fullExtent) return s.d !== '19' && s.d !== '17'; // Núcleo urbano compacto (566 secciones legibles)
    return true;
  });

  let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
  const expandRing = (ring) => {
    for (const [lon, lat] of ring) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  };
  for (const s of focusSections) {
    if (s.g.t === 'P') s.g.c.forEach(expandRing);
    else s.g.c.forEach(poly => poly.forEach(expandRing));
  }

  const W = 740, H = 490;
  const pad = 18;
  const cosVal = Math.cos((39.47 * Math.PI) / 180);
  const spanX = Math.max(0.004, (maxLon - minLon) * cosVal);
  const spanY = Math.max(0.004, maxLat - minLat);
  const scale = Math.min((W - pad * 2) / spanX, (H - pad * 2) / spanY);
  const drawnW = spanX * scale;
  const drawnH = spanY * scale;
  const x0 = (W - drawnW) / 2;
  const y0 = (H - drawnH) / 2;

  const proj = ([lon, lat]) => [
    x0 + (lon - minLon) * cosVal * scale,
    y0 + (maxLat - lat) * scale
  ];

  function geomToPath(g) {
    const polys = g.t === 'P' ? [g.c] : g.c;
    let d = '';
    for (const poly of polys) {
      for (const ring of poly) {
        if (ring.length < 3) continue;
        for (let i = 0; i < ring.length; i++) {
          const [px, py] = proj(ring[i]);
          d += (i === 0 ? 'M' : 'L') + px.toFixed(1) + ',' + py.toFixed(1);
        }
        d += 'Z';
      }
    }
    return d;
  }

  const pathsHtml = valData.sections.map(s => {
    const d = geomToPath(s.g);
    const dimmed = districtFilter !== 'ALL' && s.d !== districtFilter;
    const fill = dimmed ? '#ecece8' : (colors.get(s.t) || '#e4e6e8');
    const isSel = s.t === selectedId;
    return `<path class="map-feature map-section${isSel ? ' is-selected' : ''}${dimmed ? ' is-dimmed' : ''}" data-id="${s.t}" d="${d}" fill="${fill}" />`;
  });

  container.innerHTML = `
    <div class="valencia-zoom-controls" aria-label="Controles de zoom del mapa">
      <button type="button" class="zoom-btn" data-zoom="in" title="Acercar">+</button>
      <button type="button" class="zoom-btn" data-zoom="out" title="Alejar">−</button>
      <button type="button" class="zoom-btn" data-zoom="reset" title="Restablecer vista">1:1</button>
    </div>
    <svg class="geo-svg is-pannable" viewBox="0 0 ${W} ${H}" role="img" aria-label="Mapa de las 584 secciones censales de València">
      <g class="map-viewport" transform="translate(0,0) scale(1)">
        ${pathsHtml.join('')}
      </g>
    </svg>
  `;

  // Activar pan y zoom suave en el mapa de València
  const svg = container.querySelector('svg');
  const vp = container.querySelector('.map-viewport');
  let z = 1, tx = 0, ty = 0;
  let dragging = false, startX = 0, startY = 0, moved = false;

  const applyTransform = () => {
    vp.setAttribute('transform', `translate(${tx.toFixed(1)},${ty.toFixed(1)}) scale(${z.toFixed(3)})`);
  };

  container.querySelectorAll('.zoom-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.zoom;
      if (act === 'reset') { z = 1; tx = 0; ty = 0; }
      else {
        const factor = act === 'in' ? 1.35 : 1 / 1.35;
        const nextZ = Math.max(0.85, Math.min(8, z * factor));
        const cx = W / 2, cy = H / 2;
        tx = cx - (cx - tx) * (nextZ / z);
        ty = cy - (cy - ty) * (nextZ / z);
        z = nextZ;
      }
      applyTransform();
    });
  });

  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = svg.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * W;
    const my = ((e.clientY - rect.top) / rect.height) * H;
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    const nextZ = Math.max(0.85, Math.min(8, z * factor));
    tx = mx - (mx - tx) * (nextZ / z);
    ty = my - (my - ty) * (nextZ / z);
    z = nextZ;
    applyTransform();
  }, { passive: false });

  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
  });
  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const rect = svg.getBoundingClientRect();
    const dx = ((e.clientX - startX) / rect.width) * W;
    const dy = ((e.clientY - startY) / rect.height) * H;
    if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
    startX = e.clientX;
    startY = e.clientY;
    tx += dx;
    ty += dy;
    applyTransform();
  });
  window.addEventListener('pointerup', () => { dragging = false; });

  renderLegend(legendContainer, legend);
  wireMapInteraction(container, unitMap, {
    mode, focusParty, socioKey, tooltipEl,
    onSelect: (id) => { if (!moved) onSelect(id); }
  });
}

/* ============================================================================
 * 5. INTERACCIÓN COMPARTIDA (TOOLTIP + LEYENDA)
 * ========================================================================== */

function wireMapInteraction(container, unitMap, { mode, focusParty, socioKey, onSelect, tooltipEl }) {
  const svg = container.querySelector('svg');
  if (!svg) return;

  const findFeature = (target) => target.closest('[data-id]');

  svg.addEventListener('pointermove', (e) => {
    const el = findFeature(e.target);
    if (!el || !tooltipEl) {
      if (tooltipEl) tooltipEl.hidden = true;
      return;
    }
    const u = unitMap.get(el.dataset.id);
    if (!u) { tooltipEl.hidden = true; return; }

    let metricRow = '';
    if (mode === 'winner') {
      metricRow = `<div class="tt-row"><span>Ganador</span><strong style="color:${partyColor(u.winner)}">${partyLabel(u.winner)} (${formatPct(u.shares?.[u.winner], 1)})</strong></div>
                   <div class="tt-row"><span>Margen 1.º–2.º</span><strong>${formatDec(u.margin, 1)} pp</strong></div>`;
    } else if (mode === 'party') {
      metricRow = `<div class="tt-row"><span>${partyLabel(focusParty)}</span><strong>${formatPct(u.shares?.[focusParty], 1)}</strong></div>`;
    } else if (mode === 'turnout') {
      metricRow = `<div class="tt-row"><span>Participación</span><strong>${formatPct(u.turnout, 1)}</strong></div>`;
    } else if (mode === 'swing') {
      metricRow = `<div class="tt-row"><span>Cambio 19-N → 23-J (${partyLabel(focusParty)})</span><strong>${formatSigned(u.swing?.[focusParty], 1)}</strong></div>`;
    } else if (mode === 'uncertainty') {
      metricRow = `<div class="tt-row"><span>Riesgo de vuelco</span><strong>${formatPct(u.targetScore, 1)} · ${u.profile}</strong></div>`;
    } else if (mode === 'targeting') {
      metricRow = `<div class="tt-row"><span>Targeting (${partyLabel(focusParty)})</span><strong>${formatDec(u.targetScore, 0)} / 100 · ${u.profile}</strong></div>`;
    } else if (mode === 'socio') {
      const m = SOCIO_METRICS[socioKey];
      metricRow = `<div class="tt-row"><span>${m?.short || socioKey}</span><strong>${m ? m.fmt(u.socio?.[socioKey]) : formatDec(u.socio?.[socioKey], 1)}</strong></div>`;
    }

    tooltipEl.innerHTML = `
      <div class="tt-title">${u.name}</div>
      ${u.sub ? `<div class="tt-sub">${u.sub}</div>` : ''}
      ${metricRow}
      <div class="tt-row"><span>Participación</span><strong>${formatPct(u.turnout, 1)}</strong></div>
      ${u.socio?.renta_hh ? `<div class="tt-row"><span>Renta hogar INE</span><strong>${formatInt(u.socio.renta_hh)} €</strong></div>` : ''}
    `;
    tooltipEl.hidden = false;

    const hostRect = container.getBoundingClientRect();
    const x = e.clientX - hostRect.left + 14;
    const y = e.clientY - hostRect.top + 14;
    const maxW = hostRect.width - tooltipEl.offsetWidth - 8;
    const maxH = hostRect.height - tooltipEl.offsetHeight - 8;
    tooltipEl.style.left = Math.max(8, Math.min(maxW, x)) + 'px';
    tooltipEl.style.top = Math.max(8, Math.min(maxH, y)) + 'px';
  });

  svg.addEventListener('pointerleave', () => {
    if (tooltipEl) tooltipEl.hidden = true;
  });

  svg.addEventListener('click', (e) => {
    const el = findFeature(e.target);
    if (el && el.dataset.id) onSelect(el.dataset.id);
  });
}

function renderLegend(el, legend) {
  if (!el || !legend) return;
  if (legend.type === 'categorical') {
    el.innerHTML = `
      <div class="legend-title">${legend.title}</div>
      <div class="legend-chips">
        ${legend.items.map(it => `<span class="legend-chip"><i style="background:${it.color}"></i>${it.label}</span>`).join('')}
      </div>
    `;
    return;
  }

  let grad = '';
  if (legend.type === 'diverging') {
    grad = 'linear-gradient(90deg, #b03a37 0%, #f2f1ec 50%, #1e4e79 100%)';
  } else if (legend.palette === 'slate') {
    grad = 'linear-gradient(90deg, #eef1f4, #84a3c2, #1e3a5f)';
  } else if (legend.palette === 'teal') {
    grad = 'linear-gradient(90deg, #edf3f1, #7bb3a4, #1d5448)';
  } else if (legend.palette === 'amber') {
    grad = 'linear-gradient(90deg, #f5f1e8, #d2a85f, #7c4d12)';
  } else {
    grad = `linear-gradient(90deg, #f0f1ee, ${legend.palette})`;
  }

  el.innerHTML = `
    <div class="legend-title">${legend.title}</div>
    <div class="legend-ramp">
      <div class="legend-bar" style="background:${grad}"></div>
      <div class="legend-labels">
        <span>${legend.minLabel}</span>
        <span>${legend.midLabel}</span>
        <span>${legend.maxLabel}</span>
      </div>
    </div>
  `;
}
