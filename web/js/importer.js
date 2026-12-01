/**
 * ESCRUTINIO · Importador de datasets CSV/JSON y generador de informes técnicos (MD, CSV, JSON)
 * Permite cargar recuentos electorales propios (mesas, municipios o circunscripciones)
 * con autodetección de delimitador (, o ;), limpieza de BOM/comillas y validación instantánea.
 */

import { formatDec, formatInt, formatPct } from './constants.js';

/**
 * Parsea un archivo CSV robusto (soporta coma, punto y coma o tabulador, comillas y UTF-8 BOM).
 */
export function parseCSV(text) {
  const clean = text.replace(/^\uFEFF/, '').trim();
  if (!clean) return { headers: [], rows: [], delimiter: ',' };

  const firstLine = clean.split(/\r?\n/)[0] || '';
  const semiCount = (firstLine.match(/;/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const delimiter = tabCount > Math.max(semiCount, commaCount)
    ? '\t'
    : (semiCount > commaCount ? ';' : ',');

  const lines = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some(c => c !== '')) lines.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some(c => c !== '')) lines.push(row);

  if (lines.length < 2) return { headers: lines[0] || [], rows: [], delimiter };
  const headers = lines[0];
  const rows = lines.slice(1).map(cols => {
    const obj = {};
    for (let i = 0; i < headers.length; i++) obj[headers[i]] = cols[i] ?? '';
    return obj;
  });
  return { headers, rows, delimiter };
}

