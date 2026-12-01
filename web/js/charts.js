/**
 * ESCRUTINIO · Motor de visualizaciones analíticas SVG (cero dependencias externas)
 * Gráficos limpios con rejilla mínima, tipografía tabular y precisión estadística.
 */

import { partyColor, partyLabel, partyMeta, formatDec, formatInt, formatPct } from './constants.js';

/* ============================================================================
 * 1. HEMICICLO PARLAMENTARIO (ARCOS CONCÉNTRICOS ORDENADOS IZQUIERDA -> DERECHA)
 * ========================================================================== */

export function renderHemicycle(container, seatsMap, totalSeats = 350) {
  const entries = Object.entries(seatsMap)
    .filter(([, s]) => s > 0)
    .sort((a, b) => partyMeta(a[0]).lr - partyMeta(b[0]).lr);

  const actualTotal = entries.reduce((acc, [, s]) => acc + s, 0) || totalSeats;
  const majority = Math.floor(actualTotal / 2) + 1;

  // Generar posiciones en 8 arcos concéntricos (distribución proporcional al radio)
  const W = 520, H = 285;
  const cx = W / 2, cy = H - 22;
  const rows = actualTotal > 380 ? 9 : 8;
  const rMin = 92, rMax = 228;
  const radii = Array.from({ length: rows }, (_, i) => rMin + (i / (rows - 1)) * (rMax - rMin));
  const sumR = radii.reduce((a, b) => a + b, 0);

  // Asignar número de escaños por arco
  const perRow = radii.map(r => Math.floor((r / sumR) * actualTotal));
  let diff = actualTotal - perRow.reduce((a, b) => a + b, 0);
  for (let i = rows - 1; diff > 0 && i >= 0; i--, diff--) perRow[i]++;

  const coords = [];
  for (let r = 0; r < rows; r++) {
    const count = perRow[r];
    const radius = radii[r];
    for (let k = 0; k < count; k++) {
      const angle = count === 1 ? Math.PI / 2 : Math.PI - (k / (count - 1)) * Math.PI;
      coords.push({
        angle,
        x: cx + Math.cos(angle) * radius,
        y: cy - Math.sin(angle) * radius
      });
    }
  }
  // Ordenar por ángulo de izquierda (PI) a derecha (0) para bloques limpios en abanico
  coords.sort((a, b) => b.angle - a.angle);

  // Asignar partidos a las coordenadas
  const seatDots = [];
  let idx = 0;
  for (const [party, count] of entries) {
    const color = partyColor(party);
    const label = partyLabel(party);
    for (let k = 0; k < count && idx < coords.length; k++, idx++) {
      const c = coords[idx];
      seatDots.push(
        `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${actualTotal > 380 ? 4.3 : 4.8}" fill="${color}"><title>${label}: ${count} escaños</title></circle>`
      );
    }
  }

  container.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Hemiciclo de ${actualTotal} escaños">
      <line x1="${cx}" y1="${cy - rMax - 12}" x2="${cx}" y2="${cy - rMin + 14}" stroke="rgba(19,24,32,0.22)" stroke-dasharray="3 3" />
      <text x="${cx}" y="${cy - rMax - 16}" text-anchor="middle" class="axis-note">Mayoría: ${majority}</text>
      <g>${seatDots.join('')}</g>
      <text x="${cx}" y="${cy - 28}" text-anchor="middle" class="hemi-total">${actualTotal}</text>
      <text x="${cx}" y="${cy - 10}" text-anchor="middle" class="hemi-sub">escaños</text>
    </svg>
    <div class="hemi-legend">
      ${entries.map(([p, s]) => `
        <span class="hemi-pill">
          <i style="background:${partyColor(p)}"></i>
          <span>${partyLabel(p)}</span>
          <strong>${s}</strong>
        </span>
      `).join('')}
    </div>
  `;
}

/* ============================================================================
 * 2. SCATTER + REGRESIÓN LINEAL OLS (ELECTORAL VS. SOCIOECONOMÍA INE)
 * ========================================================================== */

export function renderScatterOLS(container, points, reg, opts = {}) {
  const {
    xLabel = 'Variable INE',
    yLabel = '% voto',
    color = '#1e3a5f',
    xFmt = (v) => formatInt(v),
    yFmt = (v) => formatDec(v, 1) + '%',
    highlightId = null
  } = opts;

  if (!points.length) {
    container.innerHTML = `<div class="empty-chart">Sin observaciones válidas para esta combinación.</div>`;
    return;
  }

  const W = 520, H = 260;
  const m = { t: 18, r: 18, b: 38, l: 48 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;

  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  let xMin = Math.min(...xs), xMax = Math.max(...xs);
  let yMin = Math.min(...ys), yMax = Math.max(...ys);
  if (xMax === xMin) xMax = xMin + 1;
  if (yMax === yMin) yMax = yMin + 1;

  const xPad = (xMax - xMin) * 0.05;
  const yPad = (yMax - yMin) * 0.08;
  xMin -= xPad; xMax += xPad;
  yMin = Math.max(0, yMin - yPad); yMax += yPad;

  const sx = (v) => m.l + ((v - xMin) / (xMax - xMin)) * pw;
  const sy = (v) => m.t + ph - ((v - yMin) / (yMax - yMin)) * ph;

  // Rejilla limpia (4 líneas)
  const yTicks = [0, 0.33, 0.67, 1].map(t => yMin + t * (yMax - yMin));
  const xTicks = [0, 0.5, 1].map(t => xMin + t * (xMax - xMin));

  // Línea de regresión acotada al rango visible
  const x1 = xMin, y1 = reg.intercept + reg.slope * x1;
  const x2 = xMax, y2 = reg.intercept + reg.slope * x2;

  const dots = points.map(p => {
    const isHi = highlightId && p.id === highlightId;
    const r = isHi ? 5.5 : (points.length > 250 ? 2.4 : 4.2);
    const fill = isHi ? '#131820' : color;
    const op = isHi ? 1 : (points.length > 250 ? 0.52 : 0.72);
    return `<circle cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="${r}" fill="${fill}" fill-opacity="${op}" stroke="${isHi ? '#ffffff' : 'none'}" stroke-width="1.4"><title>${p.label}: ${xFmt(p.x)} · ${yFmt(p.y)}</title></circle>`;
  }).join('');

  const pText = reg.pValue < 0.001 ? 'p < 0,001' : `p = ${formatDec(reg.pValue, 3)}`;

  container.innerHTML = `
    <div class="chart-stats-strip">
      <span>n = <strong>${formatInt(reg.n)}</strong></span>
      <span>Pearson r = <strong>${formatDec(reg.r, 3)}</strong></span>
      <span>R² = <strong>${formatDec(reg.r2, 3)}</strong></span>
      <span>${pText}</span>
    </div>
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Dispersión ${yLabel} frente a ${xLabel}">
      <defs>
        <clipPath id="clip-scatter"><rect x="${m.l}" y="${m.t}" width="${pw}" height="${ph}" /></clipPath>
      </defs>
      ${yTicks.map(v => `
        <line x1="${m.l}" y1="${sy(v).toFixed(1)}" x2="${W - m.r}" y2="${sy(v).toFixed(1)}" class="grid-line" />
        <text x="${m.l - 6}" y="${(sy(v) + 3.5).toFixed(1)}" text-anchor="end" class="axis-tick">${formatDec(v, 0)}%</text>
      `).join('')}
      ${xTicks.map(v => `
        <text x="${sx(v).toFixed(1)}" y="${H - m.b + 15}" text-anchor="middle" class="axis-tick">${xFmt(v)}</text>
      `).join('')}
      <g clip-path="url(#clip-scatter)">
        ${dots}
        <line x1="${sx(x1).toFixed(1)}" y1="${sy(y1).toFixed(1)}" x2="${sx(x2).toFixed(1)}" y2="${sy(y2).toFixed(1)}" stroke="#131820" stroke-width="1.6" stroke-dasharray="5 3" />
      </g>
      <text x="${m.l + pw / 2}" y="${H - 4}" text-anchor="middle" class="axis-label">${xLabel}</text>
      <text x="12" y="${m.t + ph / 2}" text-anchor="middle" transform="rotate(-90, 12, ${m.t + ph / 2})" class="axis-label">${yLabel}</text>
    </svg>
  `;
}

/* ============================================================================
 * 3. EVOLUCIÓN TEMPORAL DE ENCUESTAS (2023–2025) CON SUAVIZADO EXPONENCIAL
 * ========================================================================== */

export function renderPollTrendChart(container, polls, houseEffects, opts = {}) {
  const {
    applyHouseEffects = true,
    excludeCIS = false,
    parties = ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS']
  } = opts;

  const list = polls
    .filter(p => !(excludeCIS && p.firm.startsWith('CIS')))
    .slice()
    .reverse(); // Cronológico ascendente

  if (!list.length) {
    container.innerHTML = `<div class="empty-chart">Sin encuestas disponibles.</div>`;
    return;
  }

  const W = 740, H = 270;
  const m = { t: 18, r: 94, b: 32, l: 42 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;

  const times = list.map(p => Date.parse(p.date));
  const tMin = times[0], tMax = times[times.length - 1];
  const yMin = 0, yMax = 42;

  const sx = (t) => m.l + ((t - tMin) / Math.max(1, tMax - tMin)) * pw;
  const sy = (v) => m.t + ph - ((v - yMin) / (yMax - yMin)) * ph;

  const getVal = (p, party) => {
    let v = p.v?.[party];
    if (v == null || v <= 0) return null;
    if (applyHouseEffects && houseEffects?.[p.firm]?.[party] != null) {
      const he = houseEffects[p.firm];
      const sh = Math.min(0.75, (he.n || 1) / ((he.n || 1) + 5));
      v = Math.max(0.1, v - he[party] * sh);
    }
    return v;
  };

  // Curva suavizada por ventana gaussiana temporal (sigma = 24 días)
  const gridN = 48;
  const gridTimes = Array.from({ length: gridN }, (_, i) => tMin + (i / (gridN - 1)) * (tMax - tMin));
  const sigmaMs = 24 * 86400000;

  const dotsHtml = [];
  const linesHtml = [];
  const endLabels = [];

  for (const party of parties) {
    const color = partyColor(party);
    const pts = [];
    for (let i = 0; i < list.length; i++) {
      const v = getVal(list[i], party);
      if (v != null) {
        pts.push([times[i], v, list[i]]);
        dotsHtml.push(
          `<circle cx="${sx(times[i]).toFixed(1)}" cy="${sy(v).toFixed(1)}" r="2.2" fill="${color}" fill-opacity="0.24"><title>${list[i].date} · ${list[i].firm}: ${partyLabel(party)} ${formatDec(v, 1)}%</title></circle>`
        );
      }
    }
    if (pts.length < 3) continue;

    let pathD = '';
    let lastVal = null;
    for (const gt of gridTimes) {
      let sw = 0, sv = 0;
      for (const [pt, pv] of pts) {
        const dt = (gt - pt) / sigmaMs;
        if (Math.abs(dt) > 3.5) continue;
        const w = Math.exp(-0.5 * dt * dt);
        sw += w;
        sv += w * pv;
      }
      if (sw > 0.05) {
        const val = sv / sw;
        pathD += (pathD ? 'L' : 'M') + sx(gt).toFixed(1) + ',' + sy(val).toFixed(1);
        lastVal = val;
      }
    }
    if (pathD) {
      linesHtml.push(`<path d="${pathD}" fill="none" stroke="${color}" stroke-width="2.1" stroke-linejoin="round" />`);
      if (lastVal != null) endLabels.push({ party, color, y: sy(lastVal), val: lastVal });
    }
  }

  // Evitar solape vertical en etiquetas finales
  endLabels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < endLabels.length; i++) {
    if (endLabels[i].y - endLabels[i - 1].y < 13) {
      endLabels[i].y = endLabels[i - 1].y + 13;
    }
  }

  const yTicks = [0, 10, 20, 30, 40];
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map(f => {
    const t = tMin + f * (tMax - tMin);
    const d = new Date(t);
    return { x: sx(t), label: d.toLocaleDateString('es-ES', { month: 'short', year: '2-digit' }) };
  });

  container.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolución de encuestas 2023-2025">
      ${yTicks.map(v => `
        <line x1="${m.l}" y1="${sy(v).toFixed(1)}" x2="${W - m.r}" y2="${sy(v).toFixed(1)}" class="grid-line" />
        <text x="${m.l - 6}" y="${(sy(v) + 3.5).toFixed(1)}" text-anchor="end" class="axis-tick">${v}%</text>
      `).join('')}
      ${xTicks.map(tk => `
        <text x="${tk.x.toFixed(1)}" y="${H - 10}" text-anchor="middle" class="axis-tick">${tk.label}</text>
      `).join('')}
      <g>${dotsHtml.join('')}</g>
      <g>${linesHtml.join('')}</g>
      ${endLabels.map(lb => `
        <text x="${W - m.r + 6}" y="${(lb.y + 3.5).toFixed(1)}" class="series-end-label" fill="${lb.color}">${partyLabel(lb.party)} ${formatDec(lb.val, 1)}</text>
      `).join('')}
    </svg>
  `;
}

