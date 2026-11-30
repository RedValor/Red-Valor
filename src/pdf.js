'use strict';
const path = require('path');
const PDFDocument = require('pdfkit');
const { fmtMoney, fmtCuotas, fmtFechaCorta, fmtFechaLarga } = require('./util');

const LOGO = path.join(__dirname, '..', 'public', 'logo.jpg');
const NAVY = '#0d2b52';
const NAVY2 = '#17457e';
const GRAY = '#5a6572';

function makeDoc() {
  return new PDFDocument({ size: 'LETTER', margin: 48 });
}
function toBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}
function header(doc, titulo) {
  const w = doc.page.width;
  doc.save();
  doc.rect(0, 0, w, 86).fill(NAVY);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(17)
    .text('RED VALOR S.A. DE C.V.', 48, 22, { width: w - 220 });
  doc.font('Helvetica').fontSize(11).fillColor('#cfe0f4')
    .text(titulo, 48, 48, { width: w - 220 });
  try { doc.image(LOGO, w - 150, 10, { height: 66 }); } catch { /* sin logo */ }
  doc.restore();
  doc.y = 108;
  doc.fillColor('#111');
}
function seccion(doc, titulo) {
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(12.5).fillColor(NAVY).text(titulo);
  doc.moveTo(48, doc.y + 2).lineTo(doc.page.width - 48, doc.y + 2).strokeColor(NAVY2).lineWidth(1).stroke();
  doc.moveDown(0.35);
  doc.fillColor('#111').font('Helvetica').fontSize(11);
}
function fila(doc, izquierda, derecha) {
  const y = doc.y;
  doc.font('Helvetica').fontSize(11).fillColor('#111')
    .text(izquierda, 48, y, { width: doc.page.width - 220 });
  const h = doc.heightOfString(izquierda, { width: doc.page.width - 220 });
  doc.font('Helvetica-Bold').text(derecha, doc.page.width - 168, y, { width: 120, align: 'right' });
  doc.y = y + Math.max(h, 14) + 3;
}
function nota(doc, texto) {
  doc.font('Helvetica').fontSize(10.5).fillColor(GRAY).text(texto, 48, doc.y, { width: doc.page.width - 96 });
  doc.fillColor('#111');
}

// ---------------- Recibo de pago (sin cartera) ----------------
function reciboPDF({ clientName, fechaPago, montoCents, pagosLleva, pagosRestan }) {
  const doc = makeDoc();
  header(doc, 'Recibo de pago');
  doc.font('Helvetica').fontSize(12).fillColor(GRAY).text('Nombre');
  doc.font('Helvetica-Bold').fontSize(16).fillColor('#111').text(clientName);
  doc.moveDown(0.8);
  doc.font('Helvetica').fontSize(12).fillColor(GRAY).text('Fecha del pago');
  doc.font('Helvetica-Bold').fontSize(14).fillColor('#111').text(fmtFechaLarga(fechaPago));
  doc.moveDown(0.8);
  doc.font('Helvetica').fontSize(12).fillColor(GRAY).text('Monto del pago');
  doc.font('Helvetica-Bold').fontSize(26).fillColor(NAVY).text(fmtMoney(montoCents));
  doc.fillColor('#111');
  doc.moveDown(0.8);
  fila(doc, 'Pagos que lleva', String(pagosLleva));
  fila(doc, 'Pagos que le restan', fmtCuotas(pagosRestan));
  doc.moveDown(1.2);
  nota(doc, 'Gracias por su pago. Este recibo confirma el pago registrado en Red Valor S.A. de C.V.');
  return toBuffer(doc);
}

