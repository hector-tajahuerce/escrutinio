/**
 * ESCRUTINIO // TTY v4.0 · Motor gráfico 100 % ASCII / Half-Block / Braille interactivo
 * - Hemiciclos simétricos exactos: 350 (Congreso), 99 (Les Corts CV), 61 (Parlamento Europeo) con hover/clic
 * - Mapas de alta resolución medio-píxel (▀ ▄ █): España 52 prov. (66x54), Comunitat Valenciana (38x46), València 584 secc.
 * - Series temporales Braille 2x4 con crosshair interactivo en vivo
 * - Histogramas Monte Carlo (▁..█) con reparto de probabilidad ◄ X% │ Y% ►
 * - Curva de acantilado 5 % (Les Corts) y SHAP divergente
 */

import { partyColor, partyLabel, partyMeta, formatDec, formatPct, formatSigned } from './constants.js';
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
 * 1. HEMICICLOS SIMÉTRICOS EXACTOS (350 / 99 / 61) CON HOVER Y CLIC
 * ========================================================================== */

const hemiCache = {};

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
        slots.push({ r, c, angle: Math.atan2(dy, dx), dist });
      }
    }
  }
  slots.sort((a, b) => b.angle - a.angle || b.dist - a.dist);
  return { ...cfg, slots };
}

function getHemicycleSlots(totalSeats = 350) {
  if (totalSeats <= 65) {
    if (!hemiCache[61]) {
      hemiCache[61] = buildHemicycleSlots({
        COLS: 21, ROWS: 10, cx: 10, cy: 9.2, aspect: 1.15, rIn: 4.15, rOut: 7.1, firstRow: 3, spineCol: -1
      });
    }
    return hemiCache[61];
  }
  if (totalSeats <= 110) {
    if (!hemiCache[99]) {
      hemiCache[99] = buildHemicycleSlots({
        COLS: 25, ROWS: 12, cx: 12, cy: 11.2, aspect: 1.12, rIn: 5.25, rOut: 9.0, firstRow: 3, spineCol: -1
      });
    }
    return hemiCache[99];
  }
  if (!hemiCache[350]) {
    hemiCache[350] = buildHemicycleSlots({
      COLS: 38, ROWS: 16, cx: 18.5, cy: 15.2, aspect: 1.18, rIn: 6.0, rOut: 14.9, firstRow: 1, spineCol: 18
    });
  }
  return hemiCache[350];
}