/* ============================================================================
 * 4. HISTOGRAMA DE SIMULACIÓN MONTE CARLO (BLOQUE CON LÍNEA 176 O PARTIDO)
 * ========================================================================== */

export function renderMCHistogram(container, blockHist, opts = {}) {
  const {
    title = 'PP + VOX',
    color = '#1b6ca8',
    majorityLine = 176
  } = opts;

  const entries = Object.entries(blockHist.bins)
    .map(([k, c]) => [Number(k), c])
    .sort((a, b) => a[0] - b[0]);

  if (!entries.length) {
    container.innerHTML = `<div class="empty-chart">Ejecutando simulación...</div>`;
    return;
  }

  const W = 440, H = 204;
  const m = { t: 28, r: 18, b: 30, l: 34 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;

  const xMin = Math.min(entries[0][0], majorityLine - 24);
  const xMax = Math.max(entries[entries.length - 1][0] + 2, majorityLine + 24);
  const maxC = Math.max(...entries.map(e => e[1]));

  const sx = (v) => m.l + ((v - xMin) / Math.max(1, xMax - xMin)) * pw;
  const sy = (c) => m.t + ph - (c / Math.max(1, maxC)) * ph;

  const bw = Math.max(2.5, (2 / (xMax - xMin)) * pw - 1);
  const bars = entries.map(([bin, count]) => {
    const above = bin >= majorityLine;
    const fill = above ? color : 'rgba(19,24,32,0.18)';
    return `<rect x="${sx(bin).toFixed(1)}" y="${sy(count).toFixed(1)}" width="${bw.toFixed(1)}" height="${(m.t + ph - sy(count)).toFixed(1)}" fill="${fill}" rx="1"><title>${title}: ${bin}–${bin + 1} escaños (${count} sim.)</title></rect>`;
  }).join('');

  const xMaj = sx(majorityLine);
  const xMajLabel = Math.max(m.l + 36, Math.min(W - m.r - 36, xMaj));
  const xMed = sx(blockHist.p50);
  const ticks = [xMin, Math.round((xMin + xMax) / 2), xMax];

  container.innerHTML = `
    <div class="mc-hist-head">
      <span>${title}</span>
      <span class="mono-muted">Mediana ${blockHist.p50} · IC 90%: ${blockHist.p5}–${blockHist.p95}</span>
    </div>
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Distribución Monte Carlo ${title}">
      <line x1="${m.l}" y1="${m.t + ph}" x2="${W - m.r}" y2="${m.t + ph}" class="axis-baseline" />
      ${bars}
      <line x1="${xMaj.toFixed(1)}" y1="${m.t - 6}" x2="${xMaj.toFixed(1)}" y2="${m.t + ph}" stroke="#131820" stroke-width="1.4" stroke-dasharray="3 2" />
      <text x="${xMajLabel.toFixed(1)}" y="${m.t - 11}" text-anchor="middle" class="axis-note">176 mayoría</text>
      <circle cx="${xMed.toFixed(1)}" cy="${m.t + ph}" r="3.2" fill="${color}" />
      ${ticks.map(v => `<text x="${sx(v).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="axis-tick">${Math.round(v)}</text>`).join('')}
    </svg>
  `;
}

/* ============================================================================
 * 5. MATRIZ DE TRANSFERENCIAS ECOLÓGICAS (HEATMAP GOODMAN + IPF)
 * ========================================================================== */

export function renderTransferMatrix(container, eco) {
  const { fromLabels, toLabels, rowPctMatrix, votesMatrix } = eco;

  const headerCells = toLabels.map(t =>
    `<th scope="col"><span class="party-dot" style="background:${t === 'ABST' ? '#9ca3af' : partyColor(t)}"></span>${t === 'ABST' ? 'Abst.' : partyLabel(t)}</th>`
  ).join('');

  const bodyRows = fromLabels.map((f, i) => {
    const cells = toLabels.map((t, j) => {
      const pct = rowPctMatrix[i][j];
      const votes = votesMatrix[i][j];
      const alpha = Math.min(0.76, (pct / 90) * 0.72);
      const baseColor = t === 'ABST' ? '107,114,128' : hexToRgbStr(partyColor(t));
      const textCol = pct > 62 ? '#ffffff' : '#131820';
      return `<td style="background:rgba(${baseColor},${alpha.toFixed(2)});color:${textCol}" title="${f} → ${t}: ${formatDec(pct, 1)}% (~${formatInt(votes)} electores)">
        <span class="cell-pct">${formatDec(pct, 1)}%</span>
        <span class="cell-sub">${formatCompactVotes(votes)}</span>
      </td>`;
    }).join('');
    return `
      <tr>
        <th scope="row"><span class="party-dot" style="background:${f === 'ABST' ? '#9ca3af' : partyColor(f)}"></span>${f === 'ABST' ? 'Abst.' : partyLabel(f)}</th>
        ${cells}
      </tr>
    `;
  }).join('');

  container.innerHTML = `
    <div class="table-scroll" tabindex="0" role="region" aria-label="Matriz de transferencias de voto estimadas">
      <table class="transfer-table">
        <thead>
          <tr><th scope="col">Origen ↓ · Destino →</th>${headerCells}</tr>
        </thead>
        <tbody>${bodyRows}</tbody>
      </table>
    </div>
  `;
}

function hexToRgbStr(hex) {
  const h = hex.replace('#', '');
  return `${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)}`;
}

function formatCompactVotes(n) {
  if (n >= 1e6) return formatDec(n / 1e6, 2) + 'M';
  if (n >= 1e3) return Math.round(n / 1e3) + 'k';
  return String(Math.round(n));
}

/* ============================================================================
 * 6. CURVA DE POLARIZACIÓN URBANO-RURAL (8.183 MUNICIPIOS)
 * ========================================================================== */

export function renderUrbanRuralChart(container, buckets, parties = ['PP', 'PSOE', 'VOX', 'SUMAR']) {
  const W = 620, H = 250;
  const m = { t: 18, r: 22, b: 44, l: 42 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;

  const yMax = 45;
  const sx = (i) => m.l + (i / Math.max(1, buckets.length - 1)) * pw;
  const sy = (v) => m.t + ph - (v / yMax) * ph;

  const yTicks = [0, 15, 30, 45];
  const seriesHtml = parties.map(p => {
    const col = partyColor(p);
    const pts = buckets.map((b, i) => [sx(i), sy(b.shares[p] || 0), b.shares[p] || 0, b.label]);
    const path = pts.map(([x, y], i) => (i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1)).join('');
    const dots = pts.map(([x, y, val, lbl]) =>
      `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.6" fill="${col}" stroke="#ffffff" stroke-width="1.2"><title>${partyLabel(p)} en ${lbl}: ${formatPct(val, 1)}</title></circle>`
    ).join('');
    return `<path d="${path}" fill="none" stroke="${col}" stroke-width="2" />${dots}`;
  }).join('');

  container.innerHTML = `
    <div class="inline-legend">
      ${parties.map(p => `<span class="legend-chip"><i style="background:${partyColor(p)}"></i>${partyLabel(p)}</span>`).join('')}
    </div>
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Voto por tamaño de municipio en España">
      ${yTicks.map(v => `
        <line x1="${m.l}" y1="${sy(v).toFixed(1)}" x2="${W - m.r}" y2="${sy(v).toFixed(1)}" class="grid-line" />
        <text x="${m.l - 6}" y="${(sy(v) + 3.5).toFixed(1)}" text-anchor="end" class="axis-tick">${v}%</text>
      `).join('')}
      ${buckets.map((b, i) => `
        <text x="${sx(i).toFixed(1)}" y="${H - 22}" text-anchor="middle" class="axis-tick">${b.short}</text>
        <text x="${sx(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="axis-subtick">${formatInt(b.count)} mun.</text>
      `).join('')}
      ${seriesHtml}
    </svg>
  `;
}

