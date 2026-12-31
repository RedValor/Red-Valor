'use strict';
const path = require('path');
const PDFDocument = require('pdfkit');
const { fmtMoney, fmtCuotas, fmtFechaCorta, fmtFechaLarga, fmtFechaHora } = require('./util');

// Logo de los PDF (diseno estilo banco, Victor, 2026-12-28): el
// lockup horizontal de la app, monograma RV + «RED VALOR» a un costado,
// en azul marino sobre blanco. El QR apunta a la app.
const LOGO_NUEVO = path.join(__dirname, '..', 'public', 'logo-pdf-dorado.png');
const QR_APP = path.join(__dirname, '..', 'public', 'qr-app.png');
const NAVY = '#0d2b52';
const NAVY2 = '#17457e';
const GRAY = '#5a6572';

function makeDoc(opciones = {}) {
  return new PDFDocument({ size: 'LETTER', margin: 48, ...opciones });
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
function header(doc, titulo, subtitulo, pastilla) {
  const w = doc.page.width;
  doc.save();
  // Encabezado estilo banco (Victor, 2026-12-28): franja fina azul
  // arriba, titulo grande a la izquierda con su linea de acento y el
  // logo a la derecha, todo sobre blanco.
  doc.rect(0, 0, w, 7).fill(NAVY);
  try {
    const anchoLogo = Math.round(46 * (379 / 114));
    doc.image(LOGO_NUEVO, w - 48 - anchoLogo, 22, { height: 46 });
  } catch { /* sin logo */ }
  const dy = pastilla ? 20 : 0;
  if (pastilla) {
    doc.font('Helvetica-Bold').fontSize(8.5);
    const wP = doc.widthOfString(pastilla) + 20;
    doc.roundedRect(48, 20, wP, 16, 8).fill('#e3ecf7');
    doc.fillColor(NAVY).text(pastilla, 48, 24.5, { width: wP, align: 'center', lineBreak: false });
  }
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(23)
    .text(titulo, 48, 26 + dy, { width: w - 96 - 175, lineBreak: false });
  doc.roundedRect(48, 59 + dy, 44, 4.5, 2).fill(NAVY2);
  if (subtitulo) {
    doc.font('Helvetica').fontSize(11).fillColor(GRAY)
      .text(subtitulo, 48, 71 + dy, { width: w - 96 - 175, lineBreak: false });
  }
  doc.restore();
  doc.y = 104 + dy;
  doc.fillColor('#111');
}
function seccion(doc, titulo, color = NAVY) {
  // El título no debe quedar huérfano al pie de la página: si no caben el
  // título y al menos un renglón, la sección completa pasa a la siguiente.
  if (doc.y + 52 > doc.page.height - 48) doc.addPage();
  doc.x = 48;
  doc.moveDown(0.6);
  doc.font('Helvetica-Bold').fontSize(12.5).fillColor(color).text(titulo);
  doc.moveTo(48, doc.y + 2).lineTo(doc.page.width - 48, doc.y + 2).strokeColor(color).lineWidth(1).stroke();
  doc.moveDown(0.35);
  doc.fillColor('#111').font('Helvetica').fontSize(11);
  doc.x = 48;
}
// Naranja de los adelantos (el mismo tono de la app).
const NARANJA = '#d97a00';
function fila(doc, izquierda, derecha) {
  const anchoIzq = doc.page.width - 220;
  doc.font('Helvetica').fontSize(11);
  const hIzq = doc.heightOfString(izquierda, { width: anchoIzq });
  doc.font('Helvetica-Bold').fontSize(11);
  const hDer = doc.heightOfString(String(derecha), { width: 120 });
  const h = Math.max(hIzq, hDer, 14);
  // Salto de página ANTES de dibujar la fila, nunca a la mitad: si la fila
  // no cabe en lo que resta de la página, pasa entera a la siguiente. Sin
  // este control, PDFKit partía la fila (el nombre en una página y el
  // monto en la siguiente) y dejaba doc.y fuera de rango, de modo que
  // cada renglón siguiente consumía dos páginas (corte de 21 páginas).
  if (doc.y + h > doc.page.height - 48) doc.addPage();
  const y = doc.y;
  doc.font('Helvetica').fontSize(11).fillColor('#111')
    .text(izquierda, 48, y, { width: anchoIzq });
  doc.font('Helvetica-Bold').fillColor('#111')
    .text(derecha, doc.page.width - 168, y, { width: 120, align: 'right' });
  // La columna derecha se dibuja con x absoluta y PDFKit la deja puesta:
  // sin regresarla al margen, los textos siguientes nacían en una columna
  // angosta a la derecha de la página.
  doc.x = 48;
  doc.y = y + h + 3;
}
function nota(doc, texto) {
  doc.font('Helvetica').fontSize(10.5).fillColor(GRAY).text(texto, 48, doc.y, { width: doc.page.width - 96 });
  doc.fillColor('#111');
}
// Pie estilo banco (Victor, 2026-12-28): banda azul marino al pie con
// la marca, el lema «Trabajando juntos» y la sucursal.
function bandaPie(doc, izquierda, centro, derecha) {
  const w = doc.page.width;
  const h = doc.page.height;
  doc.save();
  // Sin margen inferior durante el pie: si no, PDFKit cree que el
  // texto se sale de la pagina y agrega paginas en blanco.
  const margenInf = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  doc.rect(0, h - 36, w, 36).fill(NAVY);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(10)
    .text(izquierda, 48, h - 23, { width: 230, lineBreak: false });
  doc.font('Helvetica').fontSize(10)
    .text(centro, 156, h - 23, { width: w - 312, align: 'center', lineBreak: false });
  doc.text(derecha, w - 278, h - 23, { width: 230, align: 'right', lineBreak: false });
  doc.page.margins.bottom = margenInf;
  doc.restore();
  doc.fillColor('#111');
}
function pie(doc) {
  bandaPie(doc, 'RED VALOR', 'Trabajando juntos', 'Sucursal Minatitlán');
}

// ---------------- Recibo de pago (sin cartera) ----------------
function reciboPDF({ clientName, fechaPago, montoCents, pagosLleva, pagosRestan, metodo }) {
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
  fila(doc, 'Pagos restantes', fmtCuotas(pagosRestan));
  fila(doc, 'Forma de pago', metodo === 'transferencia' ? 'Transferencia' : 'Efectivo');
  doc.moveDown(1.2);
  doc.font('Helvetica-Bold').fontSize(14).fillColor(NAVY).text('¡Muchas gracias por su pago!', 48, doc.y);
  doc.moveDown(0.3);
  nota(doc, 'Este recibo confirma el pago registrado en Red Valor S.A. de C.V.');
  pie(doc);
  return toBuffer(doc);
}

// ---------------- Corte del día ----------------
function cortePDF({ portfolioName, dayKey, stats }) {
  const doc = makeDoc();
  header(doc, 'Corte del día');
  doc.font('Helvetica-Bold').fontSize(14).text(`Cartera: ${portfolioName}`);
  doc.font('Helvetica').fontSize(12).fillColor(GRAY)
    .text(`Fecha del corte: ${fmtFechaLarga(dayKey)} (${dayKey})`);
  // Control de apertura y cierre de la caja (Víctor, 2026-12-02): a qué
  // hora se abrió el día y a qué hora se cerró, y quién hizo cada cosa.
  // Sin apertura registrada (días anteriores a esta función) se dice
  // «sin registro»; sin cierre, «sin cierre».
  const aperturaTxt = stats.apertura
    ? `${fmtFechaHora(stats.apertura.opened_at)}${stats.apertura.usuario ? ` · ${stats.apertura.usuario}` : ''}`
    : 'sin registro';
  const cierreTxt = stats.cierre
    ? `${fmtFechaHora(stats.cierre.closed_at)}${stats.cierre.usuario ? ` · ${stats.cierre.usuario}` : ''}`
    : 'sin cierre';
  doc.font('Helvetica').fontSize(12).fillColor(GRAY)
    .text(`Apertura: ${aperturaTxt}   ·   Cierre: ${cierreTxt}`);
  doc.fillColor('#111');

  // Resumen del corte (Víctor, 2026-12-06): la cuenta del día en
  // palabras sencillas — lo que se esperaba cobrar, lo que no entró
  // (no pagos, cuentas condonadas por su cuota, adelantos), lo que
  // falta por registrar, las cuotas cobradas por adelantado si las
  // hubo, y el resultado: exactamente lo que se cobró.
  seccion(doc, 'Resumen del corte');
  fila(doc, 'Se esperaba cobrar', fmtMoney(stats.esperadoBruto || 0));
  fila(doc, 'No dieron pago', '-' + fmtMoney(stats.moraCents || 0));
  fila(doc, 'Cuentas condonadas', '-' + fmtMoney(stats.ajusteCondonaciones || 0));
  fila(doc, 'Adelantos (ya pagados antes)', '-' + fmtMoney(stats.adelantosCents || 0));
  if (stats.sinRegistrarCents) fila(doc, 'Falta por registrar', '-' + fmtMoney(stats.sinRegistrarCents));
  fila(doc, 'Se cobró', fmtMoney(stats.recaudado));

  seccion(doc, `Pagos recibidos (${stats.pagos.length})`);
  if (!stats.pagos.length) nota(doc, 'Sin pagos registrados.');
  for (const p of stats.pagos) fila(doc, p.client_cuota != null ? `${p.client_name} · Cuota ${fmtMoney(p.client_cuota)}` : p.client_name, fmtMoney(p.amount_cents));
  fila(doc, 'Total recaudado', fmtMoney(stats.recaudado));

  if (stats.condonaciones && stats.condonaciones.length) {
    // Apartado propio de las condonaciones del día: bajan la deuda del
    // cliente pero ese dinero nunca entró a la caja.
    seccion(doc, `Condonaciones (${stats.condonaciones.length})`);
    for (const cd of stats.condonaciones) {
      fila(doc, cd.client_name + (cd.user_name ? ` · por ${cd.user_name}` : '') + (cd.descripcion ? ` · ${cd.descripcion}` : ''), fmtMoney(cd.amount_cents));
    }
    fila(doc, 'Total condonado', fmtMoney(stats.condonadoCents || 0));
    nota(doc, 'No es dinero en caja: no suma a lo recaudado ni al saldo de caja.');
  }

  if (stats.adelantos && stats.adelantos.length) {
    // Apartado propio de los adelantos del día: son marcas de control
    // sin dinero; la marca cubre al cliente el mismo día en que se
    // registra (hoy no paga).
    seccion(doc, `Adelantos (${stats.adelantos.length})`, NARANJA);
    for (const a of stats.adelantos) {
      fila(doc, a.descripcion ? `${a.client_name} · ${a.descripcion}` : a.client_name, 'Hoy no paga');
    }
    nota(doc, 'Sin dinero: el pago ya se registró antes; es solo el control de que hoy no le toca pagar.');
  }

  seccion(doc, `No dieron pago (${stats.marcas.length})`);
  if (!stats.marcas.length) nota(doc, 'Ninguno.');
  for (const m of stats.marcas) {
    fila(doc, m.client_name, m.reason === 'sin_pago' ? 'No dio pago' : 'Desembolsó de nuevo');
  }

  seccion(doc, `Desembolsos (${stats.desembolsos.length})`);
  if (!stats.desembolsos.length) nota(doc, 'Sin desembolsos.');
  for (const d of stats.desembolsos) {
    doc.x = 48;
    doc.font('Helvetica-Bold').fontSize(11).text(d.client_name);
    doc.x = 48;
    doc.font('Helvetica').fontSize(11)
      .text(`Monto desembolsado: ${fmtMoney(d.monto_cents)}   ·   Saldo total del nuevo crédito: ${fmtMoney(d.saldo_cents)}   ·   Pagos: ${fmtCuotas(d.cuotas)}   ·   Cuota: ${fmtMoney(d.cuota_cents)}   ·   Fecha de desembolso: ${fmtFechaCorta(d.fecha_desembolso)}`);
    doc.moveDown(0.3);
  }
  if (stats.desembolsos.length) fila(doc, 'Total desembolsado', fmtMoney(stats.desembolsado));

  if (stats.cuadre && stats.cuadre.manuales.length) {
    seccion(doc, `Movimientos adicionales (${stats.cuadre.manuales.length})`);
    for (const m of stats.cuadre.manuales) {
      fila(doc, `${m.tipo === 'ingreso' ? 'Ingreso' : 'Egreso'}: ${m.descripcion}`, fmtMoney(m.monto_cents));
    }
  }

  seccion(doc, 'Totales del día');
  fila(doc, 'Total recaudado', fmtMoney(stats.recaudado));
  fila(doc, 'En efectivo', fmtMoney(stats.recaudadoEfectivo || 0));
  fila(doc, 'Por transferencia', fmtMoney(stats.recaudadoTransferencia || 0));
  fila(doc, 'Efectivo en mano (efectivo − desembolsos)', fmtMoney((stats.recaudadoEfectivo || 0) - stats.desembolsado));
  fila(doc, 'Total desembolsado', fmtMoney(stats.desembolsado));
  if (stats.cuadre) {
    fila(doc, 'Ingresos totales (pagos + otros ingresos)', fmtMoney(stats.cuadre.ingresos));
    fila(doc, 'Egresos totales (desembolsos + otros egresos)', fmtMoney(stats.cuadre.egresos));
    fila(doc, 'Saldo de caja del día', fmtMoney(stats.cuadre.saldo));
  }
  doc.moveDown(0.3);
  doc.x = 48;
  doc.font('Helvetica-Bold').fontSize(11.5).fillColor(NAVY)
    .text(`Sin registrar (${stats.sinRegistrar.length})`);
  doc.fillColor('#111').font('Helvetica').fontSize(11);
  if (!stats.sinRegistrar.length) nota(doc, 'Ninguno.');
  for (const c of stats.sinRegistrar) { doc.x = 48; doc.text(`• ${c.name}`); }
  if (stats.terminadosHoy.length) {
    doc.moveDown(0.3);
    doc.x = 48;
    doc.font('Helvetica-Bold').fontSize(11.5).fillColor(NAVY).text('Terminaron de pagar hoy');
    doc.fillColor('#111').font('Helvetica').fontSize(11);
    for (const c of stats.terminadosHoy) { doc.x = 48; doc.text(`• ${c.name}`); }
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
  fila(doc, 'En efectivo', fmtMoney(stats.recaudadoEfectivo || 0));
  fila(doc, 'Por transferencia', fmtMoney(stats.recaudadoTransferencia || 0));
  fila(doc, 'Falta por cobrar', fmtMoney(Math.max(0, stats.esperado - stats.recaudado)));
  fila(doc, 'Avance', `${stats.pctCobrado.toFixed(1)}%`);

  seccion(doc, `Ya pagaron (${stats.pagos.length})`);
  if (!stats.pagos.length) nota(doc, 'Ninguno todavía.');
  for (const p of stats.pagos) fila(doc, p.client_cuota != null ? `${p.client_name} · Cuota ${fmtMoney(p.client_cuota)}` : p.client_name, fmtMoney(p.amount_cents));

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

  seccion(doc, `Condonados hoy (${stats.condonaciones ? stats.condonaciones.length : 0})`);
  if (!stats.condonaciones || !stats.condonaciones.length) nota(doc, 'Ninguno.');
  for (const cd of (stats.condonaciones || [])) {
    fila(doc, cd.client_name + (cd.user_name ? ` · por ${cd.user_name}` : '') + (cd.descripcion ? ` · ${cd.descripcion}` : ''), fmtMoney(cd.amount_cents));
  }

  seccion(doc, `Adelantos (${stats.adelantos ? stats.adelantos.length : 0})`, NARANJA);
  if (!stats.adelantos || !stats.adelantos.length) nota(doc, 'Ninguno.');
  for (const a of (stats.adelantos || [])) {
    fila(doc, a.descripcion ? `${a.client_name} · ${a.descripcion}` : a.client_name, 'Hoy no paga');
  }
  if (stats.adelantos && stats.adelantos.length) {
    nota(doc, 'Sin dinero: el pago ya se registró antes; es solo el control de que hoy no le toca pagar.');
  }
  return toBuffer(doc);
}

// ---------------- Estado de cuenta ----------------
// PDF para el cliente: logo y colores de Red Valor, gráfica de avance del
// crédito, cuánto resta, el historial de días de pago y de no pago, y un
// semáforo de comportamiento de pago. Las etiquetas del semáforo son
// «Buen cliente», «En observación» y «Requiere atención» (nunca «malo»),
// según las faltas («No dio pago») de los últimos 30 días, igual que el
// semáforo de las tarjetas en la aplicación.
const MESES3 = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
function fmtFechaTabla(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  return `${String(d).padStart(2, '0')} ${MESES3[m - 1]} ${y}`;
}
// Iconos de linea sencillos para la tarjeta del estado (como los de la
// maqueta aprobada): documento, calendario y reloj.
function iconoPdf(doc, tipo, cx, cy, color = NAVY2) {
  doc.save();
  doc.strokeColor(color).lineWidth(1.5);
  if (tipo === 'doc') {
    doc.moveTo(cx - 5, cy - 8).lineTo(cx + 2, cy - 8).lineTo(cx + 6, cy - 4).lineTo(cx + 6, cy + 8).lineTo(cx - 5, cy + 8).closePath().stroke();
    doc.moveTo(cx + 2, cy - 8).lineTo(cx + 2, cy - 4).lineTo(cx + 6, cy - 4).stroke();
    doc.moveTo(cx - 2.5, cy + 0.5).lineTo(cx + 3.5, cy + 0.5).stroke();
    doc.moveTo(cx - 2.5, cy + 4).lineTo(cx + 3.5, cy + 4).stroke();
  } else if (tipo === 'cal') {
    doc.roundedRect(cx - 8, cy - 6, 16, 14, 2).stroke();
    doc.moveTo(cx - 8, cy - 1.5).lineTo(cx + 8, cy - 1.5).stroke();
    doc.moveTo(cx - 4.5, cy - 9).lineTo(cx - 4.5, cy - 4).stroke();
    doc.moveTo(cx + 4.5, cy - 9).lineTo(cx + 4.5, cy - 4).stroke();
  } else if (tipo === 'reloj') {
    doc.circle(cx, cy, 8.5).stroke();
    doc.moveTo(cx, cy).lineTo(cx, cy - 4.5).stroke();
    doc.moveTo(cx, cy).lineTo(cx + 3.5, cy + 1.2).stroke();
  }
  doc.restore();
}
function semaforoEstado(faltas) {
  if (faltas <= 0) return { color: '#2e7d32', label: 'Buen cliente', detalle: 'Sin faltas en los últimos 30 días.' };
  if (faltas === 1) return { color: '#e6a700', label: 'En observación', detalle: '1 falta en los últimos 30 días.' };
  return { color: '#c62828', label: 'Requiere atención', detalle: `${faltas} faltas en los últimos 30 días.` };
}
function estadoPDF({ c, portfolio, pagos, marcas, desembolsos, condonaciones = [], adelantos = [], totalPagado, totalCondonado = 0, faltas30, fechaEmision }) {
  const doc = makeDoc({ bufferPages: true });
  const ancho = doc.page.width - 96;
  const X0 = 48;
  const X1 = doc.page.width - 48;
  header(doc, 'Estado de cuenta', 'Crédito semanal · Resumen de pagos y saldo', 'MICROFINANZAS');

  const totalCredito = totalPagado + totalCondonado + c.saldo_cents;
  const restan = Number(c.cuotas_restantes) || 0;
  const pct = totalCredito > 0 ? (totalPagado / totalCredito) * 100 : 0;
  const sem = semaforoEstado(faltas30 || 0);
  // Proximo pago: el siguiente dia con el mismo dia de la semana del
  // ultimo pago (o el del desembolso si aun no paga), despues de la
  // fecha de emision.
  // El dia de cobranza real del cliente es el dia de la semana que
  // mas se repite en sus pagos (un abono suelto en otro dia no lo
  // mueve); sin pagos, el del desembolso.
  const conteoWd = {};
  for (const pg of pagos) {
    const wd = new Date(pg.day_key + 'T12:00:00Z').getUTCDay();
    conteoWd[wd] = (conteoWd[wd] || 0) + 1;
  }
  const wdProx = pagos.length
    ? Number(Object.entries(conteoWd).sort((a, b) => b[1] - a[1])[0][0])
    : new Date(c.fecha_desembolso + 'T12:00:00Z').getUTCDay();
  const dProx = new Date(fechaEmision + 'T12:00:00Z');
  do { dProx.setUTCDate(dProx.getUTCDate() + 1); } while (dProx.getUTCDay() !== wdProx);
  const proximo = dProx.toISOString().slice(0, 10);

  // ---- Bloque del cliente: circulo con iniciales (o la foto si el
  // diseno la trae despues), nombre, sucursal y semaforo ----
  const y0 = doc.y;
  const partes = String(c.name || '').trim().split(/\s+/).filter(Boolean);
  const iniciales = ((partes[0] ? partes[0][0] : '') + (partes[1] ? partes[1][0] : '')).toUpperCase() || 'RV';
  doc.save();
  doc.circle(X0 + 27, y0 + 27, 27).fill(NAVY);
  doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(16);
  const wIni = doc.widthOfString(iniciales);
  doc.text(iniciales, X0 + 27 - wIni / 2, y0 + 27 - 9, { lineBreak: false });
  doc.restore();
  let fsNombre = 15.5;
  doc.font('Helvetica-Bold').fontSize(fsNombre);
  while (doc.widthOfString(c.name) > 198 && fsNombre > 10.5) { fsNombre -= 0.5; doc.fontSize(fsNombre); }
  doc.fillColor(NAVY)
    .text(c.name, X0 + 68, y0 + 1, { width: 198, lineBreak: false });
  // FOLIO / PERIODO / EMISION con los datos reales del credito (el
  // folio es su numero en la app; nada de formatos inventados).
  const metaCol = (x, label, valor, w) => {
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(GRAY)
      .text(label, x, y0 + 2, { width: w, lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(NAVY)
      .text(valor, x, y0 + 14, { width: w, lineBreak: false, ellipsis: true });
  };
  metaCol(322, 'FOLIO', `RV-${c.id}`, 52);
  doc.save(); doc.moveTo(380, y0 + 2).lineTo(380, y0 + 30).strokeColor('#dfe7f1').lineWidth(1).stroke(); doc.restore();
  metaCol(388, 'PERIODO', `${fmtFechaTabla(c.fecha_desembolso).slice(0, 6)} – ${fmtFechaTabla(fechaEmision)}`, 100);
  doc.save(); doc.moveTo(494, y0 + 2).lineTo(494, y0 + 30).strokeColor('#dfe7f1').lineWidth(1).stroke(); doc.restore();
  metaCol(502, 'EMISIÓN', fmtFechaTabla(fechaEmision), 62);
  doc.font('Helvetica').fontSize(10.5).fillColor(GRAY)
    .text(`No. de cliente ${c.id} · Sucursal Minatitlán`, X0 + 68, y0 + 26, { width: 320, lineBreak: false });
  doc.text(`Fecha de desembolso: ${fmtFechaCorta(c.fecha_desembolso)}`, X0 + 68, y0 + 41, { width: 340, lineBreak: false });
  const ySem = y0 + 62;
  doc.save();
  doc.circle(X0 + 5, ySem + 5, 5).fill(sem.color);
  doc.fillColor(sem.color).font('Helvetica-Bold').fontSize(11)
    .text(sem.label, X0 + 16, ySem, { lineBreak: false });
  const wSem = doc.widthOfString(sem.label);
  doc.fillColor(GRAY).font('Helvetica').fontSize(10.5)
    .text(`· ${sem.detalle}`, X0 + 20 + wSem, ySem, { lineBreak: false });
  doc.restore();
  doc.y = ySem + 24;
  doc.fillColor('#111');

  // ---- Tarjeta principal: TOTAL PAGADO grande y las demas cantidades
  // del mismo tamano (Total del credito, Cuota semanal, Saldo
  // pendiente), con la barra de avance abajo ----
  const yC = doc.y;
  const hC = 148;
  doc.save();
  doc.roundedRect(X0, yC, ancho, hC, 14).fill('#f4f7fc');
  doc.fillColor('#7c8aa0').font('Helvetica').fontSize(10.5)
    .text('TOTAL PAGADO', X0 + 18, yC + 15, { lineBreak: false });
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(29)
    .text(fmtMoney(totalPagado), X0 + 18, yC + 31, { lineBreak: false });
  doc.fillColor(GRAY).font('Helvetica').fontSize(10)
    .text(`al ${fmtFechaCorta(fechaEmision)}`, X0 + 18, yC + 66, { lineBreak: false });
  if (c.saldo_cents <= 0) {
    doc.fillColor('#177245').font('Helvetica-Bold').fontSize(11)
      .text('¡Crédito liquidado!', X0 + 18, yC + 84, { lineBreak: false });
  } else if ((faltas30 || 0) === 0) {
    doc.fillColor('#177245').font('Helvetica-Bold').fontSize(11)
      .text('¡Gracias por su pago puntual!', X0 + 18, yC + 84, { lineBreak: false });
  }
  doc.moveTo(252, yC + 18).lineTo(252, yC + 98).strokeColor('#d9e2ee').lineWidth(1).stroke();
  doc.moveTo(376, yC + 18).lineTo(376, yC + 98).strokeColor('#d9e2ee').lineWidth(1).stroke();
  iconoPdf(doc, 'doc', 315, yC + 17);
  iconoPdf(doc, 'cal', 422, yC + 17);
  iconoPdf(doc, 'reloj', 516, yC + 17);
  const colNum = (xc, w, label, valor) => {
    doc.fillColor(GRAY).font('Helvetica').fontSize(10)
      .text(label, xc, yC + 31, { width: w, align: 'center', lineBreak: false });
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(16)
      .text(valor, xc, yC + 48, { width: w, align: 'center', lineBreak: false });
  };
  colNum(258, 114, 'Total del crédito', fmtMoney(totalCredito));
  colNum(380, 84, 'Cuota semanal', fmtMoney(c.cuota_cents));
  colNum(468, 96, 'Saldo pendiente', fmtMoney(c.saldo_cents));
  const nRest = Math.max(0, Math.ceil(restan));
  const pillTxt = c.saldo_cents <= 0 ? 'Liquidado' : (nRest === 1 ? '1 pago restante' : `${nRest} pagos restantes`);
  doc.font('Helvetica-Bold').fontSize(9.5);
  const wPill = doc.widthOfString(pillTxt) + 18;
  doc.roundedRect(516 - wPill / 2, yC + 72, wPill, 17, 8.5).fill('#dff2e3');
  doc.fillColor('#177245').text(pillTxt, 516 - wPill / 2, yC + 76, { width: wPill, align: 'center', lineBreak: false });
  // Barra de avance
  const yB = yC + 114;
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(11.5)
    .text(`${pct.toFixed(0)}% pagado`, X0 + 18, yB - 2, { lineBreak: false });
  doc.roundedRect(168, yB, 238, 9, 4.5).fill('#dde5ef');
  if (pct > 0) {
    doc.save();
    doc.roundedRect(168, yB, 238, 9, 4.5).clip();
    doc.rect(168, yB, 238 * Math.min(100, pct) / 100, 9).fill('#2e9e5b');
    doc.restore();
  }
  doc.fillColor('#111').font('Helvetica').fontSize(10.5)
    .text(`${fmtMoney(totalPagado)} de ${fmtMoney(totalCredito)}`, 414, yB - 2, { width: X1 - 414, align: 'right', lineBreak: false });
  doc.restore();
  doc.y = yC + hC + 10;
  doc.fillColor('#111');
  if (totalCondonado) {
    nota(doc, `Deuda condonada: ${fmtMoney(totalCondonado)}. La condonación redujo la deuda; no es dinero pagado.`);
    doc.y += 4;
  }

  // ---- Franja de proximo pago (como la maqueta): fecha, monto a
  // pagar y plazo con los puntos de avance ----
  const yS = doc.y;
  doc.save();
  doc.roundedRect(X0, yS, ancho, 52, 12).fill('#ffffff');
  doc.roundedRect(X0, yS, ancho, 52, 12).strokeColor('#dfe7f1').lineWidth(1).stroke();
  doc.circle(X0 + 27, yS + 26, 15).fill('#e8eff8');
  iconoPdf(doc, 'cal', X0 + 27, yS + 26, NAVY2);
  doc.fillColor(GRAY).font('Helvetica').fontSize(10)
    .text('Próximo pago', X0 + 52, yS + 11, { lineBreak: false });
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(11.5)
    .text(c.saldo_cents > 0 ? fmtFechaLarga(proximo) : '—', X0 + 52, yS + 26, { width: 204, lineBreak: false, ellipsis: true });
  doc.moveTo(264, yS + 10).lineTo(264, yS + 42).strokeColor('#e3eaf3').lineWidth(1).stroke();
  doc.fillColor(GRAY).font('Helvetica').fontSize(10)
    .text('Monto a pagar', 278, yS + 11, { lineBreak: false });
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(12)
    .text(c.saldo_cents > 0 ? `${fmtMoney(Math.min(c.cuota_cents, c.saldo_cents))} MXN` : 'Liquidado', 278, yS + 26, { lineBreak: false });
  const realizados = Math.max(0, 8 - restan);
  doc.fillColor('#111').font('Helvetica').fontSize(10)
    .text('Plazo: 8 semanas', 372, yS + 11, { width: 92, lineBreak: false });
  doc.text(`Pagos: ${fmtCuotas(realizados)} de 8`, 372, yS + 26, { width: 92, lineBreak: false });
  const hechos = Math.max(0, Math.min(8, Math.round(realizados)));
  for (let i = 0; i < 8; i++) {
    const cx = 476 + i * 11.5;
    if (i < hechos) doc.circle(cx, yS + 26, 4.2).fill(NAVY);
    else { doc.circle(cx, yS + 26, 4.2).fill('#ffffff'); doc.circle(cx, yS + 26, 4.2).strokeColor('#b9c9dd').lineWidth(1.1).stroke(); }
  }
  doc.restore();
  doc.y = yS + 64;
  doc.fillColor('#111');

  // ---- Historial en tabla limpia ----
  const eventos = [];
  for (const p of pagos) eventos.push({ fecha: p.day_key, concepto: 'Pago', esPago: true, detalle: p.metodo === 'transferencia' ? 'Transferencia' : 'Efectivo', monto: p.amount_cents, estado: 'Pagado', color: '#177245', orden: 0, descripcion: p.descripcion || null });
  for (const m of marcas) {
    if (m.reason === 'sin_pago') eventos.push({ fecha: m.day_key, concepto: 'No dio pago', detalle: '—', monto: null, estado: 'Sin pago', color: '#c62828', orden: 1 });
    else eventos.push({ fecha: m.day_key, concepto: 'Desembolsó de nuevo', detalle: '—', monto: null, estado: 'Redesembolso', color: GRAY, orden: 1 });
  }
  for (const cd of condonaciones) {
    eventos.push({ fecha: cd.day_key, concepto: 'Deuda condonada', detalle: cd.user_name ? `por ${cd.user_name}` : '—', monto: -cd.amount_cents, estado: 'Condonado', color: NAVY2, orden: 2, descripcion: cd.descripcion || null, notaLabel: 'Motivo' });
  }
  for (const a of adelantos) {
    eventos.push({ fecha: a.day_key, concepto: 'Cubierto por adelanto', detalle: 'Hoy no le toca pagar', monto: null, estado: 'Adelanto', color: NARANJA, orden: 3, descripcion: a.descripcion || null, notaLabel: 'Nota' });
  }
  eventos.sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : a.orden - b.orden));
  let nPago = 0;
  for (const ev of eventos) ev.etiqueta = ev.esPago ? `Pago ${String(++nPago).padStart(2, '0')}` : ev.concepto;

  doc.save();
  doc.roundedRect(X0, doc.y - 3, 22, 22, 5).fill('#e3ecf7');
  doc.rect(X0 + 5.5, doc.y + 8, 3, 7).fill(NAVY);
  doc.rect(X0 + 10, doc.y + 4, 3, 11).fill(NAVY);
  doc.rect(X0 + 14.5, doc.y + 6, 3, 9).fill(NAVY);
  doc.restore();
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(13.5)
    .text('Historial de pagos', X0 + 30, doc.y, { lineBreak: false });
  doc.fillColor(GRAY).font('Helvetica').fontSize(10)
    .text(`${pagos.length} pagos registrados`, X0, doc.y, { width: ancho, align: 'right', lineBreak: false });
  doc.y += 22;
  const cols = { fecha: X0 + 12, concepto: 142, abono: 272, detalle: 360, estado: 478 };
  const cabeceraTabla = () => {
    const y = doc.y;
    doc.save();
    doc.roundedRect(X0, y, ancho, 22, 6).fill('#eef2f8');
    doc.fillColor(GRAY).font('Helvetica-Bold').fontSize(9);
    doc.text('FECHA', cols.fecha, y + 7, { lineBreak: false });
    doc.text('PAGO', cols.concepto, y + 7, { lineBreak: false });
    doc.text('ABONO', cols.abono, y + 7, { lineBreak: false });
    doc.text('MÉTODO', cols.detalle, y + 7, { lineBreak: false });
    doc.text('ESTADO', cols.estado, y + 7, { lineBreak: false });
    doc.restore();
    doc.y = y + 22;
    doc.fillColor('#111');
  };
  cabeceraTabla();
  if (!eventos.length) { doc.y += 6; nota(doc, 'Sin pagos ni marcas registrados en la aplicación.'); }
  for (const ev of eventos) {
    if (doc.y > doc.page.height - 120) { doc.addPage(); doc.y = 56; cabeceraTabla(); }
    const yF = doc.y + 5;
    doc.font('Helvetica').fontSize(10.5).fillColor('#111')
      .text(fmtFechaTabla(ev.fecha), cols.fecha, yF, { lineBreak: false });
    doc.text(ev.etiqueta, cols.concepto, yF, { width: 124, lineBreak: false, ellipsis: true });
    doc.font(ev.esPago ? 'Helvetica-Bold' : 'Helvetica').fillColor('#111')
      .text(ev.monto !== null ? (ev.monto < 0 ? '−' + fmtMoney(-ev.monto) : fmtMoney(ev.monto)) : '—', cols.abono, yF, { lineBreak: false });
    doc.font('Helvetica').fillColor(GRAY).text(ev.detalle, cols.detalle, yF, { width: 110, lineBreak: false, ellipsis: true });
    doc.fillColor(ev.color).font('Helvetica-Bold').fontSize(10)
      .text(ev.estado, cols.estado, yF, { lineBreak: false });
    doc.fillColor('#111');
    let pasoY = yF + 16;
    if (ev.descripcion) {
      doc.font('Helvetica-Oblique').fontSize(9.5).fillColor('#555555')
        .text(`${ev.notaLabel || 'Nota'}: ${ev.descripcion}`, cols.concepto, pasoY, { width: 320, lineBreak: false, ellipsis: true });
      pasoY += 12;
      doc.fillColor('#111');
    }
    doc.save();
    doc.moveTo(X0, pasoY + 2).lineTo(X1, pasoY + 2).strokeColor('#e6ecf4').lineWidth(0.8).stroke();
    doc.restore();
    doc.y = pasoY + 5;
  }
  if (eventos.length) {
    const yT = doc.y + 6;
    doc.font('Helvetica').fontSize(11.5).fillColor('#111')
      .text('Total pagado', X0, yT, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(12)
      .text(fmtMoney(totalPagado), cols.abono - 8, yT, { width: 110, align: 'right', lineBreak: false });
    doc.y = yT + 22;
    doc.fillColor('#111');
  }
  doc.font('Helvetica').fontSize(8.5).fillColor(GRAY)
    .text('* Consulta tus recibos en sucursal o con tu asesor.', X0, doc.y, { width: ancho, align: 'right', lineBreak: false });
  doc.y += 14;
  doc.fillColor('#111');

  if (desembolsos.length) {
    doc.x = 48;
    seccion(doc, 'Desembolsos');
    for (const d of desembolsos) {
      if (doc.y > doc.page.height - 120) doc.addPage();
      doc.font('Helvetica').fontSize(11)
        .text(`${fmtFechaCorta(d.fecha_desembolso)} — monto entregado ${fmtMoney(d.monto_cents)} · nuevo saldo ${fmtMoney(d.saldo_cents)} · ${fmtCuotas(d.cuotas)} pagos de ${fmtMoney(d.cuota_cents)}`);
      doc.moveDown(0.3);
    }
  }
  doc.moveDown(0.8);
  if (doc.y > doc.page.height - 210) { doc.addPage(); doc.y = 60; }
  // ---- Su proximo paso + QR grande a la app ----
  const yR = doc.y;
  const hR = 118;
  doc.save();
  doc.roundedRect(X0, yR, 356, hR, 12).fill('#eef4fb');
  doc.save();
  doc.circle(X0 + 25, yR + 20, 7.5).strokeColor(NAVY2).lineWidth(1.4).stroke();
  doc.fillColor(NAVY2).font('Helvetica-Bold').fontSize(10)
    .text('i', X0 + 15, yR + 16.5, { width: 20, align: 'center', lineBreak: false });
  doc.restore();
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(12)
    .text('Tu próximo paso', X0 + 38, yR + 13, { lineBreak: false });
  let paso;
  if (c.saldo_cents <= 0) paso = 'Tu crédito se encuentra liquidado. ¡Gracias por tu confianza!';
  else if (restan <= 1) paso = `Con el pago de ${fmtMoney(c.saldo_cents)} el próximo ${fmtFechaLarga(proximo)} tu crédito quedará liquidado. ¡Estás a un paso de concluir tu ciclo!`;
  else paso = `Tu saldo pendiente es de ${fmtMoney(c.saldo_cents)}, en ${fmtCuotas(restan)} pagos de ${fmtMoney(c.cuota_cents)}. Conserva este estado de cuenta para dar seguimiento a tu crédito.`;
  doc.fillColor('#333333').font('Helvetica').fontSize(11)
    .text(paso, X0 + 18, yR + 34, { width: 320, lineGap: 3 });
  doc.roundedRect(420, yR, 144, hR, 12).fill('#ffffff');
  doc.roundedRect(420, yR, 144, hR, 12).strokeColor('#dfe7f1').lineWidth(1).stroke();
  try { doc.image(QR_APP, 450, yR + 5, { width: 84, height: 84 }); } catch { /* sin QR */ }
  doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(9)
    .text('Escanee para ingresar', 420, yR + 93, { width: 144, align: 'center', lineBreak: false });
  doc.fillColor(GRAY).font('Helvetica').fontSize(8.5)
    .text('red-valor.onrender.com', 420, yR + 104, { width: 144, align: 'center', lineBreak: false });
  doc.restore();
  doc.y = yR + hR + 14;
  doc.fillColor('#111');


  nota(doc, 'Este estado de cuenta es informativo y no constituye un comprobante de pago. En caso de diferencia, prevalece el registro oficial de RED VALOR.\nRED VALOR S.A. DE C.V. · Consulta los términos y condiciones en sucursal.');
  const rango = doc.bufferedPageRange();
  for (let i = rango.start; i < rango.start + rango.count; i++) {
    doc.switchToPage(i);
    bandaPie(doc, 'RED VALOR · Creciendo contigo', `Página ${i - rango.start + 1} de ${rango.count}`, `Folio RV-${c.id}`);
  }
  return toBuffer(doc);
}

// ---------------- Lista de cobranza imprimible ----------------
// La hoja de la cartera como las listas originales: una fila por cliente
// activo al inicio del día, en carta horizontal, ordenada por pagos por
// cobrar. La fila de TOTALES (saldo y cuota de toda la cartera) solo se
// incluye cuando la pide la cuenta maestra (esAdmin): los asesores no ven
// el saldo total de la cartera. El saldo y la cuota de cada cliente sí van.
function listaPDF({ portfolioName, dayKey, diaCobranza, clientes, esAdmin }) {
  const doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margin: 40 });
  header(doc, 'Lista de cobranza');
  const X = { n: 40, cliente: 68, fecha: 398, pagos: 498, saldo: 572, cuota: 666 };
  const W = { cliente: 322, fecha: 92, pagos: 70, saldo: 90, cuota: 86 };
  const derecha = doc.page.width - 40;
  function encabezados(y) {
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor(NAVY);
    doc.text('#', X.n, y, { width: 24 });
    doc.text('Cliente', X.cliente, y, { width: W.cliente });
    doc.text('Fecha de desembolso', X.fecha, y, { width: W.fecha });
    doc.text('Pagos por cobrar', X.pagos, y, { width: W.pagos, align: 'right' });
    doc.text('Saldo por pagar', X.saldo, y, { width: W.saldo, align: 'right' });
    doc.text('Cuota semanal', X.cuota, y, { width: W.cuota, align: 'right' });
    doc.moveTo(40, y + 15).lineTo(derecha, y + 15).strokeColor(NAVY2).lineWidth(1).stroke();
    doc.fillColor('#111');
    return y + 21;
  }
  doc.font('Helvetica-Bold').fontSize(14).text(`Cartera: ${portfolioName}`);
  doc.font('Helvetica').fontSize(12).fillColor(GRAY)
    .text(`Día de cobranza: ${diaCobranza} · ${fmtFechaLarga(dayKey)} · ${clientes.length} clientes`);
  doc.fillColor('#111');
  let y = encabezados(doc.y + 8);
  let totalSaldo = 0;
  let totalCuota = 0;
  clientes.forEach((c, i) => {
    if (y > doc.page.height - 64) {
      doc.addPage();
      doc.font('Helvetica-Bold').fontSize(11).fillColor(NAVY)
        .text(`Lista de cobranza — ${portfolioName} (continuación)`, 40, 40);
      doc.fillColor('#111');
      y = encabezados(62);
    }
    totalSaldo += c.saldo_cents;
    totalCuota += c.cuota_cents;
    doc.font('Helvetica').fontSize(10.5);
    doc.text(String(i + 1), X.n, y, { width: 24 });
    doc.text(c.name, X.cliente, y, { width: W.cliente, lineBreak: false, ellipsis: true });
    doc.text(fmtFechaCorta(c.fecha_desembolso), X.fecha, y, { width: W.fecha });
    doc.text(fmtCuotas(c.cuotas_restantes), X.pagos, y, { width: W.pagos, align: 'right' });
    doc.text(fmtMoney(c.saldo_cents), X.saldo, y, { width: W.saldo, align: 'right' });
    doc.text(fmtMoney(c.cuota_cents), X.cuota, y, { width: W.cuota, align: 'right' });
    y += 16;
  });
  if (!clientes.length) nota(doc, 'Sin clientes activos en esta cartera.');
  if (esAdmin && clientes.length) {
    doc.moveTo(40, y + 2).lineTo(derecha, y + 2).strokeColor(NAVY2).lineWidth(1).stroke();
    doc.font('Helvetica-Bold').fontSize(11);
    doc.text('TOTAL', X.cliente, y + 8, { width: W.cliente });
    doc.text(fmtMoney(totalSaldo), X.saldo, y + 8, { width: W.saldo, align: 'right' });
    doc.text(fmtMoney(totalCuota), X.cuota, y + 8, { width: W.cuota, align: 'right' });
  }
  return toBuffer(doc);
}


// Reporte general de Cartera General (Víctor, 2026-12-31): el reporte
// del Inicio en PDF — lo más importante, lo que hay en observación, la
// tabla de desembolsos de la semana por asesor y la mora por cartera,
// con las mismas cifras de la pantalla.
function reporteGeneralPDF(d) {
  const doc = makeDoc({ bufferPages: true });
  const M = 48, X1 = doc.page.width - M, ancho = X1 - M;
  header(doc, 'Reporte general', 'Red Valor · ' + d.fechaLarga);
  let y = doc.y + 6;
  function bullets(titulo, color, items) {
    doc.fillColor(color).font('Helvetica-Bold').fontSize(14).text(titulo, M, y); y += 22;
    doc.fillColor('#111').font('Helvetica').fontSize(11.5);
    for (const t of items) { doc.text('\u2022 ' + t, M, y, { width: ancho, lineGap: 2 }); y = doc.y + 7; }
    y += 6;
  }
  function tabla(titulo, cols, heads, filas, total) {
    const alto = 24 + 24 + filas.length * 26 + 28 + 10;
    if (y + alto > doc.page.height - 60) { doc.addPage(); y = M; }
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(14).text(titulo, M, y); y += 24;
    doc.save().roundedRect(M, y, ancho, 24, 4).fill(NAVY).restore();
    doc.fillColor('#fff').font('Helvetica-Bold').fontSize(10.5);
    heads.forEach((h, i) => doc.text(h, cols[i] + 5, y + 7, { lineBreak: false }));
    y += 24;
    filas.forEach((f, idx) => {
      if (idx % 2 === 0) { doc.save().rect(M, y, ancho, 26).fill('#f4f7fc').restore(); }
      doc.fillColor('#111').font('Helvetica').fontSize(10.8);
      doc.text(f[0], cols[0] + 5, y + 8, { width: cols[1] - cols[0] - 8, lineBreak: false });
      for (let i = 1; i < f.length; i++) doc.text(f[i], cols[i] + 5, y + 8, { lineBreak: false });
      y += 26;
    });
    doc.save().rect(M, y, ancho, 28).fill('#e8eff8').restore();
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(11.5);
    doc.text(total[0], cols[0] + 5, y + 8, { lineBreak: false });
    for (let i = 1; i < total.length; i++) doc.text(total[i], cols[i] + 5, y + 8, { lineBreak: false });
    doc.font('Helvetica');
    y += 46;
  }
  bullets('Lo m\u00e1s importante', NAVY, d.sobresaliente);
  bullets('En observaci\u00f3n', '#b3261e', d.observacion);
  tabla('Desembolsos de esta semana por asesor', [M, M + 230, M + 330], ['Asesor', 'Cr\u00e9ditos', 'Desembolsado'],
    d.porAsesor.map(a => [a.nombre, String(a.n), fmtMoney(a.total)]),
    ['Total', String(d.totales.desembN), fmtMoney(d.totales.desemb)]);
  tabla('La mora por cartera', [M, M + 128, M + 208, M + 272, M + 322, M + 402, M + 462], ['Cartera', 'Saldo', 'Mora', '%', 'Parada', 'Se mueve', 'Real'],
    d.detalles.map(x => [x.nombre, fmtMoney(x.md.saldoTotal), fmtMoney(x.md.moraSaldo), x.md.pctMora.toFixed(1) + '%', fmtMoney(x.md.parada), fmtMoney(x.md.mov), fmtMoney(x.md.saldoReal)]),
    ['Total', fmtMoney(d.totales.saldo), fmtMoney(d.totales.moraSaldo), d.totales.pctMora.toFixed(1) + '%', fmtMoney(d.totales.parada), fmtMoney(d.totales.mov), fmtMoney(d.totales.saldoReal)]);
  doc.fillColor('#111').font('Helvetica').fontSize(11);
  doc.text('\u2022 \u00abParada\u00bb es el saldo de los clientes en mora que no han dado ning\u00fan pago en 30 d\u00edas; \u00abse mueve\u00bb es el de los que s\u00ed han abonado. El saldo real es el saldo total menos la mora completa.', M, y, { width: ancho, lineGap: 2 });
  return toBuffer(doc);
}

module.exports = { reciboPDF, cortePDF, desembolsosPDF, resumenPDF, estadoPDF, listaPDF, reporteGeneralPDF };
