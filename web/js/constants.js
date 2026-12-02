/**
 * ESCRUTINIO · Constantes electorales, metadatos de partidos y configuración institucional
 * Colores calibrados para legibilidad cartográfica y contraste sobre fondo claro.
 */

export const PARTIES = {
  PP:      { name: 'PP',            full: 'Partido Popular',                   color: '#3b8eea', lr: 7.4, terr: 2.3, block: 'derecha' },
  PSOE:    { name: 'PSOE',          full: 'Partido Socialista Obrero Español', color: '#e0484d', lr: 3.8, terr: 4.9, block: 'izquierda' },
  VOX:     { name: 'VOX',           full: 'Vox',                               color: '#6cb83e', lr: 9.2, terr: 1.0, block: 'derecha' },
  FA:      { name: 'Frente Amplio', full: 'Frente Amplio',                     color: '#e04684', lr: 2.1, terr: 6.5, block: 'izquierda' },
  COMPROMIS:{ name: 'Compromís',    full: 'Compromís-EUPV-Podem',              color: '#f08c24', lr: 2.4, terr: 7.4, block: 'izquierda' },
  ADELANTE:{ name: 'Adelante',      full: 'Adelante Andalucía',                color: '#2fb878', lr: 1.9, terr: 7.2, block: 'izquierda' },
  SUMAR:   { name: 'Sumar / FA',    full: 'Movimiento Sumar / Frente Amplio',  color: '#e04684', lr: 2.2, terr: 6.4, block: 'izquierda' },
  PODEMOS: { name: 'Podemos',       full: 'Podemos',                           color: '#9a6be0', lr: 1.8, terr: 6.8, block: 'izquierda' },
  UP:      { name: 'Unidas Podemos',full: 'Unidas Podemos',                    color: '#9a6be0', lr: 2.0, terr: 6.7, block: 'izquierda' },
  CS:      { name: 'Ciudadanos',    full: 'Ciudadanos',                        color: '#eb8234', lr: 6.3, terr: 2.4, block: 'derecha' },
  MP:      { name: 'Más País',      full: 'Más País / Compromís',              color: '#2db39e', lr: 2.6, terr: 6.3, block: 'izquierda' },
  SALF:    { name: 'SALF',          full: 'Se Acabó La Fiesta',                color: '#b88d5c', lr: 8.6, terr: 1.8, block: 'derecha' },
  ERC:     { name: 'ERC',           full: 'Esquerra Republicana de Catalunya', color: '#eab22c', lr: 2.6, terr: 9.2, block: 'plurinacional' },
  JUNTS:   { name: 'Junts',         full: 'Junts per Catalunya',               color: '#26b5c2', lr: 6.4, terr: 9.4, block: 'plurinacional' },
  BILDU:   { name: 'EH Bildu',      full: 'Euskal Herria Bildu',               color: '#7cc43b', lr: 1.9, terr: 9.3, block: 'plurinacional' },
  PNV:     { name: 'EAJ-PNV',       full: 'Partido Nacionalista Vasco',        color: '#3aa860', lr: 6.1, terr: 8.1, block: 'plurinacional' },
  BNG:     { name: 'BNG',           full: 'Bloque Nacionalista Galego',        color: '#63a4d8', lr: 2.4, terr: 8.4, block: 'plurinacional' },
  CC:      { name: 'CC',            full: 'Coalición Canaria',                 color: '#d6b136', lr: 6.0, terr: 6.5, block: 'regional' },
  UPN:     { name: 'UPN',           full: 'Unión del Pueblo Navarro',          color: '#4a78c2', lr: 7.5, terr: 3.1, block: 'derecha' },
  CUP:     { name: 'CUP',           full: 'Candidatura d\'Unitat Popular',     color: '#d4bd32', lr: 1.3, terr: 9.6, block: 'plurinacional' },
  TE:      { name: 'Teruel Existe', full: 'Teruel Existe',                     color: '#5fa374', lr: 4.8, terr: 6.0, block: 'regional' },
  PRC:     { name: 'PRC',           full: 'Partido Regionalista de Cantabria', color: '#9cb848', lr: 5.5, terr: 5.8, block: 'regional' },
  'NA+':   { name: 'NA+',           full: 'Navarra Suma',                      color: '#4a78c2', lr: 7.5, terr: 2.8, block: 'derecha' },
  IU:      { name: 'IU',            full: 'Izquierda Unida',                   color: '#c94954', lr: 1.9, terr: 6.1, block: 'izquierda' },
  UPYD:    { name: 'UPyD',          full: 'Unión Progreso y Democracia',       color: '#d44d92', lr: 5.4, terr: 2.2, block: 'centro' },
  CIU:     { name: 'CiU',           full: 'Convergència i Unió',               color: '#3a84b0', lr: 6.5, terr: 8.2, block: 'plurinacional' },
  CDC:     { name: 'CDC',           full: 'Convergència Democràtica',          color: '#3a84b0', lr: 6.5, terr: 8.8, block: 'plurinacional' },
  AHORA_REP:{ name: 'Ahora Rep.',   full: 'Ahora Repúblicas (ERC-Bildu-BNG)',  color: '#eab22c', lr: 2.2, terr: 9.2, block: 'plurinacional' },
  CEUS:    { name: 'CEUS',          full: 'Coalición por Europa Solidaria',    color: '#3aa860', lr: 6.0, terr: 7.5, block: 'plurinacional' },
  OTROS:   { name: 'Otros',         full: 'Otras candidaturas',                color: '#7c8594', lr: 5.0, terr: 5.0, block: 'otros' },
};

