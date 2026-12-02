/**
 * ESCRUTINIO // TTY · Motor de gráficos 100% ASCII / Unicode / Braille (sin SVG)
 * Hemiciclo semicircular (350 escaños), mapa rasterizado desde TopoJSON (52 prov. y València),
 * series temporales Braille (2x4 subpíxeles), histogramas Monte Carlo (octavos de bloque) y SHAP.
 */

import { partyColor, partyLabel, partyMeta, formatDec, formatInt, formatPct, formatSigned } from './constants.js';
import { decodeTopoJSON } from './maps.js';

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function padR(str, len) {
  const s = String(str);
  return s.length >= len ? s.slice(0, len) : s + ' '.repeat(len - s.length);
}

function padL(str, len) {
  const s = String(str);
  return s.length >= len ? s.slice(0, len) : ' '.repeat(len - s.length) + s;
}

/* ============================================================================
 * 1. HEMICICLO SEMICIRCULAR EN CARACTERES (MALLA SIMÉTRICA EXACTA DE 350 ESCAÑOS)
 * ========================================================================== */

let cachedHemiSlots350 = null;
let cachedHemiSlots99 = null;

function buildHemicycleSlots(cfg) {
  const { COLS, ROWS, cx, cy, aspect, rIn, rOut } = cfg;
  const slots = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const dx = (c - cx) / aspect;
      const dy = cy - r;
      if (dy < 0) continue;
      const dist = Math.hypot(dx, dy);
      if (dist >= rIn && dist <= rOut) {
        const angle = Math.atan2(dy, dx); // π (izq) -> 0 (der)
        slots.push({ r, c, angle, dist });
      }
    }
  }
  slots.sort((a, b) => b.angle - a.angle || b.dist - a.dist);
  return { ...cfg, slots };
}

function getHemicycleSlots(totalSeats = 350) {
  if (totalSeats <= 110) {
    if (!cachedHemiSlots99) {
      // Malla calibrada 25x12 exacta de 99 escaños para Les Corts (49 izq + 1 centro + 49 der)
      cachedHemiSlots99 = buildHemicycleSlots({
        COLS: 25, ROWS: 12, cx: 12, cy: 11.2, aspect: 1.12, rIn: 5.25, rOut: 9.0, firstRow: 3, spineCol: -1
      });
    }
    return cachedHemiSlots99;
  }
  if (!cachedHemiSlots350) {
    // Malla calibrada 38x16 con pasillo central exacto (175 izq | 175 der = 350 exactos)
    cachedHemiSlots350 = buildHemicycleSlots({
      COLS: 38, ROWS: 16, cx: 18.5, cy: 15.2, aspect: 1.18, rIn: 6.0, rOut: 14.9, firstRow: 1, spineCol: 18
    });
  }
  return cachedHemiSlots350;
}

export function renderAsciiHemicycle(container, seatsMap, opts = {}) {
  const { totalSeats = 350, highlightSet = null } = opts;
  const entries = Object.entries(seatsMap)
    .filter(([, s]) => s > 0)
    .sort((a, b) => partyMeta(a[0]).lr - partyMeta(b[0]).lr);

  const actualTotal = entries.reduce((acc, [, s]) => acc + s, 0) || totalSeats;
  const majority = Math.floor(actualTotal / 2) + 1;
  const { COLS, ROWS, slots, firstRow, spineCol } = getHemicycleSlots(actualTotal);

  const grid = Array.from({ length: ROWS }, () =>
    Array.from({ length: COLS }, () => ({ ch: ' ', color: null, title: null }))
  );

  let idx = 0;
  for (const [party, count] of entries) {
    const col = partyColor(party);
    const lbl = partyLabel(party);
    const inCoal = !highlightSet || highlightSet.has(party);
    for (let k = 0; k < count && idx < slots.length; k++, idx++) {
      const s = slots[idx];
      grid[s.r][s.c] = {
        ch: inCoal ? '●' : '·',
        color: inCoal ? col : '#333d4f',
        title: `${lbl}: ${count}`
      };
    }
  }

  const charLines = [];
  for (let r = firstRow; r < ROWS; r++) {
    let line = '';
    for (let c = 0; c < COLS; c++) {
      const cell = grid[r][c];
      if (!cell.color) {
        line += cell.ch;
      } else {
        const t = cell.title ? ` title="${esc(cell.title)}"` : '';
        line += `<span style="color:${cell.color}"${t}>${cell.ch}</span>`;
      }
      if (spineCol >= 0 && c === spineCol) {
        line += (r <= ROWS - 5) ? '<span class="c-dim">┆</span>' : ' ';
      } else if (c < COLS - 1) {
        line += ' ';
      }
    }
    charLines.push(line);
  }

  const visWidth = COLS * 2 - 1;
  const overlayCenter = (lineIdx, text, cls) => {
    const r = lineIdx + firstRow;
    if (r < 0 || r >= ROWS) return;
    let out = '';
    const midStart = Math.floor(visWidth / 2) - Math.floor(text.length / 2);
    let visCol = 0;
    for (let c = 0; c < COLS; c++) {
      const cell = grid[r][c];
      const inText = visCol >= midStart && visCol < midStart + text.length && !cell.color;
      if (inText) {
        out += `<span class="${cls}">${esc(text[visCol - midStart])}</span>`;
      } else if (!cell.color) {
        out += ' ';
      } else {
        const t = cell.title ? ` title="${esc(cell.title)}"` : '';
        out += `<span style="color:${cell.color}"${t}>${cell.ch}</span>`;
      }
      visCol++;
      if (c < COLS - 1) {
        const inGap = visCol >= midStart && visCol < midStart + text.length;
        out += inGap ? `<span class="${cls}">${esc(text[visCol - midStart])}</span>` : ' ';
        visCol++;
      }
    }
    charLines[lineIdx] = out;
  };

  overlayCenter(charLines.length - 3, `${actualTotal}`, 'c-bold');
  overlayCenter(charLines.length - 1, `MAY. ${majority}`, 'c-muted');

  const legend = entries.map(([p, s]) => {
    const inCoal = !highlightSet || highlightSet.has(p);
    const op = inCoal ? '' : ' style="opacity:0.35"';
    return `<span class="ascii-leg-item"${op}><span style="color:${partyColor(p)}">●</span>${esc(p)} <strong>${s}</strong></span>`;
  }).join(' ');

  container.innerHTML = `
    <pre class="ascii-canvas ascii-hemi" role="img" aria-label="Hemiciclo ASCII de ${actualTotal} escaños">${charLines.join('\n')}</pre>
    <div class="ascii-legend">${legend}</div>
  `;
}