export function renderAsciiHemicycle(container, seatsMap, opts = {}) {
  const { totalSeats = 350, highlightSet = null, partyInfo = null, onPartyClick = null } = opts;
  const entries = Object.entries(seatsMap)
    .filter(([, s]) => s > 0)
    .sort((a, b) => partyMeta(a[0]).lr - partyMeta(b[0]).lr);

  const actualTotal = entries.reduce((acc, [, s]) => acc + s, 0) || totalSeats;
  const majority = Math.floor(actualTotal / 2) + 1;
  const { COLS, ROWS, slots, firstRow, spineCol } = getHemicycleSlots(actualTotal);

  const grid = Array.from({ length: ROWS }, () =>
    Array.from({ length: COLS }, () => ({ ch: ' ', color: null, party: null, title: null }))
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
        party,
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
        line += `<span class="hemi-dot" data-hp="${esc(cell.party)}" style="color:${cell.color}" title="${esc(cell.title)}">${cell.ch}</span>`;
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
        out += `<span class="hemi-dot" data-hp="${esc(cell.party)}" style="color:${cell.color}" title="${esc(cell.title)}">${cell.ch}</span>`;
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
  overlayCenter(charLines.length - 1, actualTotal <= 65 ? 'SIN UMBRAL' : `MAY. ${majority}`, 'c-muted');

  const legend = entries.map(([p, s]) => {
    const inCoal = !highlightSet || highlightSet.has(p);
    const op = inCoal ? '' : ' style="opacity:0.35"';
    return `<button type="button" class="ascii-leg-btn" data-hp="${esc(p)}"${op}><span style="color:${partyColor(p)}">●</span>${esc(p)} <strong>${s}</strong></button>`;
  }).join(' ');

  container.innerHTML = `
    <pre class="ascii-canvas ascii-hemi" role="img" aria-label="Hemiciclo ASCII de ${actualTotal} escaños">${charLines.join('\n')}</pre>
    <div class="hemi-readout c-muted" id="hemi-readout">pasa el ratón por un partido para aislarlo · clic para inspeccionar</div>
    <div class="ascii-legend">${legend}</div>
  `;

  // Interactividad hover + clic sobre cualquier escaño o partido de la leyenda
  const readout = container.querySelector('#hemi-readout');
  const pre = container.querySelector('.ascii-hemi');
  let activeHover = null;

  const setFocus = (party) => {
    if (activeHover === party) return;
    activeHover = party;
    pre.classList.toggle('is-filtering', Boolean(party));
    container.querySelectorAll('.hemi-dot').forEach(el => {
      el.classList.toggle('is-focus', Boolean(party) && el.dataset.hp === party);
    });
    if (party && readout) {
      const cnt = seatsMap[party] || 0;
      const meta = partyInfo?.[party];
      const extra = meta
        ? ` · ${formatDec(meta.vote, 1)}%${meta.ci ? ` · IC90 [${meta.ci[0]}–${meta.ci[1]}]` : ''}`
        : ` · ${formatDec((cnt / actualTotal) * 100, 1)}% de la cámara`;
      readout.innerHTML = `<span style="color:${partyColor(party)}">●</span> <strong>${esc(partyLabel(party))}</strong> · <strong>${cnt}</strong> escaños${extra}`;
    } else if (readout) {
      readout.textContent = 'pasa el ratón por un partido para aislarlo · clic para inspeccionar';
    }
  };

  container.addEventListener('pointermove', (e) => {
    const hit = e.target.closest('[data-hp]');
    setFocus(hit ? hit.dataset.hp : null);
  });
  container.addEventListener('pointerleave', () => setFocus(null));
  container.addEventListener('click', (e) => {
    const hit = e.target.closest('[data-hp]');
    if (hit && onPartyClick) onPartyClick(hit.dataset.hp);
  });
}

/* ============================================================================
 * 2. MAPA DE ESPAÑA HALF-BLOCK ALTA RESOLUCIÓN (▀ · 66x54 SUBPÍXELES)
 * ========================================================================== */

let cachedHalfBlockSpain = null;
let cachedHalfBlockCv = null;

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

function precomputeBboxes(feats) {
  return feats.map(f => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const poly of f.polygons) {
      for (const ring of poly) {
        for (const [x, y] of ring) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
    }
    return { id: f.id, polygons: f.polygons, minX, maxX, minY, maxY };
  });
}

function buildSpainHalfBlockRaster(topology) {
  if (cachedHalfBlockSpain) return cachedHalfBlockSpain;

  const feats = decodeTopoJSON(topology, 'provinces')
    .filter(f => f.id && f.id !== '54' && f.id !== '51' && f.id !== '52');
  const all = precomputeBboxes(feats);
  const penFeats = all.filter(f => f.id !== '35' && f.id !== '38');
  const canFeats = all.filter(f => f.id === '35' || f.id === '38');

  const COLS = 66;
  const ROWS = 27;
  const SUB_H = ROWS * 2; // 54 filas de subpíxeles verticales

  const penLonMin = -9.55, penLonMax = 4.55;
  const penLatMin = 35.45, penLatMax = 43.95;

  const canBox = { c0: 1, c1: 20, r0: 21, r1: 25 };
  const canLonMin = -18.35, canLonMax = -13.20;
  const canLatMin = 27.55, canLatMax = 29.50;

  const pxGrid = Array.from({ length: SUB_H }, () => Array(COLS).fill(null));

  for (let py = 0; py < SUB_H; py++) {
    const r = py >> 1;
    const lat = penLatMax - ((py + 0.5) / SUB_H) * (penLatMax - penLatMin);
    for (let c = 0; c < COLS; c++) {
      if (r >= canBox.r0 - 1 && r <= canBox.r1 + 1 && c >= canBox.c0 - 1 && c <= canBox.c1 + 1) continue;
      const lon = penLonMin + ((c + 0.5) / COLS) * (penLonMax - penLonMin);
      for (const f of penFeats) {
        if (lon < f.minX || lon > f.maxX || lat < f.minY || lat > f.maxY) continue;
        if (pointInPolygons(lon, lat, f.polygons)) { pxGrid[py][c] = f.id; break; }
      }
    }
  }

  // Canarias en alta resolución dentro de su recuadro
  const canSubY0 = canBox.r0 * 2, canSubY1 = (canBox.r1 + 1) * 2 - 1;
  const canSubH = canSubY1 - canSubY0 + 1;
  const canW = canBox.c1 - canBox.c0 + 1;
  for (let py = canSubY0; py <= canSubY1; py++) {
    const lat = canLatMax - (((py - canSubY0) + 0.5) / canSubH) * (canLatMax - canLatMin);
    for (let c = canBox.c0; c <= canBox.c1; c++) {
      const lon = canLonMin + (((c - canBox.c0) + 0.5) / canW) * (canLonMax - canLonMin);
      for (const f of canFeats) {
        if (lon < f.minX || lon > f.maxX || lat < f.minY || lat > f.maxY) continue;
        if (pointInPolygons(lon, lat, f.polygons)) { pxGrid[py][c] = f.id; break; }
      }
    }
  }

  cachedHalfBlockSpain = { pxGrid, COLS, ROWS, canBox };
  return cachedHalfBlockSpain;
}