// ---------------- Corte del día ----------------
function cortePDF({ portfolioName, dayKey, stats }) {
  const doc = makeDoc();
  header(doc, 'Corte del día');
  doc.font('Helvetica-Bold').fontSize(14).text(`Cartera: ${portfolioName}`);
  doc.font('Helvetica').fontSize(12).fillColor(GRAY)
    .text(`Fecha del corte: ${fmtFechaLarga(dayKey)} (${dayKey})`);
  doc.fillColor('#111');

  seccion(doc, `Pagos recibidos (${stats.pagos.length})`);
  if (!stats.pagos.length) nota(doc, 'Sin pagos registrados.');
  for (const p of stats.pagos) fila(doc, p.client_name, fmtMoney(p.amount_cents));
  fila(doc, 'Total recaudado', fmtMoney(stats.recaudado));

  seccion(doc, `No dieron pago (${stats.marcas.length})`);
  if (!stats.marcas.length) nota(doc, 'Ninguno.');
  for (const m of stats.marcas) {
    fila(doc, m.client_name, m.reason === 'sin_pago' ? 'No dio pago' : 'Desembolsó de nuevo');
  }

  seccion(doc, `Desembolsos (${stats.desembolsos.length})`);
  if (!stats.desembolsos.length) nota(doc, 'Sin desembolsos.');
  for (const d of stats.desembolsos) {
    doc.font('Helvetica-Bold').fontSize(11).text(d.client_name);
    doc.font('Helvetica').fontSize(11)
      .text(`Monto desembolsado: ${fmtMoney(d.monto_cents)}   ·   Saldo total del nuevo crédito: ${fmtMoney(d.saldo_cents)}   ·   Pagos: ${fmtCuotas(d.cuotas)}   ·   Cuota: ${fmtMoney(d.cuota_cents)}   ·   Fecha de desembolso: ${fmtFechaCorta(d.fecha_desembolso)}`);
    doc.moveDown(0.3);
  }
  if (stats.desembolsos.length) fila(doc, 'Total desembolsado', fmtMoney(stats.desembolsado));

  seccion(doc, 'Totales del día');
  fila(doc, 'Total recaudado', fmtMoney(stats.recaudado));
  fila(doc, 'Total desembolsado', fmtMoney(stats.desembolsado));
  doc.moveDown(0.3);
  doc.font('Helvetica-Bold').fontSize(11.5).fillColor(NAVY)
    .text(`Sin registrar (${stats.sinRegistrar.length})`);
  doc.fillColor('#111').font('Helvetica').fontSize(11);
  if (!stats.sinRegistrar.length) nota(doc, 'Ninguno.');
  for (const c of stats.sinRegistrar) doc.text(`• ${c.name}`);
  if (stats.terminadosHoy.length) {
    doc.moveDown(0.3);
    doc.font('Helvetica-Bold').fontSize(11.5).fillColor(NAVY).text('Terminaron de pagar hoy');
    doc.fillColor('#111').font('Helvetica').fontSize(11);
    for (const c of stats.terminadosHoy) doc.text(`• ${c.name}`);
  }
  return toBuffer(doc);
}

// ---------------- PDF de desembolsos ----------------
function desembolsosPDF({ portfolioName, dayKey, stats }) {
  const doc = makeDoc();
  header(doc, 'Desembolsos del día');
  doc.font('Helvetica-Bold').fontSize(14).text(`Cartera: ${portfolioName}`);
  doc.font('Helvetica').fontSize(12).fillColor(GRAY)
    .text(`Fecha: ${fmtFechaLarga(dayKey)} (${dayKey})`);
  doc.fillColor('#111');
  seccion(doc, `Personas que desembolsaron (${stats.desembolsos.length})`);
  for (const d of stats.desembolsos) {
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#111').text(d.client_name);
    doc.font('Helvetica').fontSize(11)
      .text(`Monto desembolsado: ${fmtMoney(d.monto_cents)}`)
      .text(`Nuevo crédito — Saldo total: ${fmtMoney(d.saldo_cents)} · Número de pagos: ${fmtCuotas(d.cuotas)} · Cuota: ${fmtMoney(d.cuota_cents)} · Fecha de desembolso: ${fmtFechaCorta(d.fecha_desembolso)}`);
    doc.moveDown(0.5);
  }
  doc.moveDown(0.4);
  fila(doc, 'Total desembolsado del día', fmtMoney(stats.desembolsado));
  return toBuffer(doc);
}

// ---------------- Resumen del día ----------------
function resumenPDF({ portfolioName, dayKey, stats }) {
  const doc = makeDoc();
  header(doc, 'Resumen del día');
  doc.font('Helvetica-Bold').fontSize(14).text(`Cartera: ${portfolioName}`);
  doc.font('Helvetica').fontSize(12).fillColor(GRAY)
    .text(`Fecha: ${fmtFechaLarga(dayKey)} (${dayKey})`);
  doc.fillColor('#111');
  doc.moveDown(0.4);
  fila(doc, 'Se esperaba cobrar hoy', fmtMoney(stats.esperado));
  fila(doc, 'Recaudado hasta el momento', fmtMoney(stats.recaudado));
  fila(doc, 'Falta por cobrar', fmtMoney(Math.max(0, stats.esperado - stats.recaudado)));
  fila(doc, 'Avance', `${stats.pctCobrado.toFixed(1)}%`);

  seccion(doc, `Ya pagaron (${stats.pagos.length})`);
  if (!stats.pagos.length) nota(doc, 'Ninguno todavía.');
  for (const p of stats.pagos) fila(doc, p.client_name, fmtMoney(p.amount_cents));

  seccion(doc, `Faltan por pagar (${stats.sinRegistrar.length})`);
  if (!stats.sinRegistrar.length) nota(doc, 'Ninguno.');
  for (const c of stats.sinRegistrar) fila(doc, c.name, fmtMoney(c.cuota_cents));

  seccion(doc, `No dieron pago (${stats.marcas.length})`);
  if (!stats.marcas.length) nota(doc, 'Ninguno.');
  for (const m of stats.marcas) {
    fila(doc, m.client_name, m.reason === 'sin_pago' ? 'No dio pago' : 'Desembolsó de nuevo');
  }

  seccion(doc, `Desembolsaron hoy (${stats.desembolsos.length})`);
  if (!stats.desembolsos.length) nota(doc, 'Ninguno.');
  for (const d of stats.desembolsos) fila(doc, d.client_name, fmtMoney(d.monto_cents));
  return toBuffer(doc);
}

module.exports = { reciboPDF, cortePDF, desembolsosPDF, resumenPDF };