function parseLocaleNum(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (val == null) return 0;
  let s = String(val).trim().replace(/\s/g, '');
  if (!s) return 0;
  // Si formato europeo "12.345,67" o "12.345"
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/^\d+,\d+$/.test(s)) {
    s = s.replace(',', '.');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Detecta automáticamente columnas estructurales (unidad, grupo, censo, votantes, válidos, nulos, blancos)
 * y columnas de partidos numéricas.
 */
export function autoMapElectoralCSV(headers, rows) {
  const norm = (h) => h.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const findCol = (patterns) => headers.find(h => patterns.some(rx => rx.test(norm(h)))) || null;

  const colName = findCol([/^(nombre|municipio|mesa|seccion|provincia|unidad|distrito|name|id|unit)$/]);
  const colGroup = findCol([/^(provincia|distrito|region|ccaa|grupo|group|prov|dist)$/]);
  const colCenso = findCol([/^(censo|electores|registered|census|inscritos|c23)$/]);
  const colVot = findCol([/^(votantes|votos_totales|total_votos|turnout_votes|voters|vot|vot23)$/]);
  const colVal = findCol([/^(validos|votos_validos|valid|val|val23)$/]);
  const colNul = findCol([/^(nulos|votos_nulos|null|nul|invalid)$/]);
  const colBl = findCol([/^(blancos|votos_blancos|blank|bl)$/]);
  const colSeats = findCol([/^(escanos|seats|magnitud|diputados)$/]);

  const reserved = new Set([colName, colGroup, colCenso, colVot, colVal, colNul, colBl, colSeats].filter(Boolean));
  const sample = rows.slice(0, Math.min(25, rows.length));

  const partyCols = headers.filter(h => {
    if (reserved.has(h)) return false;
    if (/^(cod|code|id|lat|lon|lng|fecha|date|renta|edad|gini|pop|poblacion)/i.test(norm(h))) return false;
    let numericHits = 0;
    let positiveHits = 0;
    for (const r of sample) {
      const raw = String(r[h] ?? '').trim();
      if (raw === '') continue;
      const n = parseLocaleNum(raw);
      if (Number.isFinite(n) && /^[\d.,\s-]+$/.test(raw)) {
        numericHits++;
        if (n >= 0) positiveHits++;
      }
    }
    return numericHits >= Math.max(1, sample.length * 0.6) && positiveHits > 0;
  });

  return {
    colName: colName || headers[0],
    colGroup: colGroup && colGroup !== colName ? colGroup : null,
    colCenso,
    colVot,
    colVal,
    colNul,
    colBl,
    colSeats,
    partyCols
  };
}

/**
 * Convierte filas CSV + mapeo en un dataset estructurado listo para Auditoría Forense e Ingeniería Electoral.
 */
export function buildCustomDataset(filename, rows, mapping) {
  const { colName, colGroup, colCenso, colVot, colVal, colNul, colBl, colSeats, partyCols } = mapping;
  const units = [];
  const partyTotals = {};

  for (let idx = 0; idx < rows.length; idx++) {
    const r = rows[idx];
    const name = String(r[colName] ?? `Unidad ${idx + 1}`).trim() || `Unidad ${idx + 1}`;
    const group = colGroup ? (String(r[colGroup] ?? '').trim() || 'General') : 'General';
    const partyVotes = {};
    let sumParties = 0;
    let winnerParty = '—';
    let winnerVotes = -1;

    for (const p of partyCols) {
      const v = Math.max(0, Math.round(parseLocaleNum(r[p])));
      partyVotes[p] = v;
      sumParties += v;
      partyTotals[p] = (partyTotals[p] || 0) + v;
      if (v > winnerVotes) {
        winnerVotes = v;
        winnerParty = p;
      }
    }

    const bl = colBl ? Math.max(0, Math.round(parseLocaleNum(r[colBl]))) : 0;
    const nul = colNul ? Math.max(0, Math.round(parseLocaleNum(r[colNul]))) : 0;
    const val = colVal ? Math.max(sumParties, Math.round(parseLocaleNum(r[colVal]))) : (sumParties + bl);
    const vot = colVot ? Math.max(val, Math.round(parseLocaleNum(r[colVot]))) : (val + nul);
    const censo = colCenso ? Math.max(vot, Math.round(parseLocaleNum(r[colCenso]))) : Math.round(vot / 0.72);
    const seats = colSeats ? Math.max(1, Math.round(parseLocaleNum(r[colSeats]))) : null;

    if (sumParties <= 0 && vot <= 0) continue;

    units.push({
      id: `custom-${idx + 1}`,
      name,
      group,
      censo,
      vot,
      val,
      bl,
      nul,
      seats,
      winnerParty,
      winnerVotes: Math.max(0, winnerVotes),
      partyVotes
    });
  }

  return {
    filename,
    uploadedAt: new Date().toISOString(),
    parties: partyCols,
    partyTotals,
    units
  };
}

/**
 * Genera una plantilla CSV real de ejemplo (las 52 provincias del 23-J) para descargar o cargar al instante.
 */
export function buildSampleCSVFromProvinces(provinces, election23J) {
  const parties = ['PP', 'PSOE', 'VOX', 'SUMAR', 'ERC', 'JUNTS', 'BILDU', 'PNV', 'BNG', 'CC', 'UPN'];
  const header = ['provincia', 'ccaa', 'escanos', 'censo', 'votantes', 'validos', 'blancos', 'nulos', ...parties];
  const lines = [header.join(';')];
  for (const p of provinces) {
    const e = election23J[p.code];
    if (!e) continue;
    const row = [
      p.name,
      p.ccaa,
      p.seats,
      e.censo,
      e.vot,
      e.val,
      e.bl || 0,
      e.nul || 0,
      ...parties.map(k => e.v?.[k] || 0)
    ];
    lines.push(row.join(';'));
  }
  return lines.join('\n');
}

/* ============================================================================
 * EXPORTACIÓN DE INFORMES TÉCNICOS (MARKDOWN, CSV, JSON)
 * ========================================================================== */

export function downloadTextFile(filename, content, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Genera un informe técnico completo en Markdown con los resultados activos de todos los módulos.
 */
export function generateMarkdownReport(ctx) {
  const now = new Date().toLocaleString('es-ES', { dateStyle: 'long', timeStyle: 'short' });
  const lines = [
    `# ESCRUTINIO · Informe técnico de análisis electoral`,
    ``,
    `- **Fecha de generación:** ${now}`,
    `- **Elección de referencia:** ${ctx.electionLabel}`,
    `- **Fuentes oficiales:** Ministerio del Interior (Infoelectoral 2011–2023) · INE ADRH 2024 · Geoportal Ayuntamiento de València`,
    ``
  ];

  if (ctx.engResult) {
    const r = ctx.engResult;
    const idx = r.indices;
    lines.push(
      `## 1. Ingeniería electoral y sistema de partidos`,
      ``,
      `- **Configuración:** Fórmula \`${r.config.method}\` · Circunscripción \`${r.config.districtMode}\` · Barrera \`${r.config.threshold}%\` · Escaños \`${idx.totalSeats}\``,
      `- **Participación nacional:** ${formatPct(r.turnout, 2)} (${formatInt(r.totalVoters)} votantes / ${formatInt(r.totalCenso)} censo)`,
      `- **Índice de Gallagher (LSq):** ${formatDec(idx.gallagher, 2)}`,
      `- **Índice de Loosemore-Hanby:** ${formatDec(idx.loosemoreHanby, 2)}`,
      `- **Número Efectivo de Partidos (Laakso-Taagepera):** ${formatDec(idx.enpVotes, 2)} electoral / ${formatDec(idx.enpSeats, 2)} parlamentario`,
      `- **Malapportionment (Samuels & Snyder):** ${formatDec(idx.malapportionment, 2)} %`,
      `- **Votos sin representación parlamentaria:** ${formatPct(idx.wastedPct, 2)}`,
      ``,
      `| Partido | Votos | % Voto | Escaños | % Escaños | Sesgo (pp) |`,
      `|---|---:|---:|---:|---:|---:|`
    );
    const sorted = Object.entries(r.seats).sort((a, b) => b[1] - a[1]);
    for (const [p, s] of sorted) {
      const v = r.votes[p] || 0;
      const vp = r.totalValid > 0 ? (v / r.totalValid) * 100 : 0;
      const sp = (s / idx.totalSeats) * 100;
      lines.push(`| ${p} | ${formatInt(v)} | ${formatDec(vp, 2)}% | ${s} | ${formatDec(sp, 2)}% | ${(sp - vp >= 0 ? '+' : '') + formatDec(sp - vp, 2)} |`);
    }
    lines.push(``);
  }

  if (ctx.powerResult) {
    lines.push(
      `## 2. Poder de coalición (Banzhaf & Shapley-Shubik)`,
      ``,
      `- **Mayoría absoluta requerida:** ${ctx.powerResult.quota} escaños`,
      `- **Coaliciones mínimas ganadoras (MWC) detectadas:** ${ctx.powerResult.mwcs.length}`,
      ``,
      `| Partido | Escaños | Banzhaf (%) | Shapley-Shubik (%) |`,
      `|---|---:|---:|---:|`
    );
    for (const p of ctx.powerResult.parties) {
      lines.push(`| ${p.code} | ${p.seats} | ${formatDec(p.banzhaf, 2)}% | ${formatDec(p.shapley, 2)}% |`);
    }
    lines.push(``);
  }

  if (ctx.mcResult) {
    const pr = ctx.mcResult.probabilities;
    lines.push(
      `## 3. Pronóstico probabilístico Monte Carlo (${formatInt(ctx.mcResult.iterations)} simulaciones)`,
      ``,
      `- **Probabilidad mayoría PP + VOX (≥176):** ${formatPct(pr.ppVox, 1)}`,
      `- **Probabilidad mayoría bloque plurinacional sin Junts (≥176):** ${formatPct(pr.pluriNoJunts, 1)}`,
      `- **Probabilidad bloque plurinacional con Junts (≥176):** ${formatPct(pr.pluriWithJunts, 1)}`,
      `- **Probabilidad PP primera fuerza:** ${formatPct(pr.ppFirst, 1)}`,
      ``,
      `| Partido | % Encuestas | Media escaños | Mediana | IC 90% |`,
      `|---|---:|---:|---:|---:|`
    );
    for (const s of ctx.mcResult.partySummaries.filter(x => x.mean >= 0.3 || x.voteMean >= 1)) {
      lines.push(`| ${s.party} | ${formatDec(s.voteMean, 1)}% | ${formatDec(s.mean, 1)} | ${s.p50} | ${s.p5}–${s.p95} |`);
    }
    lines.push(``);
  }

  if (ctx.forensicResult) {
    const f = ctx.forensicResult;
    lines.push(
      `## 4. Auditoría forense electoral (${f.datasetLabel})`,
      ``,
      `- **Unidades auditadas:** ${formatInt(f.klimek.n)}`,
      `- **Benford 2.º dígito (2BL · ${f.party}):** n = ${formatInt(f.benford.n)} · χ² = ${formatDec(f.benford.chi2, 2)} · p-valor = ${formatDec(f.benford.pValue, 4)} · Media 2.º dígito = ${formatDec(f.benford.meanDigit, 3)} (teórica 4,187)`,
      `- **Correlación Klimek participación vs. ganador (r):** ${formatDec(f.klimek.corrTurnoutWinner, 3)}`,
      `- **Unidades en esquina crítica Klimek (>90% part. y >75% ganador):** ${f.klimek.stats.klimekFlagged} (${formatPct(f.klimek.stats.klimekPct, 2)})`,
      `- **Unidades atípicas (Z compuesto ≥ 3,0):** ${f.klimek.stats.highZCount}`,
      ``
    );
  }

  lines.push(`---`, `*Generado con ESCRUTINIO · Software de inteligencia electoral para España.*`);
  return lines.join('\n');
}