function hexMixDark(hex, factor = 0.55) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return hex || '#3b8eea';
  const r = Math.round(parseInt(m[1], 16) * factor + 11 * (1 - factor));
  const g = Math.round(parseInt(m[2], 16) * factor + 14 * (1 - factor));
  const b = Math.round(parseInt(m[3], 16) * factor + 20 * (1 - factor));
  return `rgb(${r},${g},${b})`;
}

export function renderAsciiSpainMap(container, topology, units, opts = {}) {
  const { mode = 'winner', focusParty = 'PP', selectedId = null, onSelect = () => {} } = opts;
  const { pxGrid, COLS, ROWS, canBox } = buildSpainHalfBlockRaster(topology);
  const unitMap = new Map(units.map(u => [u.id, u]));
  const maxPartyShare = mode === 'party' ? Math.max(15, ...units.map(u => u.shares?.[focusParty] || 0)) : 40;

  const colorForProv = (id) => {
    if (!id) return null;
    if (id === selectedId) return '#ffffff';
    const u = unitMap.get(id);
    if (!u) return '#2b3446';
    if (mode === 'diff') return u.flipped ? partyColor(u.winner) : '#252e3d';
    if (mode === 'uncertainty') {
      const unc = u.targetScore || 0;
      return unc >= 30 ? '#f85149' : unc >= 18 ? '#e5b567' : unc >= 8 ? '#58a6ff' : '#303b4e';
    }
    if (mode === 'party') {
      const ratio = Math.min(1, (u.shares?.[focusParty] || 0) / maxPartyShare);
      return hexMixDark(partyColor(focusParty), 0.25 + ratio * 0.75);
    }
    const margin = u.margin || 0;
    const tone = margin >= 14 ? 1.0 : margin >= 6 ? 0.74 : 0.50;
    return hexMixDark(partyColor(u.winner), tone);
  };

  const rowsHtml = [];
  for (let r = 0; r < ROWS; r++) {
    let line = '';
    const pyTop = r * 2;
    const pyBot = pyTop + 1;
    for (let c = 0; c < COLS; c++) {
      const bx0 = canBox.c0 - 1, bx1 = canBox.c1 + 1, by0 = canBox.r0 - 1, by1 = canBox.r1 + 1;
      if (r === by0 && c === bx0) { line += '<span class="c-dim">┌</span>'; continue; }
      if (r === by0 && c === bx1) { line += '<span class="c-dim">┐</span>'; continue; }
      if (r === by1 && c === bx0) { line += '<span class="c-dim">└</span>'; continue; }
      if (r === by1 && c === bx1) { line += '<span class="c-dim">┘</span>'; continue; }
      if (r === by0 && c > bx0 && c < bx1) { line += `<span class="c-dim">${'─Canarias───────────'[c - bx0 - 1] || '─'}</span>`; continue; }
      if (r === by1 && c > bx0 && c < bx1) { line += '<span class="c-dim">─</span>'; continue; }
      if ((c === bx0 || c === bx1) && r > by0 && r < by1) { line += '<span class="c-dim">│</span>'; continue; }

      const idT = pxGrid[pyTop][c];
      const idB = pxGrid[pyBot][c];
      if (!idT && !idB) { line += ' '; continue; }

      const cT = colorForProv(idT) || 'transparent';
      const cB = colorForProv(idB) || 'transparent';
      const mainId = idT || idB;
      const selCls = (idT === selectedId || idB === selectedId) ? ' is-sel' : '';

      if (cT === cB) {
        line += `<span class="amap-cell${selCls}" data-prov="${mainId}" style="background:${cT}"> </span>`;
      } else {
        line += `<span class="amap-cell${selCls}" data-prov="${mainId}" style="background:linear-gradient(to bottom,${cT} 50%,${cB} 50%)"> </span>`;
      }
    }
    rowsHtml.push(line);
  }

  const ceuta = unitMap.get('51');
  const melilla = unitMap.get('52');
  const enclaveBtn = (u, code) => u ? `<button type="button" class="amap-enclave" data-prov="${code}" style="color:${code === selectedId ? '#ffffff' : partyColor(u.winner)}">[■ ${esc(u.name.toUpperCase())}]</button>` : '';

  let legendHtml = '';
  if (mode === 'winner') {
    const counts = {};
    for (const u of units) counts[u.winner] = (counts[u.winner] || 0) + 1;
    legendHtml = Object.entries(counts).sort((a, b) => b[1] - a[1])
      .map(([p, n]) => `<span class="ascii-leg-item"><span style="color:${partyColor(p)}">█</span>${esc(p)} <strong>${n}</strong></span>`).join('  ')
      + '  <span class="c-dim">│ brillo = margen</span>';
  } else if (mode === 'diff') {
    const fl = units.filter(u => u.flipped);
    legendHtml = fl.length
      ? `<span class="c-amber">${fl.length} vuelco(s)</span>  ` + fl.slice(0, 6).map(u => `<span style="color:${partyColor(u.winner)}">█</span> ${esc(u.name.split('/')[0])}`).join('  ')
      : '<span class="c-muted">Sin vuelcos vs 29-N</span>';
  } else if (mode === 'party') {
    legendHtml = `<span style="color:${partyColor(focusParty)}">░ ▒ ▓ █</span> ${esc(partyLabel(focusParty))} (0–${formatDec(maxPartyShare, 0)}%)`;
  } else {
    legendHtml = `<span style="color:#303b4e">█</span> baja  <span style="color:#58a6ff">█</span> media  <span style="color:#e5b567">█</span> alta  <span style="color:#f85149">█</span> vuelco`;
  }

  const selUnit = selectedId ? unitMap.get(selectedId) : null;
  const initStatus = selUnit ? formatMapStatusLine(selUnit, mode, focusParty) : 'pasa el cursor o haz clic en cualquier provincia (66×54)';

  container.innerHTML = `
    <pre class="ascii-canvas ascii-map ascii-hb" role="img" aria-label="Mapa ASCII half-block de las 52 provincias de España">${rowsHtml.join('\n')}</pre>
    <div class="amap-enclaves-row">${enclaveBtn(ceuta, '51')} ${enclaveBtn(melilla, '52')}</div>
    <div class="amap-status" id="amap-status">${initStatus}</div>
    <div class="ascii-legend">${legendHtml}</div>
  `;

  wireAsciiMapEvents(container, '.ascii-map', unitMap, statusEl => statusEl, (u) => formatMapStatusLine(u, mode, focusParty), initStatus, onSelect);
}