export const FALLBACK_PALETTE = [
  '#1b6ca8', '#c93338', '#5a9432', '#c22b66', '#6b3fa0',
  '#d49a1a', '#178a94', '#2c7a47', '#d96b1f', '#4c88b8', '#7c8594'
];

export function partyMeta(code) {
  if (PARTIES[code]) return PARTIES[code];
  // Deterministic color fallback for custom CSV parties
  let hash = 0;
  for (let i = 0; i < code.length; i++) hash = (hash * 31 + code.charCodeAt(i)) | 0;
  return {
    name: code,
    full: code,
    color: FALLBACK_PALETTE[Math.abs(hash) % FALLBACK_PALETTE.length],
    lr: 5.0,
    terr: 5.0,
    block: 'otros'
  };
}

export function partyColor(code) {
  return partyMeta(code).color;
}

export function partyLabel(code) {
  return partyMeta(code).name;
}

/**
 * Escaños asignados a cada provincia (23-J 2023 · art. 162 LOREG: 2 por provincia + 1 Ceuta/Melilla + 248 por población)
 * Total = 350 escaños.
 */
export const OFFICIAL_SEATS_2023 = {
  '01': 4, '02': 4, '03': 12, '04': 6, '05': 3, '06': 5, '07': 8, '08': 32,
  '09': 4, '10': 4, '11': 9, '12': 5, '13': 5, '14': 6, '15': 8, '16': 3,
  '17': 6, '18': 7, '19': 3, '20': 6, '21': 5, '22': 3, '23': 5, '24': 4,
  '25': 4, '26': 4, '27': 4, '28': 37, '29': 11, '30': 10, '31': 5, '32': 4,
  '33': 7, '34': 3, '35': 8, '36': 7, '37': 4, '38': 7, '39': 5, '40': 3,
  '41': 12, '42': 2, '43': 6, '44': 3, '45': 6, '46': 16, '47': 5, '48': 8,
  '49': 3, '50': 7, '51': 1, '52': 1
};

export const SOCIO_METRICS = {
  renta_hh: { label: 'Renta media por hogar', unit: '€',   fmt: v => formatInt(v) + ' €', short: 'Renta hogar (€)' },
  renta_pc: { label: 'Renta por persona',     unit: '€',   fmt: v => formatInt(v) + ' €', short: 'Renta/hab. (€)' },
  edad:     { label: 'Edad media',            unit: 'años',fmt: v => formatDec(v, 1) + ' años', short: 'Edad media' },
  pct_65:   { label: 'Población ≥ 65 años',   unit: '%',   fmt: v => formatDec(v, 1) + ' %', short: '% ≥ 65 años' },
  pct_ext:  { label: 'Población extranjera',  unit: '%',   fmt: v => formatDec(v, 1) + ' %', short: '% extranjera' },
  gini:     { label: 'Índice de Gini',        unit: 'pts', fmt: v => formatDec(v, 1), short: 'Gini' },
  dens:     { label: 'Densidad poblacional',  unit: 'hab/km²', fmt: v => formatInt(v) + ' hab/km²', short: 'Densidad' },
  pop:      { label: 'Población (INE 2024)',  unit: 'hab.',fmt: v => formatInt(v), short: 'Población' }
};

export const MAJOR_PARTIES_POLL = [
  'PP', 'PSOE', 'VOX', 'FA', 'COMPROMIS', 'ADELANTE', 'SUMAR', 'PODEMOS', 'SALF',
  'ERC', 'JUNTS', 'BILDU', 'PNV', 'BNG', 'CC', 'UPN'
];

export const REGIONAL_PARTIES = new Set(['ERC', 'JUNTS', 'BILDU', 'PNV', 'BNG', 'CC', 'UPN', 'COMPROMIS', 'ADELANTE', 'CUP', 'TE', 'PRC', 'NA+']);

export const CCAA_SHORT = {
  'Andalucía': 'Andalucía',
  'Aragón': 'Aragón',
  'Asturias, Principado de': 'Asturias',
  'Balears, Illes': 'Illes Balears',
  'Canarias': 'Canarias',
  'Cantabria': 'Cantabria',
  'Castilla y León': 'Castilla y León',
  'Castilla-La Mancha': 'Castilla-La Mancha',
  'Cataluña': 'Cataluña',
  'Ceuta': 'Ceuta',
  'Comunitat Valenciana': 'C. Valenciana',
  'Extremadura': 'Extremadura',
  'Galicia': 'Galicia',
  'Madrid, Comunidad de': 'Madrid',
  'Melilla': 'Melilla',
  'Murcia, Región de': 'Murcia',
  'Navarra, Comunidad Foral de': 'Navarra',
  'País Vasco (Euskadi)': 'Euskadi',
  'Rioja, La': 'La Rioja'
};

export function formatInt(n) {
  if (n == null || Number.isNaN(n)) return '—';
  return Math.round(n).toLocaleString('es-ES');
}

export function formatDec(n, digits = 2) {
  if (n == null || Number.isNaN(n)) return '—';
  return Number(n).toLocaleString('es-ES', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
}

export function formatPct(n, digits = 1) {
  if (n == null || Number.isNaN(n)) return '—';
  return formatDec(n, digits) + ' %';
}

export function formatSigned(n, digits = 1, suffix = ' pp') {
  if (n == null || Number.isNaN(n)) return '—';
  const sign = n > 0 ? '+' : '';
  return sign + formatDec(n, digits) + suffix;
}