/* ============================================================================
 * 2. MAPA DE ESPAÑA RASTERIZADO DESDE TOPOJSON (52 PROVINCIAS INTERACTIVAS)
 * ========================================================================== */

let cachedAsciiSpainGrid = null;

function pointInRing(px, py, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect = ((yi > py) !== (yj > py)) &&
      (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygons(px, py, polygons) {
  for (const poly of polygons) {
    if (!poly.length) continue;
    if (pointInRing(px, py, poly[0])) {
      let inHole = false;
      for (let h = 1; h < poly.length; h++) {
        if (pointInRing(px, py, poly[h])) { inHole = true; break; }
      }
      if (!inHole) return true;
    }
  }
  return false;
}

function buildSpainAsciiRaster(topology) {
  if (cachedAsciiSpainGrid) return cachedAsciiSpainGrid;

  const feats = decodeTopoJSON(topology, 'provinces')
    .filter(f => f.id && f.id !== '54' && f.id !== '51' && f.id !== '52');

  const COLS = 66;
  const ROWS = 27;

  // Península + Baleares (corrección coseno 40°N + relación aspecto fuente ~2.05)
  const penLonMin = -9.55, penLonMax = 4.55;
  const penLatMin = 35.45, penLatMax = 43.95;

  // Recuadro Canarias abajo izquierda: cols 1..20, rows 21..25
  const canBox = { c0: 1, c1: 20, r0: 21, r1: 25 };
  const canLonMin = -18.35, canLonMax = -13.20;
  const canLatMin = 27.55, canLatMax = 29.50;

  // Precalcular bounding boxes de cada provincia para acelerar el rasterizado
  const penFeats = [];
  const canFeats = [];
  for (const f of feats) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const poly of f.polygons) {
      for (const ring of poly) {
        for (const [x, y] of ring) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const item = { id: f.id, polygons: f.polygons, minX, maxX, minY, maxY };
    if (f.id === '35' || f.id === '38') canFeats.push(item);
    else penFeats.push(item);
  }

  const grid = Array.from({ length: ROWS }, () => Array(COLS).fill(null));

  // Rasterizar Península + Baleares
  for (let r = 0; r < ROWS; r++) {
    const lat = penLatMax - ((r + 0.5) / ROWS) * (penLatMax - penLatMin);
    for (let c = 0; c < COLS; c++) {
      // No pisar el recuadro de Canarias
      if (r >= canBox.r0 - 1 && r <= canBox.r1 + 1 && c >= canBox.c0 - 1 && c <= canBox.c1 + 1) continue;
      const lon = penLonMin + ((c + 0.5) / COLS) * (penLonMax - penLonMin);
      for (const f of penFeats) {
        if (lon < f.minX || lon > f.maxX || lat < f.minY || lat > f.maxY) continue;
        if (pointInPolygons(lon, lat, f.polygons)) {
          grid[r][c] = f.id;
          break;
        }
      }
    }
  }

  // Rasterizar Canarias en su recuadro con 2x2 supersampling para islas pequeñas
  const canW = canBox.c1 - canBox.c0 + 1;
  const canH = canBox.r1 - canBox.r0 + 1;
  for (let r = canBox.r0; r <= canBox.r1; r++) {
    for (let c = canBox.c0; c <= canBox.c1; c++) {
      let found = null;
      for (const sy of [0.25, 0.75]) {
        const lat = canLatMax - (((r - canBox.r0) + sy) / canH) * (canLatMax - canLatMin);
        for (const sx of [0.25, 0.75]) {
          const lon = canLonMin + (((c - canBox.c0) + sx) / canW) * (canLonMax - canLonMin);
          for (const f of canFeats) {
            if (lon < f.minX || lon > f.maxX || lat < f.minY || lat > f.maxY) continue;
            if (pointInPolygons(lon, lat, f.polygons)) {
              found = f.id;
              break;
            }
          }
          if (found) break;
        }
        if (found) break;
      }
      if (found) grid[r][c] = found;
    }
  }

  // Asegurar que cada provincia pequeña (p.ej. Álava, Gipuzkoa, Bizkaia) tenga al menos 1 celda (centroide)
  const present = new Set();
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (grid[r][c]) present.add(grid[r][c]);
  for (const f of penFeats) {
    if (present.has(f.id)) continue;
    const midLon = (f.minX + f.maxX) / 2;
    const midLat = (f.minY + f.maxY) / 2;
    const c = Math.max(0, Math.min(COLS - 1, Math.round(((midLon - penLonMin) / (penLonMax - penLonMin)) * (COLS - 1))));
    const r = Math.max(0, Math.min(ROWS - 1, Math.round(((penLatMax - midLat) / (penLatMax - penLatMin)) * (ROWS - 1))));
    grid[r][c] = f.id;
  }

  cachedAsciiSpainGrid = { grid, COLS, ROWS, canBox };
  return cachedAsciiSpainGrid;
}

export function renderAsciiSpainMap(container, topology, units, opts = {}) {
  const { mode = 'winner', focusParty = 'PP', selectedId = null, onSelect = () => {} } = opts;
  const { grid, COLS, ROWS, canBox } = buildSpainAsciiRaster(topology);
  const unitMap = new Map(units.map(u => [u.id, u]));

  const maxPartyShare = mode === 'party'
    ? Math.max(15, ...units.map(u => u.shares?.[focusParty] || 0))
    : 40;

  const cellStyle = (id, isBorder) => {
    const u = unitMap.get(id);
    if (!u) return { ch: '·', color: '#2b3446' };
    const isSel = id === selectedId;

    if (mode === 'diff') {
      if (u.flipped) return { ch: '█', color: isSel ? '#ffffff' : partyColor(u.winner) };
      return { ch: '░', color: isSel ? '#ffffff' : '#2b3446' };
    }

    if (mode === 'uncertainty') {
      const unc = u.targetScore || 0;
      const ch = isSel ? '█' : (unc >= 30 ? '█' : unc >= 18 ? '▓' : unc >= 8 ? '▒' : '░');
      const color = isSel ? '#ffffff' : (unc >= 30 ? '#f85149' : unc >= 18 ? '#e5b567' : unc >= 8 ? '#58a6ff' : '#3a465c');
      return { ch, color };
    }

    if (mode === 'party') {
      const sh = u.shares?.[focusParty] || 0;
      const ratio = sh / maxPartyShare;
      const ch = isSel ? '█' : (ratio >= 0.72 ? '█' : ratio >= 0.48 ? '▓' : ratio >= 0.28 ? '▒' : ratio >= 0.12 ? '░' : '·');
      return { ch, color: isSel ? '#ffffff' : partyColor(focusParty) };
    }

    // Modo ganador: intensidad por margen (█ sólido, ▓ medio, ▒ disputado) + blanco si seleccionada
    const margin = u.margin || 0;
    const ch = isSel ? '█' : (margin >= 14 ? '█' : margin >= 6 ? '▓' : '▒');
    const col = isSel ? '#ffffff' : partyColor(u.winner);
    return { ch: isBorder && !isSel && margin < 14 ? '▓' : ch, color: col };
  };

  // Construir filas ASCII con marco de Canarias integrado
  const rowsHtml = [];
  for (let r = 0; r < ROWS; r++) {
    let line = '';
    for (let c = 0; c < COLS; c++) {
      // Marco de Canarias
      const bx0 = canBox.c0 - 1, bx1 = canBox.c1 + 1, by0 = canBox.r0 - 1, by1 = canBox.r1 + 1;
      if (r === by0 && c === bx0) { line += '<span class="c-dim">┌</span>'; continue; }
      if (r === by0 && c === bx1) { line += '<span class="c-dim">┐</span>'; continue; }
      if (r === by1 && c === bx0) { line += '<span class="c-dim">└</span>'; continue; }
      if (r === by1 && c === bx1) { line += '<span class="c-dim">┘</span>'; continue; }
      if (r === by0 && c > bx0 && c < bx1) {
        const lbl = '─Canarias───────────';
        line += `<span class="c-dim">${lbl[c - bx0 - 1] || '─'}</span>`;
        continue;
      }
      if (r === by1 && c > bx0 && c < bx1) { line += '<span class="c-dim">─</span>'; continue; }
      if ((c === bx0 || c === bx1) && r > by0 && r < by1) { line += '<span class="c-dim">│</span>'; continue; }

      const id = grid[r][c];
      if (!id) {
        line += ' ';
        continue;
      }
      const isBorder = (grid[r]?.[c - 1] !== id) || (grid[r]?.[c + 1] !== id);
      const { ch, color } = cellStyle(id, isBorder);
      line += `<span class="amap-cell${id === selectedId ? ' is-sel' : ''}" data-prov="${id}" style="color:${color}">${ch}</span>`;
    }
    rowsHtml.push(line);
  }

  // Ceuta y Melilla como botones ASCII
  const ceuta = unitMap.get('51');
  const melilla = unitMap.get('52');
  const enclaveBtn = (u, code) => {
    if (!u) return '';
    const col = code === selectedId ? '#ffffff' : partyColor(u.winner);
    return `<button type="button" class="amap-enclave" data-prov="${code}" style="color:${col}">[■ ${esc(u.name.toUpperCase())}]</button>`;
  };

  // Leyenda
  let legendHtml = '';
  if (mode === 'winner') {
    const counts = {};
    for (const u of units) counts[u.winner] = (counts[u.winner] || 0) + 1;
    legendHtml = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([p, n]) => `<span class="ascii-leg-item"><span style="color:${partyColor(p)}">█</span> ${esc(partyLabel(p))} <strong>${n}</strong></span>`)
      .join('  ') + '  <span class="c-dim">│ densidad = margen (█ &gt;14pp · ▓ &gt;6pp · ▒ &lt;6pp)</span>';
  } else if (mode === 'party') {
    const col = partyColor(focusParty);
    legendHtml = `<span style="color:${col}">· ░ ▒ ▓ █</span>  <span>Voto ${esc(partyLabel(focusParty))} (0% → ${formatDec(maxPartyShare, 0)}%)</span>`;
  } else if (mode === 'diff') {
    const flipped = units.filter(u => u.flipped);
    legendHtml = flipped.length
      ? `<span class="c-amber">${flipped.length} vuelco(s)</span>  ` + flipped.slice(0, 6).map(u => `<span style="color:${partyColor(u.winner)}">█</span> ${esc(u.name)}`).join('  ')
      : `<span class="c-muted">Sin vuelcos provinciales respecto al baseline 29-N (prueba swing PSOE +4 PP -3)</span>`;
  } else {
    legendHtml = `<span style="color:#3a465c">░</span> baja  <span style="color:#58a6ff">▒</span> media  <span style="color:#e5b567">▓</span> alta  <span style="color:#f85149">█</span> vuelco (&gt;30%)`;
  }

  const selUnit = selectedId ? unitMap.get(selectedId) : null;
  const initStatus = selUnit ? formatMapStatusLine(selUnit, mode, focusParty) : 'Pasa el cursor o haz clic en cualquier carácter del mapa para inspeccionar la provincia';

  container.innerHTML = `
    <pre class="ascii-canvas ascii-map" role="img" aria-label="Mapa ASCII interactivo de las 52 provincias de España">${rowsHtml.join('\n')}</pre>
    <div class="amap-enclaves-row">${enclaveBtn(ceuta, '51')} ${enclaveBtn(melilla, '52')}</div>
    <div class="amap-status" id="amap-status">${initStatus}</div>
    <div class="ascii-legend">${legendHtml}</div>
  `;

  // Interactividad hover + clic
  const pre = container.querySelector('.ascii-map');
  const statusEl = container.querySelector('#amap-status');
  let hoverId = null;

  const setHover = (nextId) => {
    if (hoverId === nextId) return;
    if (hoverId) {
      container.querySelectorAll(`.amap-cell[data-prov="${hoverId}"]`).forEach(el => el.classList.remove('is-hover'));
    }
    hoverId = nextId;
    if (hoverId) {
      container.querySelectorAll(`.amap-cell[data-prov="${hoverId}"]`).forEach(el => el.classList.add('is-hover'));
      const u = unitMap.get(hoverId);
      if (u && statusEl) statusEl.innerHTML = formatMapStatusLine(u, mode, focusParty);
    } else if (statusEl) {
      statusEl.innerHTML = selUnit ? formatMapStatusLine(selUnit, mode, focusParty) : 'Pasa el cursor o haz clic en cualquier carácter del mapa para inspeccionar la provincia';
    }
  };

  pre.addEventListener('pointermove', (e) => {
    const cell = e.target.closest('[data-prov]');
    setHover(cell ? cell.dataset.prov : null);
  });

  pre.addEventListener('pointerleave', () => setHover(null));

  container.addEventListener('click', (e) => {
    const hit = e.target.closest('[data-prov]');
    if (hit && hit.dataset.prov) onSelect(hit.dataset.prov);
  });
}

function formatMapStatusLine(u, mode, focusParty) {
  const top3 = Object.entries(u.shares || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([p, v]) => `<span style="color:${partyColor(p)}">${esc(p)}</span> ${formatDec(v, 1)}%`)
    .join(' · ');
  const extra = mode === 'uncertainty'
    ? ` · riesgo <span class="c-amber">${formatPct(u.targetScore, 1)}</span>`
    : (mode === 'party' ? ` · <span style="color:${partyColor(focusParty)}">${esc(focusParty)} ${formatDec(u.shares?.[focusParty] || 0, 1)}%</span>` : '');
  return `<span class="c-cyan">[${u.id}] ${esc(u.name)}</span> (${u.seatsTotal} esc.) · ${top3}${extra}`;
}

/* ============================================================================
 * 3. MAPA ASCII DE VALÈNCIA (584 SECCIONES CENSALES)
 * ========================================================================== */

export function renderAsciiValenciaMap(container, valData, units, opts = {}) {
  const { mode = 'winner', focusParty = 'PP', onSelect = () => {} } = opts;
  const unitMap = new Map(units.map(u => [u.id, u]));

  // Calcular bounding box del núcleo urbano (descartar pedanías remotas si deforman, usando cuantiles 2%-98%)
  const pts = [];
  for (const s of valData.sections) {
    const rings = s.g || [];
    if (!rings.length) continue;
    let sx = 0, sy = 0, n = 0;
    for (const ring of rings) {
      for (const [x, y] of ring) { sx += x; sy += y; n++; }
    }
    if (n > 0) pts.push({ id: s.t, x: sx / n, y: sy / n });
  }
  const xs = pts.map(p => p.x).sort((a, b) => a - b);
  const ys = pts.map(p => p.y).sort((a, b) => a - b);
  const xMin = xs[Math.floor(xs.length * 0.015)];
  const xMax = xs[Math.floor(xs.length * 0.985)];
  const yMin = ys[Math.floor(ys.length * 0.015)];
  const yMax = ys[Math.floor(ys.length * 0.985)];

  const COLS = 64;
  const ROWS = 24;
  const grid = Array.from({ length: ROWS }, () => Array(COLS).fill(null));

  for (const p of pts) {
    const c = Math.round(((p.x - xMin) / Math.max(1e-6, xMax - xMin)) * (COLS - 1));
    const r = Math.round(((yMax - p.y) / Math.max(1e-6, yMax - yMin)) * (ROWS - 1));
    if (r >= 0 && r < ROWS && c >= 0 && c < COLS) {
      grid[r][c] = p.id;
    }
  }

  const lines = grid.map(row => row.map(id => {
    if (!id) return ' ';
    const u = unitMap.get(id);
    if (!u) return '·';
    if (mode === 'party') {
      const sh = u.shares?.[focusParty] || 0;
      const ch = sh >= 42 ? '█' : sh >= 30 ? '▓' : sh >= 18 ? '▒' : '░';
      return `<span class="amap-cell" data-sec="${id}" style="color:${partyColor(focusParty)}">${ch}</span>`;
    }
    const ch = (u.margin || 0) >= 15 ? '█' : '▓';
    return `<span class="amap-cell" data-sec="${id}" style="color:${partyColor(u.winner)}">${ch}</span>`;
  }).join('')).join('\n');

  container.innerHTML = `
    <pre class="ascii-canvas ascii-map" role="img" aria-label="Mapa ASCII de 584 secciones censales de València">${lines}</pre>
    <div class="amap-status" id="aval-status">València · 584 secciones censales INE · clic en cualquier bloque para inspeccionar</div>
  `;

  const statusEl = container.querySelector('#aval-status');
  container.addEventListener('pointermove', (e) => {
    const hit = e.target.closest('[data-sec]');
    if (!hit) return;
    const u = unitMap.get(hit.dataset.sec);
    if (!u) return;
    const top2 = Object.entries(u.shares).sort((a, b) => b[1] - a[1]).slice(0, 2)
      .map(([p, v]) => `<span style="color:${partyColor(p)}">${esc(p)}</span> ${formatDec(v, 1)}%`).join(' · ');
    statusEl.innerHTML = `<span class="c-cyan">${esc(u.name)}</span> (${esc(u.sub.split('·')[0].trim())}) · ${top2}`;
  });

  container.addEventListener('click', (e) => {
    const hit = e.target.closest('[data-sec]');
    if (hit && hit.dataset.sec) onSelect(hit.dataset.sec);
  });
}

/* ============================================================================
 * 4. GRÁFICO DE SERIES TEMPORALES EN UNICODE BRAILLE (2x4 SUBPÍXELES)
 * ========================================================================== */

// Bits estándar del bloque Unicode Braille U+2800:
// col 0: filas 0..3 -> bits 0,1,2,6 (0x01,0x02,0x04,0x40)
// col 1: filas 0..3 -> bits 3,4,5,7 (0x08,0x10,0x20,0x80)
const BRAILLE_BIT = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80]
];