function wireAsciiMapEvents(container, preSel, unitMap, _unused, fmtFn, initStatus, onSelect) {
  const pre = container.querySelector(preSel);
  const statusEl = container.querySelector('#amap-status');
  let hoverId = null;

  const setHover = (nextId) => {
    if (hoverId === nextId) return;
    if (hoverId) container.querySelectorAll(`.amap-cell[data-prov="${hoverId}"]`).forEach(el => el.classList.remove('is-hover'));
    hoverId = nextId;
    if (hoverId) {
      container.querySelectorAll(`.amap-cell[data-prov="${hoverId}"]`).forEach(el => el.classList.add('is-hover'));
      const u = unitMap.get(hoverId);
      if (u && statusEl) statusEl.innerHTML = fmtFn(u);
    } else if (statusEl) {
      statusEl.innerHTML = initStatus;
    }
  };

  pre.addEventListener('pointermove', (e) => {
    const cell = e.target.closest('[data-prov]');
    setHover(cell ? cell.dataset.prov : null);
  });
  pre.addEventListener('pointerleave', () => setHover(null));
  container.addEventListener('click', (e) => {
    const hit = e.target.closest('[data-prov]');
    if (hit?.dataset.prov) onSelect(hit.dataset.prov);
  });
}

function formatMapStatusLine(u, mode, focusParty) {
  const top3 = Object.entries(u.shares || {})
    .sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([p, v]) => `<span style="color:${partyColor(p)}">${esc(p)}</span> ${formatDec(v, 1)}%`).join(' · ');
  const extra = mode === 'party' ? ` · <span style="color:${partyColor(focusParty)}">${esc(focusParty)} ${formatDec(u.shares?.[focusParty] || 0, 1)}%</span>` : '';
  return `<span class="c-cyan">[${u.id}] ${esc(u.name)}</span> (${u.seatsTotal} esc.) · ${top3}${extra}`;
}