/* ============================================================================
 * 7. COMPARATIVA PODER DE COALICIÓN (ESCAÑOS VS. BANZHAF VS. SHAPLEY-SHUBIK)
 * ========================================================================== */

export function renderPowerComparisonChart(container, parties) {
  const list = parties.slice(0, 11);
  if (!list.length) { container.innerHTML = ''; return; }
  const maxVal = Math.max(30, ...list.flatMap(p => [p.seatShare, p.banzhaf, p.shapley]));

  const rows = list.map(p => {
    const col = partyColor(p.code);
    const wS = (p.seatShare / maxVal) * 100;
    const wB = (p.banzhaf / maxVal) * 100;
    const wSh = (p.shapley / maxVal) * 100;
    const bonus = p.shapley - p.seatShare;
    return `
      <div class="power-row">
        <div class="power-label">
          <span class="party-dot" style="background:${col}"></span>
          <strong>${partyLabel(p.code)}</strong>
          <span class="mono-muted">${p.seats} esc.</span>
        </div>
        <div class="power-bars">
          <div class="pbar-line"><span class="pbar-fill pbar-seat" style="width:${wS.toFixed(1)}%;background:${col}"></span><span class="pbar-val">${formatDec(p.seatShare, 1)}%</span></div>
          <div class="pbar-line"><span class="pbar-fill pbar-banz" style="width:${wB.toFixed(1)}%"></span><span class="pbar-val">${formatDec(p.banzhaf, 1)}%</span></div>
          <div class="pbar-line"><span class="pbar-fill pbar-shap" style="width:${wSh.toFixed(1)}%"></span><span class="pbar-val">${formatDec(p.shapley, 1)}% ${Math.abs(bonus) >= 1.5 ? `<em>(${bonus > 0 ? '+' : ''}${formatDec(bonus, 1)})</em>` : ''}</span></div>
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = `
    <div class="inline-legend">
      <span class="legend-chip"><i style="background:#4b5563"></i>% Escaños</span>
      <span class="legend-chip"><i style="background:#1e3a5f"></i>Banzhaf</span>
      <span class="legend-chip"><i style="background:#9a5b13"></i>Shapley-Shubik</span>
    </div>
    <div class="power-chart">${rows}</div>
  `;
}

/* ============================================================================
 * 8. MAPA IDEOLÓGICO 2D (IZQUIERDA-DERECHA × EJE TERRITORIAL) + COALICIÓN MWC
 * ========================================================================== */

export function renderIdeology2DMap(container, seatsMap, selectedMWC = null) {
  const entries = Object.entries(seatsMap).filter(([, s]) => s > 0);
  const W = 440, H = 265;
  const m = { t: 22, r: 22, b: 36, l: 44 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;

  const sx = (lr) => m.l + ((lr - 1) / 9) * pw;
  const sy = (tr) => m.t + ph - ((tr - 1) / 9) * ph;

  const memberSet = new Set(selectedMWC?.members || []);

  // Conexiones de la coalición seleccionada
  let coalHtml = '';
  if (selectedMWC && selectedMWC.members.length >= 2) {
    const cx = sx(selectedMWC.centerLR);
    const cy = sy(selectedMWC.centerTerr);
    const spokes = selectedMWC.members.map(code => {
      const pm = partyMeta(code);
      return `<line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${sx(pm.lr).toFixed(1)}" y2="${sy(pm.terr).toFixed(1)}" stroke="#1e3a5f" stroke-width="1.3" stroke-dasharray="3 2" stroke-opacity="0.7" />`;
    }).join('');
    coalHtml = `${spokes}<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="4.5" fill="#1e3a5f" stroke="#ffffff" stroke-width="1.5"><title>Centroide coalición: LR ${formatDec(selectedMWC.centerLR, 1)} · Terr ${formatDec(selectedMWC.centerTerr, 1)}</title></circle>`;
  }

  const bubbles = entries.map(([code, seats]) => {
    const pm = partyMeta(code);
    const x = sx(pm.lr), y = sy(pm.terr);
    const r = Math.max(5, Math.min(24, Math.sqrt(seats) * 2.05));
    const inCoal = memberSet.size === 0 || memberSet.has(code);
    const op = inCoal ? 0.86 : 0.2;
    return `
      <g opacity="${op}">
        <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${pm.color}" stroke="${memberSet.has(code) ? '#131820' : '#ffffff'}" stroke-width="${memberSet.has(code) ? 1.8 : 1.1}">
          <title>${pm.full}: ${seats} escaños (LR ${pm.lr} · Terr ${pm.terr})</title>
        </circle>
        <text x="${x.toFixed(1)}" y="${(y - r - 3).toFixed(1)}" text-anchor="middle" class="bubble-label">${pm.name}</text>
      </g>
    `;
  }).join('');

  container.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Mapa ideológico bidimensional de partidos">
      <line x1="${sx(5.5).toFixed(1)}" y1="${m.t}" x2="${sx(5.5).toFixed(1)}" y2="${m.t + ph}" class="grid-line" />
      <line x1="${m.l}" y1="${sy(5.5).toFixed(1)}" x2="${W - m.r}" y2="${sy(5.5).toFixed(1)}" class="grid-line" />
      <rect x="${m.l}" y="${m.t}" width="${pw}" height="${ph}" fill="none" stroke="rgba(19,24,32,0.12)" />
      ${coalHtml}
      ${bubbles}
      <text x="${m.l}" y="${H - 8}" text-anchor="start" class="axis-tick">← Izquierda (1)</text>
      <text x="${W - m.r}" y="${H - 8}" text-anchor="end" class="axis-tick">Derecha (10) →</text>
      <text x="12" y="${m.t + ph / 2}" text-anchor="middle" transform="rotate(-90, 12, ${m.t + ph / 2})" class="axis-label">Centralismo ↔ Plurinacional</text>
    </svg>
  `;
}

/* ============================================================================
 * 9. GRÁFICO FORENSE BENFORD 2.º DÍGITO (2BL)
 * ========================================================================== */

export function renderBenfordChart(container, benford) {
  const W = 480, H = 225;
  const m = { t: 22, r: 16, b: 32, l: 38 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;

  const maxPct = Math.max(15, ...benford.observedPct, ...benford.expectedPct) * 1.12;
  const step = pw / 10;
  const sy = (v) => m.t + ph - (v / maxPct) * ph;

  const bars = benford.observedPct.map((pct, d) => {
    const x = m.l + d * step + step * 0.16;
    const w = step * 0.68;
    const h = m.t + ph - sy(pct);
    const expN = benford.expected[d] || 1;
    const stdResidual = Math.abs(benford.observed[d] - expN) / Math.sqrt(expN);
    const fill = stdResidual > 2.0 ? '#a62b2b' : '#4a6b8a';
    return `
      <rect x="${x.toFixed(1)}" y="${sy(pct).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" fill="${fill}" fill-opacity="0.82" rx="1.5">
        <title>Dígito ${d}: Observado ${formatDec(pct, 2)}% (n=${benford.observed[d]}) · Esperado Benford ${formatDec(benford.expectedPct[d], 2)}%</title>
      </rect>
      <text x="${(x + w / 2).toFixed(1)}" y="${H - 12}" text-anchor="middle" class="axis-tick">${d}</text>
    `;
  }).join('');

  const linePts = benford.expectedPct.map((pct, d) => [m.l + (d + 0.5) * step, sy(pct)]);
  const lineD = linePts.map(([x, y], i) => (i === 0 ? 'M' : 'L') + x.toFixed(1) + ',' + y.toFixed(1)).join('');
  const dots = linePts.map(([x, y], d) =>
    `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="#ffffff" stroke="#131820" stroke-width="1.6"><title>Teórico Benford d2=${d}: ${formatDec(benford.expectedPct[d], 2)}%</title></circle>`
  ).join('');

  const yTicks = [0, 5, 10, 15];

  container.innerHTML = `
    <div class="inline-legend">
      <span class="legend-chip"><i style="background:#4a6b8a"></i>Observado (%)</span>
      <span class="legend-chip"><i style="background:#131820"></i>Curva teórica Benford 2BL</span>
    </div>
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Distribución segundo dígito Ley de Benford">
      ${yTicks.map(v => `
        <line x1="${m.l}" y1="${sy(v).toFixed(1)}" x2="${W - m.r}" y2="${sy(v).toFixed(1)}" class="grid-line" />
        <text x="${m.l - 6}" y="${(sy(v) + 3.5).toFixed(1)}" text-anchor="end" class="axis-tick">${v}%</text>
      `).join('')}
      ${bars}
      <path d="${lineD}" fill="none" stroke="#131820" stroke-width="1.7" />
      ${dots}
      <text x="${m.l + pw / 2}" y="${H - 1}" text-anchor="middle" class="axis-subtick">Segundo dígito del recuento de votos</text>
    </svg>
  `;
}

/* ============================================================================
 * 10. HUELLA FORENSE KLIMEK (PARTICIPACIÓN VS. % GANADOR)
 * ========================================================================== */

export function renderKlimekChart(container, klimek) {
  const W = 480, H = 250;
  const m = { t: 24, r: 18, b: 36, l: 42 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;

  const sx = (v) => m.l + (Math.max(0, Math.min(100, v)) / 100) * pw;
  const sy = (v) => m.t + ph - (Math.max(0, Math.min(100, v)) / 100) * ph;

  // Si hay miles de puntos (8.183 municipios), muestrear deterministamente manteniendo TODOS los outliers
  const normalPts = klimek.points.filter(p => p.anomalyScore < 3.0);
  const outlierPts = klimek.points.filter(p => p.anomalyScore >= 3.0);
  const stride = normalPts.length > 1400 ? Math.ceil(normalPts.length / 1400) : 1;
  const drawnNormal = normalPts.filter((_, i) => i % stride === 0);

  const normalSvg = drawnNormal.map(p =>
    `<circle cx="${sx(p.turnout).toFixed(1)}" cy="${sy(p.winnerShare).toFixed(1)}" r="2.1" fill="#476685" fill-opacity="0.34"><title>${p.name}: Part. ${formatPct(p.turnout, 1)} · ${partyLabel(p.winnerParty)} ${formatPct(p.winnerShare, 1)}</title></circle>`
  ).join('');

  const outSvg = outlierPts.map(p =>
    `<circle cx="${sx(p.turnout).toFixed(1)}" cy="${sy(p.winnerShare).toFixed(1)}" r="3.4" fill="#a62b2b" fill-opacity="0.88" stroke="#ffffff" stroke-width="0.8"><title>Atípico (Z=${formatDec(p.anomalyScore, 2)}) · ${p.name}: Part. ${formatPct(p.turnout, 1)} · ${partyLabel(p.winnerParty)} ${formatPct(p.winnerShare, 1)}</title></circle>`
  ).join('');

  const ticks = [0, 25, 50, 75, 100];
  const kx = sx(90), ky = sy(100), kw = sx(100) - sx(90), kh = sy(75) - sy(100);

  container.innerHTML = `
    <div class="inline-legend">
      <span class="legend-chip"><i style="background:#476685"></i>Unidades regulares</span>
      <span class="legend-chip"><i style="background:#a62b2b"></i>Atípicas (Z ≥ 3,0)</span>
      <span class="mono-muted">r = ${formatDec(klimek.corrTurnoutWinner, 3)}</span>
    </div>
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Huella forense Klimek participación frente a porcentaje del ganador">
      ${ticks.map(v => `
        <line x1="${m.l}" y1="${sy(v).toFixed(1)}" x2="${W - m.r}" y2="${sy(v).toFixed(1)}" class="grid-line" />
        <line x1="${sx(v).toFixed(1)}" y1="${m.t}" x2="${sx(v).toFixed(1)}" y2="${m.t + ph}" class="grid-line" />
        <text x="${m.l - 6}" y="${(sy(v) + 3.5).toFixed(1)}" text-anchor="end" class="axis-tick">${v}%</text>
        <text x="${sx(v).toFixed(1)}" y="${H - 18}" text-anchor="middle" class="axis-tick">${v}%</text>
      `).join('')}
      <rect x="${kx.toFixed(1)}" y="${ky.toFixed(1)}" width="${kw.toFixed(1)}" height="${kh.toFixed(1)}" fill="rgba(166,43,43,0.08)" stroke="#a62b2b" stroke-width="1" stroke-dasharray="3 2" />
      <text x="${(kx + kw).toFixed(1)}" y="${(ky - 6).toFixed(1)}" text-anchor="end" class="axis-note-warn">Zona Klimek (&gt;90%, &gt;75%)</text>
      ${normalSvg}
      ${outSvg}
      <text x="${m.l + pw / 2}" y="${H - 3}" text-anchor="middle" class="axis-label">Participación (%)</text>
      <text x="12" y="${m.t + ph / 2}" text-anchor="middle" transform="rotate(-90, 12, ${m.t + ph / 2})" class="axis-label">Voto del ganador (%)</text>
    </svg>
  `;
}

/* ============================================================================
 * 11. EXPLICABILIDAD DIRECCIONAL (SHAP · VARIABLES SOCIOECONÓMICAS INE)
 * ========================================================================== */

export function renderShapChart(container, items, partyCode) {
  if (!items || !items.length) {
    container.innerHTML = `<div class="empty-chart">Sin atribuciones SHAP disponibles para ${partyLabel(partyCode)}.</div>`;
    return;
  }

  const maxAbs = Math.max(1.0, ...items.map(x => Math.abs(x.directional_pp)));

  const rows = items.map(it => {
    const dir = it.directional_pp;
    const isPos = dir >= 0;
    const pctW = Math.min(100, (Math.abs(dir) / maxAbs) * 100);
    const col = isPos ? '#1e4e79' : '#a62b2b';
    return `
      <div class="shap-row" title="${it.label}: |SHAP| medio = ${formatDec(it.importance_pp, 2)} pp · Efecto p75 vs p25 = ${dir > 0 ? '+' : ''}${formatDec(dir, 2)} pp">
        <div class="shap-label">
          <span>${it.label}</span>
          <span class="mono-muted">|SHAP| ${formatDec(it.importance_pp, 2)} pp</span>
        </div>
        <div class="shap-track-split">
          <div class="shap-half shap-neg">
            ${!isPos ? `<span class="shap-bar" style="width:${pctW.toFixed(1)}%;background:${col}"></span>` : ''}
          </div>
          <div class="shap-zero"></div>
          <div class="shap-half shap-pos">
            ${isPos ? `<span class="shap-bar" style="width:${pctW.toFixed(1)}%;background:${col}"></span>` : ''}
          </div>
        </div>
        <div class="shap-val ${isPos ? 'delta-pos' : 'delta-neg'}">${dir > 0 ? '+' : ''}${formatDec(dir, 2)} pp</div>
      </div>
    `;
  }).join('');

  container.innerHTML = `
    <div class="inline-legend">
      <span class="legend-chip"><i style="background:#1e4e79"></i>Aumenta voto al subir la variable (p25 → p75)</span>
      <span class="legend-chip"><i style="background:#a62b2b"></i>Reduce voto al subir la variable (p25 → p75)</span>
    </div>
    <div class="shap-list">${rows}</div>
  `;
}

/* ============================================================================
 * 12. SERIE TEMPORAL DEL PRONÓSTICO DEL MOTOR (2023–2025)
 * ========================================================================== */

export function renderForecastSeriesChart(container, series, parties = ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS']) {
  if (!series || series.length < 2) {
    container.innerHTML = `<div class="empty-chart">Sin serie temporal disponible.</div>`;
    return;
  }

  const W = 740, H = 265;
  const m = { t: 18, r: 96, b: 32, l: 42 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;

  const times = series.map(s => Date.parse(s.date));
  const tMin = times[0], tMax = times[times.length - 1];
  const yMin = 0, yMax = 42;
  const sx = (t) => m.l + ((t - tMin) / Math.max(1, tMax - tMin)) * pw;
  const sy = (v) => m.t + ph - ((v - yMin) / (yMax - yMin)) * ph;

  const linesHtml = [];
  const endLabels = [];

  for (const p of parties) {
    const col = partyColor(p);
    let d = '';
    let lastV = null;
    for (let i = 0; i < series.length; i++) {
      const v = series[i].shares?.[p];
      if (v == null || v <= 0) continue;
      d += (d ? 'L' : 'M') + sx(times[i]).toFixed(1) + ',' + sy(v).toFixed(1);
      lastV = v;
    }
    if (d) {
      linesHtml.push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="2.1" stroke-linejoin="round" />`);
      if (lastV != null) endLabels.push({ party: p, col, y: sy(lastV), val: lastV });
    }
  }

  endLabels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < endLabels.length; i++) {
    if (endLabels[i].y - endLabels[i - 1].y < 13) endLabels[i].y = endLabels[i - 1].y + 13;
  }

  const yTicks = [0, 10, 20, 30, 40];
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map(f => {
    const t = tMin + f * (tMax - tMin);
    return { x: sx(t), label: new Date(t).toLocaleDateString('es-ES', { month: 'short', year: '2-digit' }) };
  });

  container.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Serie temporal del pronóstico electoral 2023-2025">
      ${yTicks.map(v => `
        <line x1="${m.l}" y1="${sy(v).toFixed(1)}" x2="${W - m.r}" y2="${sy(v).toFixed(1)}" class="grid-line" />
        <text x="${m.l - 6}" y="${(sy(v) + 3.5).toFixed(1)}" text-anchor="end" class="axis-tick">${v}%</text>
      `).join('')}
      ${xTicks.map(tk => `<text x="${tk.x.toFixed(1)}" y="${H - 10}" text-anchor="middle" class="axis-tick">${tk.label}</text>`).join('')}
      ${linesHtml.join('')}
      ${endLabels.map(lb => `<text x="${W - m.r + 6}" y="${(lb.y + 3.5).toFixed(1)}" class="series-end-label" fill="${lb.col}">${partyLabel(lb.party)} ${formatDec(lb.val, 1)}</text>`).join('')}
    </svg>
  `;
}