export function renderAsciiBrailleSeries(container, series, parties = ['PP', 'PSOE', 'VOX', 'FA', 'SUMAR', 'SALF']) {
  if (!series || series.length < 2) {
    container.innerHTML = `<pre class="ascii-canvas c-muted">Sin serie temporal disponible.</pre>`;
    return;
  }

  const COLS = 52;
  const ROWS = 13;
  const W = COLS * 2;
  const H = ROWS * 4;

  const times = series.map(s => Date.parse(s.date));
  const tMin = times[0], tMax = times[times.length - 1];
  const yMin = 0, yMax = 40;

  // Cada celda almacena un bitmask Braille + el partido de mayor prioridad que escribió en ella
  const masks = Array.from({ length: ROWS }, () => new Uint8Array(COLS));
  const owners = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
  const lastVals = [];

  const plotPx = (px, py, party) => {
    if (px < 0 || px >= W || py < 0 || py >= H) return;
    const c = px >> 1;
    const r = py >> 2;
    masks[r][c] |= BRAILLE_BIT[py & 3][px & 1];
    owners[r][c] = party;
  };

  const drawLine = (x0, y0, x1, y1, party) => {
    let dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
    let dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    while (true) {
      plotPx(x0, y0, party);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  };

  // Dibujar en orden inverso para que los partidos principales queden encima si se cruzan
  for (const p of [...parties].reverse()) {
    let prev = null;
    let lastV = null;
    for (let i = 0; i < series.length; i++) {
      const v = series[i].shares?.[p];
      if (v == null || v <= 0) continue;
      const px = Math.round(((times[i] - tMin) / Math.max(1, tMax - tMin)) * (W - 1));
      const py = Math.round((1 - (Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * (H - 1));
      if (prev) drawLine(prev[0], prev[1], px, py, p);
      else plotPx(px, py, p);
      prev = [px, py];
      lastV = v;
    }
    if (lastV != null) lastVals.push({ party: p, val: lastV });
  }

  lastVals.sort((a, b) => b.val - a.val);

  const lines = [];
  for (let r = 0; r < ROWS; r++) {
    const pct = Math.round(yMax - (r / (ROWS - 1)) * (yMax - yMin));
    const showTick = r === 0 || r === 3 || r === 6 || r === 9 || r === ROWS - 1;
    const axis = showTick
      ? `<span class="c-muted">${padL(`${pct}%`, 3)} ┤</span>`
      : `<span class="c-dim">    │</span>`;
    let rowStr = '';
    for (let c = 0; c < COLS; c++) {
      const m = masks[r][c];
      if (!m) {
        rowStr += (showTick && r < ROWS - 1) ? '<span class="c-dim">·</span>' : ' ';
      } else {
        const ch = String.fromCharCode(0x2800 + m);
        const col = partyColor(owners[r][c]);
        rowStr += `<span style="color:${col}">${ch}</span>`;
      }
    }
    lines.push(axis + rowStr);
  }

  // Eje X con fechas
  lines.push(`<span class="c-dim">    └${'─'.repeat(COLS)}</span>`);
  const d0 = new Date(tMin).toLocaleDateString('es-ES', { month: 'short', year: '2-digit' });
  const dMid = new Date((tMin + tMax) / 2).toLocaleDateString('es-ES', { month: 'short', year: '2-digit' });
  const d1 = new Date(tMax).toLocaleDateString('es-ES', { month: 'short', year: '2-digit' });
  const leftPad = Math.floor(COLS / 2 - dMid.length / 2) - d0.length;
  const rightPad = COLS - d0.length - Math.max(1, leftPad) - dMid.length - d1.length;
  lines.push(`<span class="c-muted">     ${d0}${' '.repeat(Math.max(1, leftPad))}${dMid}${' '.repeat(Math.max(1, rightPad))}${d1}</span>`);

  const legend = lastVals.map(x =>
    `<span class="ascii-leg-item"><span style="color:${partyColor(x.party)}">⣿</span> ${esc(partyLabel(x.party))} <strong>${formatDec(x.val, 1)}%</strong></span>`
  ).join('  ');

  container.innerHTML = `
    <pre class="ascii-canvas" role="img" aria-label="Curvas de tendencia electoral en Unicode Braille">${lines.join('\n')}</pre>
    <div class="ascii-legend">${legend}</div>
  `;
}

/* ============================================================================
 * 5. HISTOGRAMA MONTE CARLO EN OCTAVOS DE BLOQUE UNICODE (▁▂▃▄▅▆▇█)
 * ========================================================================== */

export function renderAsciiHistogram(container, blockHist, opts = {}) {
  const { title = 'Bloque PP + VOX', color = '#58a6ff', majorityLine = 176 } = opts;
  const entries = Object.entries(blockHist?.bins || {})
    .map(([k, c]) => [Number(k), c])
    .sort((a, b) => a[0] - b[0]);

  if (!entries.length) {
    container.innerHTML = `<pre class="ascii-canvas c-muted">Sin distribución Monte Carlo disponible.</pre>`;
    return;
  }

  const COLS = 52;
  const ROWS = 7;
  const blocks = [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

  const pad = majorityLine < 100 ? 12 : 28;
  const xMin = Math.min(entries[0][0], majorityLine - pad);
  const xMax = Math.max(entries[entries.length - 1][0] + 1, majorityLine + pad);
  const binMap = new Map(entries);
  const colVals = new Float64Array(COLS);
  const colSeats = new Float64Array(COLS);

  for (let c = 0; c < COLS; c++) {
    const s0 = xMin + (c / COLS) * (xMax - xMin);
    const s1 = xMin + ((c + 1) / COLS) * (xMax - xMin);
    colSeats[c] = (s0 + s1) / 2;
    let sum = 0;
    for (const [b, cnt] of binMap) {
      if (b + 1 >= s0 && b <= s1) sum += cnt;
    }
    colVals[c] = sum;
  }

  const maxV = Math.max(1, ...colVals);
  const majCol = Math.max(0, Math.min(COLS - 1, Math.round(((majorityLine - xMin) / Math.max(1, xMax - xMin)) * (COLS - 1))));

  const lines = [];
  for (let r = ROWS - 1; r >= 0; r--) {
    let rowStr = '';
    for (let c = 0; c < COLS; c++) {
      const hTotal = (colVals[c] / maxV) * ROWS;
      const cellFrac = Math.max(0, Math.min(1, hTotal - r));
      const bIdx = Math.round(cellFrac * 8);
      if (bIdx === 0) {
        rowStr += c === majCol ? '<span class="c-amber">┆</span>' : ' ';
      } else {
        const above = colSeats[c] >= majorityLine;
        const col = above ? color : '#465268';
        rowStr += `<span style="color:${col}">${blocks[bIdx]}</span>`;
      }
    }
    lines.push(`<span class="c-dim">│</span>${rowStr}`);
  }

  // Base + marcador 176
  let axis = '';
  for (let c = 0; c < COLS; c++) axis += (c === majCol ? '┴' : '─');
  lines.push(`<span class="c-dim">└${axis}</span>`);

  // Etiquetas X
  const lblLeft = String(Math.round(xMin));
  const lblMaj = `▲${majorityLine}`;
  const lblRight = String(Math.round(xMax));
  const labelRow = Array(COLS + 1).fill(' ');
  const putLbl = (pos, txt) => {
    const p = Math.max(0, Math.min(COLS - txt.length + 1, pos));
    for (let i = 0; i < txt.length; i++) labelRow[p + i] = txt[i];
  };
  putLbl(0, lblLeft);
  putLbl(COLS - lblRight.length + 1, lblRight);
  putLbl(majCol - 1, lblMaj);
  lines.push(`<span class="c-muted"> ${labelRow.join('').replace(lblMaj, `<span class="c-amber">${lblMaj}</span>`)}</span>`);

  container.innerHTML = `
    <div class="mc-hist-head">
      <span class="c-bold">${esc(title)}</span>
      <span class="mono-muted">p50 ${blockHist.p50} · IC90 [${blockHist.p5}–${blockHist.p95}]</span>
    </div>
    <pre class="ascii-canvas" role="img" aria-label="Histograma ASCII Monte Carlo ${esc(title)}">${lines.join('\n')}</pre>
  `;
}

/* ============================================================================
 * 6. EXPLICABILIDAD SHAP + PERFIL MRP EN BARRAS UNICODE
 * ========================================================================== */

export function renderAsciiShap(container, items, partyCode) {
  if (!items || !items.length) {
    container.innerHTML = `<pre class="ascii-canvas c-muted">Sin atribuciones SHAP para ${esc(partyLabel(partyCode))}.</pre>`;
    return;
  }

  const maxAbs = Math.max(1.0, ...items.map(x => Math.abs(x.directional_pp)));
  const HALF = 13;

  const lines = items.slice(0, 9).map(it => {
    const dir = it.directional_pp;
    const mag = Math.round((Math.abs(dir) / maxAbs) * HALF);
    const leftBar = dir < 0 ? ' '.repeat(HALF - mag) + `<span class="c-red">${'█'.repeat(mag)}</span>` : ' '.repeat(HALF);
    const rightBar = dir >= 0 ? `<span class="c-green">${'█'.repeat(mag)}</span>` + ' '.repeat(HALF - mag) : ' '.repeat(HALF);
    const lbl = padR(it.label, 27);
    const valStr = padL(formatSigned(dir, 2, ''), 6);
    const valCls = dir >= 0 ? 'c-green' : 'c-red';
    return `<span class="c-soft">${esc(lbl)}</span> ${leftBar}<span class="c-dim">│</span>${rightBar} <span class="${valCls}">${valStr}</span>`;
  });

  lines.unshift(`<span class="c-dim">${padR('VARIABLE INE', 27)} ${padL('− voto', HALF)}┼${padR('+ voto', HALF)}  Δ pp</span>`);

  container.innerHTML = `<pre class="ascii-canvas" role="img" aria-label="Explicabilidad SHAP ASCII de ${esc(partyLabel(partyCode))}">${lines.join('\n')}</pre>`;
}

export function renderAsciiBarMeter(rows) {
  // rows: [{ label, val, max, text, color, majorityVal? }]
  const BAR_W = 28;
  const lines = rows.map(r => {
    const frac = Math.max(0, Math.min(1, r.val / (r.max || 1)));
    const filled = Math.round(frac * BAR_W);
    const majPos = r.majorityVal ? Math.round((r.majorityVal / (r.max || 1)) * BAR_W) : -1;
    let bar = '';
    for (let i = 0; i < BAR_W; i++) {
      if (i === majPos) {
        bar += '<span class="c-amber">│</span>';
      } else if (i < filled) {
        bar += `<span style="color:${r.color}">█</span>`;
      } else {
        bar += '<span class="c-dim">░</span>';
      }
    }
    return `<span class="${r.bold ? 'c-bold' : 'c-soft'}">${esc(padR(r.label, 16))}</span> ${bar} ${r.text}`;
  });
  return `<pre class="ascii-canvas">${lines.join('\n')}</pre>`;
}

/* ============================================================================
 * 7. CURVA DE SENSIBILIDAD UMBRAL 5 % AUTONÓMICO (LES CORTS VALENCIANES)
 * ========================================================================== */

export function renderAsciiThresholdCurve(container, points, partyCode) {
  // points: [{ pct, seats, ppVox, leftBlock }]
  if (!points || !points.length) return;
  const col = partyColor(partyCode);
  const maxSeats = Math.max(8, ...points.map(p => p.seats));
  const BAR_W = 24;

  const lines = points.map(pt => {
    const isCliff = Math.abs(pt.pct - 5.0) < 0.01;
    const filled = Math.round((pt.seats / maxSeats) * BAR_W);
    const bar = pt.seats > 0
      ? `<span style="color:${col}">${'█'.repeat(filled)}</span><span class="c-dim">${'░'.repeat(BAR_W - filled)}</span>`
      : `<span class="c-dim">${'·'.repeat(BAR_W)}</span>`;
    const pctStr = padL(`${formatDec(pt.pct, 1)}%`, 5);
    const seatStr = padL(String(pt.seats), 2);
    const maj = pt.ppVox >= 50
      ? `<span class="c-blue">PP+VOX ${pt.ppVox}</span>`
      : `<span class="c-red">IZQ ${pt.leftBlock}</span>`;
    const mark = isCliff ? '<span class="c-amber">◄ 5%</span>' : '';
    return `<span class="${isCliff ? 'c-amber c-bold' : 'c-muted'}">${pctStr}</span> ${bar} <span class="${pt.seats > 0 ? 'c-bold' : 'c-dim'}">${seatStr} esc</span> · ${maj} ${mark}`;
  });

  lines.unshift(`<span class="c-dim"> VOTO ${padR(`ESCAÑOS ${partyCode} (LES CORTS 99)`, BAR_W + 7)} BLOQUE MAYORÍA</span>`);
  container.innerHTML = `<pre class="ascii-canvas" role="img" aria-label="Curva de sensibilidad umbral 5% para ${esc(partyCode)}">${lines.join('\n')}</pre>`;
}
