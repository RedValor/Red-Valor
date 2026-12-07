'use strict';

// ---------- Dinero ----------
function fmtMoney(cents) {
  const v = (Number(cents) || 0) / 100;
  return '$' + v.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function parsePesosToCents(str) {
  if (str === null || str === undefined) return null;
  const s = String(str).replace(/[$,\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100);
}
// Cuotas pueden ser decimales (pagos incompletos): 1.7037, 6.55556...
function fmtCuotas(n) {
  const v = Number(n) || 0;
  if (Number.isInteger(v)) return String(v);
  return String(parseFloat(v.toFixed(5)));
}

// ---------- Fechas ----------
const TZ = 'America/Chihuahua';
function todayKey(date = new Date()) {
  // YYYY-MM-DD en la zona horaria de Chihuahua
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const p = {};
  for (const part of parts) p[part.type] = part.value;
  return `${p.year}-${p.month}-${p.day}`;
}
function fmtFechaCorta(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
}
function fmtFechaLarga(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(dt);
}

function fmtHora(tsUtc) {
  // Hora local (Chihuahua) de una marca guardada en UTC ('YYYY-MM-DD HH:MM:SS').
  if (!tsUtc) return '';
  const d = new Date(String(tsUtc).replace(' ', 'T') + 'Z');
  if (isNaN(d)) return '';
  return new Intl.DateTimeFormat('es-MX', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(d);
}
function fmtFechaHora(tsUtc) {
  // Fecha y hora local (Chihuahua) de una marca guardada en UTC.
  if (!tsUtc) return '';
  const d = new Date(String(tsUtc).replace(' ', 'T') + 'Z');
  if (isNaN(d)) return '';
  const fecha = new Intl.DateTimeFormat('es-MX', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
  const hora = new Intl.DateTimeFormat('es-MX', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  return `${fecha} ${hora}`;
}

// ---------- Semanas (lunes a domingo) ----------
function parseKey(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
}
function keyFromDate(dt) {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
function addDaysKey(ymd, n) {
  const dt = parseKey(ymd);
  dt.setUTCDate(dt.getUTCDate() + n);
  return keyFromDate(dt);
}
function weekStartKey(ymd) {
  const dt = parseKey(ymd);
  const offset = (dt.getUTCDay() + 6) % 7; // lunes = 0
  dt.setUTCDate(dt.getUTCDate() - offset);
  return keyFromDate(dt);
}
function weekEndKey(ymd) {
  return addDaysKey(weekStartKey(ymd), 6);
}

// ---------- Texto ----------
// Normaliza un nombre para comparar y buscar: minúsculas, sin acentos y
// con los espacios colapsados. Sirve para que «María López» y «maria
// lopez» se encuentren como la misma persona en el buscador de
// renovaciones y en el aviso de posible registro doble.
function normalizarTexto(s) {
  return String(s === null || s === undefined ? '' : s)
    .toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ').trim();
}

// ---------- HTML ----------
function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function waLink(phone, text) {
  const t = encodeURIComponent(text);
  const p = String(phone || '').replace(/\D/g, '');
  if (p) {
    const full = p.length === 10 ? '52' + p : p;
    return `https://wa.me/${full}?text=${t}`;
  }
  return `https://wa.me/?text=${t}`;
}

// Regla de crédito nuevo: interés fijo 44%, 8 cuotas.
function creditoDesdeMonto(montoCents) {
  const saldo = Math.round(montoCents * 1.44);
  const cuota = Math.round(saldo / 8);
  return { saldoCents: saldo, cuotaCents: cuota, cuotas: 8 };
}

// Los desembolsos son cantidades cerradas SIEMPRE (Víctor, 2026-12-04
// y reafirmado 2026-12-06: «aquí no damos centavos»): todo monto
// otorgado se redondea al peso entero más cercano, traiga los centavos
// que traiga (antes solo se ajustaba si quedaba a 1 centavo, p. ej.
// $2,999.99 → $3,000 del redesembolso de Cynthia Mendez, y un total de
// $33,499.97 en desembolsos del día demostró que no bastaba).
function ajustarMontoCerrado(cents) {
  return Math.round(cents / 100) * 100;
}

// Forma de pago de un cobro: «efectivo» o «transferencia». Los pagos
// registrados antes de que existiera el dato (NULL) se tratan como efectivo.
function metodoPagoLabel(m) {
  return m === 'transferencia' ? 'Transferencia' : 'Efectivo';
}

module.exports = { fmtMoney, parsePesosToCents, fmtCuotas, todayKey, fmtFechaCorta, fmtFechaLarga, fmtHora, fmtFechaHora, addDaysKey, weekStartKey, weekEndKey, esc, waLink, creditoDesdeMonto, ajustarMontoCerrado, metodoPagoLabel, normalizarTexto };