/* ============================================================================
 * 2B. MAPA ASCII HALF-BLOCK DE LA COMUNITAT VALENCIANA (ALACANT · CASTELLÓ · VALÈNCIA)
 * ========================================================================== */

function buildCvHalfBlockRaster(topology) {
  if (cachedHalfBlockCv) return cachedHalfBlockCv;
  const feats = precomputeBboxes(
    decodeTopoJSON(topology, 'provinces').filter(f => f.id === '03' || f.id === '12' || f.id === '46')
  );
  const COLS = 36;
  const ROWS = 23;
  const SUB_H = ROWS * 2;
  const lonMin = -1.60, lonMax = 0.65;
  const latMin = 37.80, latMax = 40.82;

  const pxGrid = Array.from({ length: SUB_H }, () => Array(COLS).fill(null));
  for (let py = 0; py < SUB_H; py++) {
    const lat = latMax - ((py + 0.5) / SUB_H) * (latMax - latMin);
    for (let c = 0; c < COLS; c++) {
      const lon = lonMin + ((c + 0.5) / COLS) * (lonMax - lonMin);
      for (const f of feats) {
        if (lon < f.minX || lon > f.maxX || lat < f.minY || lat > f.maxY) continue;
        if (pointInPolygons(lon, lat, f.polygons)) { pxGrid[py][c] = f.id; break; }
      }
    }
  }
  cachedHalfBlockCv = { pxGrid, COLS, ROWS };
  return cachedHalfBlockCv;
}

export function renderAsciiCvMap(container, topology, cvUnits, opts = {}) {
  const { selectedId = null, onSelect = () => {} } = opts;
  const { pxGrid, COLS, ROWS } = buildCvHalfBlockRaster(topology);
  const unitMap = new Map(cvUnits.map(u => [u.id, u]));

  const colOf = (id) => {
    if (!id) return null;
    if (id === selectedId) return '#ffffff';
    const u = unitMap.get(id);
    if (!u) return '#2b3446';
    const tone = id === '46' ? 0.96 : id === '03' ? 0.78 : 0.62;
    return hexMixDark(partyColor(u.winner), tone);
  };

  const rowsHtml = [];
  for (let r = 0; r < ROWS; r++) {
    let line = '';
    for (let c = 0; c < COLS; c++) {
      const idT = pxGrid[r * 2][c];
      const idB = pxGrid[r * 2 + 1][c];
      if (!idT && !idB) { line += ' '; continue; }
      const cT = colOf(idT) || 'transparent', cB = colOf(idB) || 'transparent';
      const mid = idT || idB;
      line += cT === cB
        ? `<span class="amap-cell" data-prov="${mid}" style="background:${cT}"> </span>`
        : `<span class="amap-cell" data-prov="${mid}" style="background:linear-gradient(to bottom,${cT} 50%,${cB} 50%)"> </span>`;
    }
    rowsHtml.push(line);
  }

  const fmt = (u) => {
    const seatsStr = Object.entries(u.seatsMap || {}).sort((a, b) => b[1] - a[1]).map(([p, s]) => `<span style="color:${partyColor(p)}">${p}</span> ${s}`).join(' · ');
    return `<span class="c-cyan">${esc(u.name)} (${u.seatsTotal} esc.)</span> · ${seatsStr}`;
  };
  const initStatus = 'clic en Castelló (24), València (40) o Alacant (35) para ver sus comarcas';

  container.innerHTML = `
    <pre class="ascii-canvas ascii-map ascii-hb" role="img" aria-label="Mapa ASCII de la Comunitat Valenciana">${rowsHtml.join('\n')}</pre>
    <div class="amap-status" id="amap-status">${initStatus}</div>
  `;
  wireAsciiMapEvents(container, '.ascii-map', unitMap, null, fmt, initStatus, onSelect);
}

/* ============================================================================
 * 3. MAPA ASCII DE VALÈNCIA (584 SECCIONES CENSALES)
 * ========================================================================== */

