/**
 * ESCRUTINIO · Visualizaciones analíticas del motor predictivo (SVG puro)
 * Hemiciclo previsto, serie temporal 2023–2025, histogramas Monte Carlo y SHAP direccional.
 */

import { partyColor, partyLabel, partyMeta, formatDec } from './constants.js';

/* ============================================================================
 * 1. HEMICICLO PREVISTO (350 ESCAÑOS ORDENADOS IZQUIERDA -> DERECHA)
 * ========================================================================== */

export function renderHemicycle(container, seatsMap, totalSeats = 350) {
  const entries = Object.entries(seatsMap)
    .filter(([, s]) => s > 0)
    .sort((a, b) => partyMeta(a[0]).lr - partyMeta(b[0]).lr);

  const actualTotal = entries.reduce((acc, [, s]) => acc + s, 0) || totalSeats;
  const majority = Math.floor(actualTotal / 2) + 1;

  const W = 560, H = 300;
  const cx = W / 2, cy = H - 20;
  const rows = 8;
  const rMin = 96, rMax = 244;
  const radii = Array.from({ length: rows }, (_, i) => rMin + (i / (rows - 1)) * (rMax - rMin));
  const sumR = radii.reduce((a, b) => a + b, 0);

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
  coords.sort((a, b) => b.angle - a.angle);

  const dots = [];
  let idx = 0;
  for (const [party, count] of entries) {
    const color = partyColor(party);
    const label = partyLabel(party);
    for (let k = 0; k < count && idx < coords.length; k++, idx++) {
      const c = coords[idx];
      dots.push(
        `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="5.1" fill="${color}"><title>${label}: ${count} escaños</title></circle>`
      );
    }
  }

  container.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Hemiciclo previsto de ${actualTotal} escaños">
      <line x1="${cx}" y1="${cy - rMax - 12}" x2="${cx}" y2="${cy - rMin + 12}" stroke="rgba(26,24,22,0.22)" stroke-dasharray="3 3" />
      <text x="${cx}" y="${cy - rMax - 16}" text-anchor="middle" class="axis-note">Mayoría absoluta · ${majority}</text>
      <g>${dots.join('')}</g>
      <text x="${cx}" y="${cy - 32}" text-anchor="middle" class="hemi-total">${actualTotal}</text>
      <text x="${cx}" y="${cy - 12}" text-anchor="middle" class="hemi-sub">escaños previstos</text>
    </svg>
    <div class="hemi-legend">
      ${entries.map(([p, s]) => `
        <span class="hemi-item">
          <i class="party-dot" style="background:${partyColor(p)}"></i>
          <span>${partyLabel(p)}</span>
          <strong>${s}</strong>
        </span>
      `).join('')}
    </div>
  `;
}

/* ============================================================================
 * 2. SERIE TEMPORAL DEL PRONÓSTICO (AGOSTO 2023 – JULIO 2025)
 * ========================================================================== */

export function renderForecastSeriesChart(container, series, parties = ['PP', 'PSOE', 'VOX', 'SUMAR', 'PODEMOS']) {
  if (!series || series.length < 2) {
    container.innerHTML = `<div class="mono-muted">Sin serie temporal disponible</div>`;
    return;
  }

  const W = 700, H = 316;
  const m = { t: 20, r: 96, b: 32, l: 40 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;

  const times = series.map(s => Date.parse(s.date));
  const tMin = times[0], tMax = times[times.length - 1];
  const yMin = 0, yMax = 40;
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
      linesHtml.push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round" />`);
      if (lastV != null) endLabels.push({ party: p, col, y: sy(lastV), val: lastV });
    }
  }

  endLabels.sort((a, b) => a.y - b.y);
  for (let i = 1; i < endLabels.length; i++) {
    if (endLabels[i].y - endLabels[i - 1].y < 14) endLabels[i].y = endLabels[i - 1].y + 14;
  }

  const yTicks = [0, 10, 20, 30, 40];
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map(f => {
    const t = tMin + f * (tMax - tMin);
    return { x: sx(t), label: new Date(t).toLocaleDateString('es-ES', { month: 'short', year: '2-digit' }) };
  });

  container.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolución del pronóstico electoral 2023–2025">
      ${yTicks.map(v => `
        <line x1="${m.l}" y1="${sy(v).toFixed(1)}" x2="${W - m.r}" y2="${sy(v).toFixed(1)}" class="grid-line" />
        <text x="${m.l - 8}" y="${(sy(v) + 4).toFixed(1)}" text-anchor="end" class="axis-tick">${v}%</text>
      `).join('')}
      ${xTicks.map(tk => `<text x="${tk.x.toFixed(1)}" y="${H - 8}" text-anchor="middle" class="axis-tick">${tk.label}</text>`).join('')}
      ${linesHtml.join('')}
      ${endLabels.map(lb => `<text x="${W - m.r + 8}" y="${(lb.y + 4).toFixed(1)}" class="series-end-label" fill="${lb.col}">${partyLabel(lb.party)} ${formatDec(lb.val, 1)}</text>`).join('')}
    </svg>
  `;
}

/* ============================================================================
 * 3. HISTOGRAMA MONTE CARLO DE BLOQUE (CON UMBRAL DE MAYORÍA 176)
 * ========================================================================== */

export function renderMCHistogram(container, blockHist, opts = {}) {
  const { title = 'Bloque PP + VOX', color = '#1b4d3e', majorityLine = 176 } = opts;
  const entries = Object.entries(blockHist?.bins || {})
    .map(([k, c]) => [Number(k), c])
    .sort((a, b) => a[0] - b[0]);

  if (!entries.length) {
    container.innerHTML = `<div class="mono-muted">Sin distribución disponible</div>`;
    return;
  }

  const W = 520, H = 168;
  const m = { t: 28, r: 16, b: 28, l: 16 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;

  const xMin = Math.min(entries[0][0], majorityLine - 26);
  const xMax = Math.max(entries[entries.length - 1][0] + 2, majorityLine + 26);
  const maxC = Math.max(...entries.map(e => e[1]));

  const sx = (v) => m.l + ((v - xMin) / Math.max(1, xMax - xMin)) * pw;
  const sy = (c) => m.t + ph - (c / Math.max(1, maxC)) * ph;

  const bw = Math.max(3, (2 / (xMax - xMin)) * pw - 1.5);
  const bars = entries.map(([bin, count]) => {
    const above = bin >= majorityLine;
    const fill = above ? color : 'rgba(26, 24, 22, 0.16)';
    return `<rect x="${sx(bin).toFixed(1)}" y="${sy(count).toFixed(1)}" width="${bw.toFixed(1)}" height="${(m.t + ph - sy(count)).toFixed(1)}" fill="${fill}" rx="1.5"><title>${title}: ${bin}–${bin + 1} escaños (${count} sim.)</title></rect>`;
  }).join('');

  const xMaj = sx(majorityLine);
  const xMajLabel = Math.max(m.l + 42, Math.min(W - m.r - 42, xMaj));
  const ticks = [xMin, Math.round((xMin + xMax) / 2), xMax];

  container.innerHTML = `
    <div class="mc-hist-head">
      <span>${title}</span>
      <span class="mono-muted">Mediana ${blockHist.p50} · IC 90 %: ${blockHist.p5}–${blockHist.p95}</span>
    </div>
    <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Distribución Monte Carlo ${title}">
      <line x1="${m.l}" y1="${m.t + ph}" x2="${W - m.r}" y2="${m.t + ph}" class="axis-baseline" />
      ${bars}
      <line x1="${xMaj.toFixed(1)}" y1="${m.t - 6}" x2="${xMaj.toFixed(1)}" y2="${m.t + ph}" stroke="#1a1816" stroke-width="1.4" stroke-dasharray="3 2" />
      <text x="${xMajLabel.toFixed(1)}" y="${m.t - 11}" text-anchor="middle" class="axis-note">176 mayoría</text>
      ${ticks.map(v => `<text x="${sx(v).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="axis-tick">${Math.round(v)}</text>`).join('')}
    </svg>
  `;
}

/* ============================================================================
 * 4. EXPLICABILIDAD DIRECCIONAL (SHAP · VARIABLES SOCIOECONÓMICAS INE)
 * ========================================================================== */

export function renderShapChart(container, items, partyCode) {
  if (!items || !items.length) {
    container.innerHTML = `<div class="mono-muted">Sin atribuciones disponibles para ${partyLabel(partyCode)}</div>`;
    return;
  }

  const maxAbs = Math.max(1.0, ...items.map(x => Math.abs(x.directional_pp)));

  const rows = items.map(it => {
    const dir = it.directional_pp;
    const isPos = dir >= 0;
    const pctW = Math.min(100, (Math.abs(dir) / maxAbs) * 100);
    const col = isPos ? '#1b4d3e' : '#a63232';
    return `
      <div class="shap-row" title="${it.label}: |SHAP| medio ${formatDec(it.importance_pp, 2)} pp · p75 vs p25 = ${dir > 0 ? '+' : ''}${formatDec(dir, 2)} pp">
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
      <span class="legend-chip"><i style="background:#1b4d3e"></i>Impulsa voto al subir la variable</span>
      <span class="legend-chip"><i style="background:#a63232"></i>Reduce voto al subir la variable</span>
    </div>
    <div class="shap-list">${rows}</div>
  `;
}