export function renderAsciiValenciaMap(container, valData, units, opts = {}) {
  const { mode = 'winner', focusParty = 'PP', onSelect = () => {} } = opts;
  const unitMap = new Map(units.map(u => [u.id, u]));

  const pts = [];
  for (const s of valData.sections) {
    const rings = s.g || [];
    let sx = 0, sy = 0, n = 0;
    for (const ring of rings) for (const [x, y] of ring) { sx += x; sy += y; n++; }
    if (n > 0) pts.push({ id: s.t, x: sx / n, y: sy / n });
  }
  const xs = pts.map(p => p.x).sort((a, b) => a - b);
  const ys = pts.map(p => p.y).sort((a, b) => a - b);
  const xMin = xs[Math.floor(xs.length * 0.015)], xMax = xs[Math.floor(xs.length * 0.985)];
  const yMin = ys[Math.floor(ys.length * 0.015)], yMax = ys[Math.floor(ys.length * 0.985)];

  const COLS = 64, ROWS = 24;
  const grid = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
  for (const p of pts) {
    const c = Math.round(((p.x - xMin) / Math.max(1e-6, xMax - xMin)) * (COLS - 1));
    const r = Math.round(((yMax - p.y) / Math.max(1e-6, yMax - yMin)) * (ROWS - 1));
    if (r >= 0 && r < ROWS && c >= 0 && c < COLS) grid[r][c] = p.id;
  }

  const lines = grid.map(row => row.map(id => {
    if (!id) return ' ';
    const u = unitMap.get(id);
    if (!u) return '·';
    const col = mode === 'party' ? partyColor(focusParty) : partyColor(u.winner);
    const ch = mode === 'party'
      ? ((u.shares?.[focusParty] || 0) >= 38 ? '█' : (u.shares?.[focusParty] || 0) >= 24 ? '▓' : '▒')
      : ((u.margin || 0) >= 15 ? '█' : '▓');
    return `<span class="amap-cell" data-sec="${id}" style="color:${col}">${ch}</span>`;
  }).join('')).join('\n');

  container.innerHTML = `
    <pre class="ascii-canvas ascii-map" role="img" aria-label="Mapa ASCII de 584 secciones censales de València">${lines}</pre>
    <div class="amap-status" id="aval-status">València · 584 secciones censales INE · clic para inspeccionar</div>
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
    if (hit?.dataset.sec) onSelect(hit.dataset.sec);
  });
}

/* ============================================================================
 * 4. SERIES TEMPORALES BRAILLE (2x4 SUBPÍXELES) CON CROSSHAIR INTERACTIVO
 * ========================================================================== */

const BRAILLE_BIT = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]];

export function renderAsciiBrailleSeries(container, series, parties = ['PP', 'PSOE', 'VOX', 'FA', 'SUMAR', 'SALF']) {
  if (!series || series.length < 2) {
    container.innerHTML = `<pre class="ascii-canvas c-muted">Sin serie temporal disponible.</pre>`;
    return;
  }

  const COLS = 52, ROWS = 13, W = COLS * 2, H = ROWS * 4;
  const times = series.map(s => Date.parse(s.date));
  const tMin = times[0], tMax = times[times.length - 1];
  const yMin = 0, yMax = 40;

  const masks = Array.from({ length: ROWS }, () => new Uint8Array(COLS));
  const owners = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
  const lastVals = [];

  const plotPx = (px, py, party) => {
    if (px < 0 || px >= W || py < 0 || py >= H) return;
    const c = px >> 1, r = py >> 2;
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

  for (const p of [...parties].reverse()) {
    let prev = null, lastV = null;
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
    const axis = showTick ? `<span class="c-muted">${padL(`${pct}%`, 3)} ┤</span>` : `<span class="c-dim">    │</span>`;
    let rowStr = '';
    for (let c = 0; c < COLS; c++) {
      const m = masks[r][c];
      const ch = m ? String.fromCharCode(0x2800 + m) : (showTick && r < ROWS - 1 ? '·' : ' ');
      const col = m ? partyColor(owners[r][c]) : '';
      const cls = m ? 'br-cell' : 'br-cell c-dim';
      rowStr += `<span class="${cls}" data-col="${c}"${col ? ` style="color:${col}"` : ''}>${ch}</span>`;
    }
    lines.push(axis + rowStr);
  }

  lines.push(`<span class="c-dim">    └${'─'.repeat(COLS)}</span>`);
  const d0 = new Date(tMin).toLocaleDateString('es-ES', { month: 'short', year: '2-digit' });
  const dMid = new Date((tMin + tMax) / 2).toLocaleDateString('es-ES', { month: 'short', year: '2-digit' });
  const d1 = new Date(tMax).toLocaleDateString('es-ES', { month: 'short', year: '2-digit' });
  const lp = Math.max(1, Math.floor(COLS / 2 - dMid.length / 2) - d0.length);
  const rp = Math.max(1, COLS - d0.length - lp - dMid.length - d1.length);
  lines.push(`<span class="c-muted">     ${d0}${' '.repeat(lp)}${dMid}${' '.repeat(rp)}${d1}</span>`);

  const legend = lastVals.map(x => `<span class="ascii-leg-item"><span style="color:${partyColor(x.party)}">⣿</span>${esc(x.party)} <strong>${formatDec(x.val, 1)}%</strong></span>`).join('  ');

  container.innerHTML = `
    <pre class="ascii-canvas ascii-braille" role="img" aria-label="Serie temporal Braille interactiva">${lines.join('\n')}</pre>
    <div class="amap-status" id="braille-readout">mueve el cursor sobre la curva para inspeccionar cada fecha</div>
    <div class="ascii-legend">${legend}</div>
  `;

  const pre = container.querySelector('.ascii-braille');
  const readout = container.querySelector('#braille-readout');
  let curCol = -1;

  const setCol = (col) => {
    if (col === curCol) return;
    if (curCol >= 0) container.querySelectorAll(`.br-cell[data-col="${curCol}"]`).forEach(el => el.classList.remove('is-xhair'));
    curCol = col;
    if (curCol >= 0) {
      container.querySelectorAll(`.br-cell[data-col="${curCol}"]`).forEach(el => el.classList.add('is-xhair'));
      const t = tMin + (curCol / (COLS - 1)) * (tMax - tMin);
      let best = series[0], bestD = Infinity;
      for (let i = 0; i < series.length; i++) {
        const d = Math.abs(times[i] - t);
        if (d < bestD) { bestD = d; best = series[i]; }
      }
      const vals = parties
        .filter(p => best.shares?.[p] > 0)
        .slice(0, 5)
        .map(p => `<span style="color:${partyColor(p)}">${p}</span> ${formatDec(best.shares[p], 1)}%`).join(' · ');
      readout.innerHTML = `<span class="c-cyan">${esc(best.date)}</span> · ${vals}`;
    } else {
      readout.textContent = 'mueve el cursor sobre la curva para inspeccionar cada fecha';
    }
  };

  pre.addEventListener('pointermove', (e) => {
    const hit = e.target.closest('[data-col]');
    setCol(hit ? parseInt(hit.dataset.col, 10) : -1);
  });
  pre.addEventListener('pointerleave', () => setCol(-1));
}

/* ============================================================================
 * 5. HISTOGRAMA MONTE CARLO CON REPARTO VISUAL ◄ X% │ Y% ►
 * ========================================================================== */

export function renderAsciiHistogram(container, blockHist, opts = {}) {
  const { title = 'Bloque PP + VOX', color = '#58a6ff', majorityLine = 176, probAbove = null } = opts;
  const entries = Object.entries(blockHist?.bins || {}).map(([k, c]) => [Number(k), c]).sort((a, b) => a[0] - b[0]);
  if (!entries.length) {
    container.innerHTML = `<pre class="ascii-canvas c-muted">Sin distribución Monte Carlo disponible.</pre>`;
    return;
  }

  const COLS = 52, ROWS = 7;
  const blocks = [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
  const pad = majorityLine < 100 ? 12 : 28;
  const xMin = Math.min(entries[0][0], majorityLine - pad);
  const xMax = Math.max(entries[entries.length - 1][0] + 1, majorityLine + pad);
  const binMap = new Map(entries);
  const colVals = new Float64Array(COLS);
  const colSeats = new Float64Array(COLS);

  let totalCnt = 0, aboveCnt = 0;
  for (const [b, c] of entries) { totalCnt += c; if (b >= majorityLine) aboveCnt += c; }
  const pctAbove = probAbove != null ? probAbove : (totalCnt > 0 ? (aboveCnt / totalCnt) * 100 : 0);
  const pctBelow = Math.max(0, 100 - pctAbove);

  for (let c = 0; c < COLS; c++) {
    const s0 = xMin + (c / COLS) * (xMax - xMin);
    const s1 = xMin + ((c + 1) / COLS) * (xMax - xMin);
    colSeats[c] = (s0 + s1) / 2;
    let sum = 0;
    for (const [b, cnt] of binMap) if (b + 1 >= s0 && b <= s1) sum += cnt;
    colVals[c] = sum;
  }

  const maxV = Math.max(1, ...colVals);
  const majCol = Math.max(0, Math.min(COLS - 1, Math.round(((majorityLine - xMin) / Math.max(1, xMax - xMin)) * (COLS - 1))));

  const lines = [];
  // Cabecera de probabilidad visual alineada sobre la línea de mayoría
  const leftTag = `◄ ${formatDec(pctBelow, 0)}%`;
  const rightTag = `${formatDec(pctAbove, 0)}% ►`;
  const padLCount = Math.max(0, majCol - leftTag.length);
  lines.push(` ${' '.repeat(padLCount)}<span class="c-muted">${leftTag}</span><span class="c-amber">│</span><span style="color:${color};font-weight:600">${rightTag}</span>`);

  for (let r = ROWS - 1; r >= 0; r--) {
    let rowStr = '';
    for (let c = 0; c < COLS; c++) {
      const hTotal = (colVals[c] / maxV) * ROWS;
      const bIdx = Math.round(Math.max(0, Math.min(1, hTotal - r)) * 8);
      if (bIdx === 0) rowStr += c === majCol ? '<span class="c-amber">┆</span>' : ' ';
      else rowStr += `<span style="color:${colSeats[c] >= majorityLine ? color : '#465268'}">${blocks[bIdx]}</span>`;
    }
    lines.push(`<span class="c-dim">│</span>${rowStr}`);
  }

  let axis = '';
  for (let c = 0; c < COLS; c++) axis += (c === majCol ? '┴' : '─');
  lines.push(`<span class="c-dim">└${axis}</span>`);

  const lblLeft = String(Math.round(xMin)), lblMaj = `▲${majorityLine}`, lblRight = String(Math.round(xMax));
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
 * 6. SHAP DIVERGENTE, BARRAS Y CURVA UMBRAL 5 %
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
    return `<span class="c-soft">${esc(padR(it.label, 27))}</span> ${leftBar}<span class="c-dim">│</span>${rightBar} <span class="${dir >= 0 ? 'c-green' : 'c-red'}">${padL(formatSigned(dir, 2, ''), 6)}</span>`;
  });
  lines.unshift(`<span class="c-dim">${padR('VARIABLE INE', 27)} ${padL('− voto', HALF)}┼${padR('+ voto', HALF)}  Δ pp</span>`);
  container.innerHTML = `<pre class="ascii-canvas" role="img" aria-label="SHAP ASCII de ${esc(partyLabel(partyCode))}">${lines.join('\n')}</pre>`;
}

export function renderAsciiBarMeter(rows) {
  const BAR_W = 26;
  const lines = rows.map(r => {
    const filled = Math.round(Math.max(0, Math.min(1, r.val / (r.max || 1))) * BAR_W);
    const majPos = r.majorityVal ? Math.round((r.majorityVal / (r.max || 1)) * BAR_W) : -1;
    let bar = '';
    for (let i = 0; i < BAR_W; i++) {
      if (i === majPos) bar += '<span class="c-amber">│</span>';
      else if (i < filled) bar += `<span style="color:${r.color}">█</span>`;
      else bar += '<span class="c-dim">░</span>';
    }
    return `<span class="${r.bold ? 'c-bold' : 'c-soft'}">${esc(padR(r.label, 15))}</span> ${bar} ${r.text}`;
  });
  return `<pre class="ascii-canvas">${lines.join('\n')}</pre>`;
}

export function renderAsciiThresholdCurve(container, points, partyCode) {
  if (!points || !points.length) return;
  const col = partyColor(partyCode);
  const maxSeats = Math.max(8, ...points.map(p => p.seats));
  const BAR_W = 22;

  const lines = points.map(pt => {
    const isCliff = Math.abs(pt.pct - 5.0) < 0.01;
    const filled = Math.round((pt.seats / maxSeats) * BAR_W);
    const bar = pt.seats > 0
      ? `<span style="color:${col}">${'█'.repeat(filled)}</span><span class="c-dim">${'░'.repeat(BAR_W - filled)}</span>`
      : `<span class="c-dim">${'·'.repeat(BAR_W)}</span>`;
    const maj = pt.ppVox >= 50
      ? `<span class="c-blue">PP+VOX ${pt.ppVox}</span>`
      : `<span class="c-red">IZQ ${pt.leftBlock}</span>`;
    return `<span class="${isCliff ? 'c-amber c-bold' : 'c-muted'}">${padL(`${formatDec(pt.pct, 1)}%`, 5)}</span> ${bar} <span class="${pt.seats > 0 ? 'c-bold' : 'c-dim'}">${padL(String(pt.seats), 2)} esc</span> · ${maj}${isCliff ? ' <span class="c-amber">◄ 5%</span>' : ''}`;
  });

  lines.unshift(`<span class="c-dim"> VOTO ${padR(`ESCAÑOS ${partyCode} (LES CORTS 99)`, BAR_W + 7)} BLOQUE</span>`);
  container.innerHTML = `<pre class="ascii-canvas" role="img" aria-label="Curva de sensibilidad umbral 5% para ${esc(partyCode)}">${lines.join('\n')}</pre>`;
}
