'use strict';
const express = require('express');
const path = require('path');
const crypto = require('node:crypto');
const db = require('./db');
const auth = require('./auth');
const stats = require('./stats');
const pdfs = require('./pdf');
const push = require('./push');
const {
  fmtMoney, parsePesosToCents, fmtCuotas, todayKey,
  fmtFechaCorta, fmtFechaLarga, fmtHora, fmtFechaHora, addDaysKey, esc, waLink, creditoDesdeMonto, metodoPagoLabel, normalizarTexto,
} = require('./util');

const app = express();
app.use(express.urlencoded({ extended: true, limit: '3mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));
app.use(auth.attachUser);

// ---------- CSRF sencillo (token derivado de la sesión) ----------
function csrfToken(req) {
  const raw = (req.sessionCookie || '').split('.')[0] || 'anon';
  return crypto.createHmac('sha256', 'csrf-red-valor').update(raw).digest('hex').slice(0, 32);
}
function csrfField(req) {
  return `<input type="hidden" name="_csrf" value="${csrfToken(req)}">`;
}
app.use((req, res, next) => {
  if (req.method === 'POST' && req.path !== '/login') {
    if (!req.user) return res.redirect('/login');
    if (req.body._csrf !== csrfToken(req)) return res.status(403).send(auth.forbiddenPage());
  }
  next();
});

// ---------- Layout ----------
// Etiquetas para que la página se pueda instalar como app (PWA) en el
// celular: manifiesto, color del tema e íconos para Android y iPhone.
const PWA_HEAD = `
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" content="#0d2b52">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="Red Valor">
<link rel="apple-touch-icon" href="/icons/icon-180.png">
<link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png">`;

// ---------- Menú lateral (se abre al tocar el logo de Red Valor) ----------
// Muestra el resumen del día de la cartera en pantalla (cuando la ruta lo
// prepara en req.drawerData) y los accesos principales. El saldo total por
// recaudar YA NO va en el menú para nadie (Víctor, 2026-12-02): vive en la
// página «Resumen del día», solo para la cuenta maestra. La mora sí va en
// el menú, pero SOLO con su porcentaje (el detalle completo también está
// en el Resumen del día).
function drawerHtml(req) {
  const user = req.user;
  if (!user) return '';
  const d = req.drawerData || null;
  const carteras = auth.accessiblePortfolios(user);
  const opciones = carteras.map(p => `<option value="${p.id}"${d && d.portfolio.id === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
  let seccion = '';
  if (d) {
    const s = d.s;
    // El total del menú es el saldo de caja del cuadre: incluye los
    // movimientos capturados a mano, igual que la página de Movimientos.
    const cuadre = cuadreCaja(d.portfolio.id, s.dayKey, s);
    // Control de apertura y cierre de la caja (Víctor, 2026-12-02): la
    // caja la abre y la cierra SOLO la cuenta maestra, así que aquí se
    // muestra cuándo abrió la caja del día en pantalla y cuándo se
    // cerró, y quién hizo cada cosa (fecha y hora siempre: la caja puede
    // ser de un día calendario anterior). Sin caja ese día: si hubo corte
    // sin caja (días anteriores a las cajas) la apertura va «sin
    // registro»; si ni caja ni corte, la caja está cerrada sin apertura.
    const aperturaTxt = s.apertura
      ? `${fmtFechaHora(s.apertura.opened_at)}${s.apertura.usuario ? ` · ${esc(s.apertura.usuario)}` : ''}`
      : (s.cierre ? 'sin registro' : 'Caja cerrada · sin apertura registrada');
    const cierreTxt = s.cierre
      ? `${fmtFechaHora(s.cierre.closed_at)}${s.cierre.usuario ? ` · ${esc(s.cierre.usuario)}` : ''}`
      : (s.apertura ? 'Día abierto · aún sin cierre' : 'Caja cerrada · aún sin cierre');
    const estadoDrawer = s.cerrado ? 'Día cerrado ✔'
      : (s.caja && s.caja.day_key === s.dayKey) ? 'Día abierto' : 'Caja cerrada';
    seccion = `
    <div class="drawer-sec">
      <label class="drawer-label">CARTERA
        <select id="drawer-cartera">${opciones}</select>
      </label>
      <div class="drawer-rows">
        <div class="drow"><span>Clientes</span><b>${s.conteos.activos}</b></div>
        <div class="drow"><span>Pagos hoy</span><b>${s.conteos.pagaron}</b></div>
        <div class="drow"><span>No pagos</span><b>${s.conteos.noDieronPago}</b></div>
        <div class="drow"><span>Sin registrar</span><b>${s.conteos.sinRegistrar}</b></div>
        <div class="drow"><span>Esperado hoy</span><b>${fmtMoney(s.esperado)}</b></div>
        <div class="drow${s.moraSaldoCents ? ' mora' : ''}"><span>Mora de la cartera</span><b>${s.moraSaldoCents ? `${s.pctMoraSaldo.toFixed(1)}%` : '0%'}</b></div>
      </div>
      <div class="drawer-dinero">
        <span class="drawer-label">DINERO DEL DÍA</span>
        <div class="dband entra"><span class="dband-ico">💵</span><span class="dband-txt">+ Recaudo del día</span><b data-dinero="recaudado" data-current-cents="${s.recaudado}">${fmtMoney(s.recaudado)}</b></div>
        <div class="dband det"><span class="dband-ico">💵</span><span class="dband-txt">En efectivo</span><b data-dinero="efectivo" data-current-cents="${s.recaudadoEfectivo}">${fmtMoney(s.recaudadoEfectivo)}</b></div>
        <div class="dband det"><span class="dband-ico">🏦</span><span class="dband-txt">Por transferencia</span><b data-dinero="transferencia" data-current-cents="${s.recaudadoTransferencia}">${fmtMoney(s.recaudadoTransferencia)}</b></div>
        <div class="dband sale"><span class="dband-ico">💸</span><span class="dband-txt">− Desembolsado hoy</span><b data-dinero="desembolsado" data-current-cents="${s.desembolsado}">${fmtMoney(s.desembolsado)}</b></div>
        <span class="drawer-label drawer-sub">MOVIMIENTOS</span>
        <div class="dband entra"><span class="dband-ico">📈</span><span class="dband-txt">+ Ingresos</span><b data-dinero="ingman" data-current-cents="${cuadre.ingMan}">${fmtMoney(cuadre.ingMan)}</b></div>
        <div class="dband sale"><span class="dband-ico">📉</span><span class="dband-txt">− Egresos</span><b data-dinero="egrman" data-current-cents="${cuadre.egrMan}">${fmtMoney(cuadre.egrMan)}</b></div>
        <div class="dmov-list" data-mov-lista>${movManualesListaHtml(cuadre)}</div>
        ${s.condonaciones.length ? `<div class="dband det"><span class="dband-ico">💙</span><span class="dband-txt">Deudas condonadas</span><b>${s.condonaciones.length} · ${fmtMoney(s.condonadoCents)}</b></div>` : ''}
        ${s.adelantosCents ? `<div class="dband adel"><span class="dband-ico">🟠</span><span class="dband-txt">Adelantos (entran a caja)</span><b data-dinero="adelantos" data-current-cents="${s.adelantosCents}">${fmtMoney(s.adelantosCents)}</b></div>` : ''}
        <div class="dband total${cuadre.saldo < 0 ? ' neg' : ''}"><span class="dband-ico">💰</span><span class="dband-txt">Saldo de caja</span><b data-dinero="saldo" data-current-cents="${cuadre.saldo}">${fmtMoney(cuadre.saldo)}</b></div>
      </div>
      <div class="drawer-avance" data-progress data-recaudado-cents="${s.recaudado}" data-esperado-cents="${s.esperado}" data-cerrado="${s.cerrado ? 1 : 0}">
        <div class="progress mini drawer-progress"><div class="fill" data-fill style="width:${s.esperado > 0 ? Math.min(100, (s.recaudado / s.esperado) * 100).toFixed(0) : 0}%"></div></div>
        <p class="muted">Avance del día: <b data-pct>${s.pctCobrado.toFixed(0)}%</b> · ${estadoDrawer}</p>
      </div>
      <div class="drawer-rows drawer-horas">
        <div class="drow"><span>🟢 Apertura</span><b>${aperturaTxt}</b></div>
        <div class="drow"><span>🔴 Cierre</span><b>${cierreTxt}</b></div>
      </div>
    </div>`;
  } else if (carteras.length) {
    seccion = `
    <div class="drawer-sec">
      <label class="drawer-label">IR A UNA CARTERA
        <select id="drawer-cartera"><option value="">Elige una cartera…</option>${opciones}</select>
      </label>
    </div>`;
  }
  return `
  <div class="drawer-overlay" id="drawer-overlay" hidden></div>
  <aside class="drawer" id="drawer" aria-hidden="true">
    <div class="drawer-head">
      <img src="/logo.jpg" alt="RV" class="drawer-logo">
      <div class="drawer-title"><b>RED VALOR</b><span>${esc(user.display_name)} · ${user.role === 'admin' ? 'Cuenta maestra' : 'Asesor'}</span></div>
      <button type="button" class="drawer-close" id="drawer-close" aria-label="Cerrar menú">✕</button>
    </div>
    ${seccion}
    <nav class="drawer-nav">
      <a href="/carteras">Carteras</a>
      ${d ? `<span class="drawer-label drawer-sep">OPCIONES DE LA CARTERA</span>
      <a href="/cartera/${d.portfolio.id}">🛒 Ventas</a>
      <a href="/cartera/${d.portfolio.id}/directorio">👤 Clientes</a>
      <a href="/cartera/${d.portfolio.id}/resumen">📋 Resumen del día</a>
      ${user.role !== 'admin' ? `<a href="/cartera/${d.portfolio.id}/corte">✂️ Corte del día</a>` : ''}
      <a href="/cartera/${d.portfolio.id}/semana">📅 Clientes por semana</a>
      <a href="/cartera/${d.portfolio.id}/lista">🖨️ Lista imprimible</a>
      ${user.role !== 'admin' ? `<a href="/cartera/${d.portfolio.id}/resumen-ayer">📊 Tu resumen de ayer</a>` : ''}
      <a href="/cartera/${d.portfolio.id}/mapa">🗺️ Ruta en mapa</a>
      <a href="/cartera/${d.portfolio.id}/movimientos">💸 Movimientos</a>` : ''}
      ${user.role === 'admin' ? '<a href="/resumen-carteras">🧾 Resumen de carteras</a><a href="/admin">Administración</a><a href="/bitacora">Bitácora</a>' : ''}
      <a href="/cambiar-clave">Mi contraseña</a>
      <form method="post" action="/logout">${csrfField(req)}<button class="drawer-linkbtn" type="submit">Salir</button></form>
      <button type="button" class="drawer-linkbtn instalar" id="btn-notificaciones" hidden>🔔 Activar notificaciones</button>
      <button type="button" class="drawer-linkbtn instalar" id="btn-instalar" hidden>Instalar la app en este celular</button>
    </nav>
  </aside>`;
}

function layout(req, title, body, extra = '') {
  const user = req.user;
  const nav = user ? `
    <header class="topbar">
      <button class="brand brand-btn" id="btn-menu" type="button" aria-label="Abrir menú"><img src="/logo.jpg" alt="RV" class="brand-logo"><span>Red Valor</span></button>
      <nav class="topnav">
        <a class="nav-pill" href="/carteras">🗂️ Carteras</a>
        ${user.role === 'admin' ? '<a class="nav-pill" href="/resumen-carteras">🧾 Resumen de carteras</a><a class="nav-pill" href="/admin">⚙️ Administración</a><a class="nav-pill" href="/bitacora">📋 Bitácora</a>' : ''}
        <a class="nav-pill" href="/cambiar-clave">🔑 Mi contraseña</a>
        <form method="post" action="/logout" class="inline">${csrfField(req)}<button class="nav-pill salir" type="submit">🚪 Salir (${esc(user.display_name)})</button></form>
      </nav>
    </header>
    ${drawerHtml(req)}` : '';
  const msg = req.query.msg ? `<div class="flash ok">${esc(req.query.msg)}</div>` : '';
  const err = req.query.err ? `<div class="flash error">${esc(req.query.err)}</div>` : '';
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} — Red Valor</title>
<link rel="stylesheet" href="/style.css">
${PWA_HEAD}
${extra}
</head>
<body>
${nav}
<main class="container">
${msg}${err}
${body}
</main>
<script src="/app.js"></script>
</body>
</html>`;
}
function back(url, params) {
  const q = new URLSearchParams(params || {});
  const s = q.toString();
  return s ? `${url}?${s}` : url;
}

// ---------- Acceso a cartera ----------
function getPortfolio(req, res, id) {
  const portfolio = db.prepare('SELECT * FROM portfolios WHERE id = ?').get(Number(id));
  if (!portfolio) { res.status(404).send('Cartera no encontrada'); return null; }
  if (!auth.canAccessPortfolio(req.user, portfolio.id)) { res.status(403).send(auth.forbiddenPage()); return null; }
  return portfolio;
}
function getClient(req, res, id) {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(id));
  if (!client) { res.status(404).send('Cliente no encontrado'); return null; }
  if (!auth.canAccessPortfolio(req.user, client.portfolio_id)) { res.status(403).send(auth.forbiddenPage()); return null; }
  return client;
}
// ---------- Bitácora de actividad y ubicación ----------
// Todo lo importante que hace cada usuario queda registrado para la cuenta
// maestra (página /bitacora). Registrar nunca debe tumbar la operación.
function logActividad(user, accion, detalle, extra = {}) {
  try {
    db.prepare('INSERT INTO actividad (user_id, username, portfolio_id, client_id, accion, detalle, lat, lng) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(user ? user.id : null, user ? user.username : null,
        extra.portfolioId ?? null, extra.clientId ?? null,
        accion, detalle || null, extra.lat ?? null, extra.lng ?? null);
  } catch { /* la bitácora es secundaria: si falla, la operación sigue */ }
}
// ---------- Cajas explícitas por cartera (Víctor, 2026-12-02) ----------
// La caja de cada cartera la abre y la cierra SOLO la cuenta maestra
// (rutas /cartera/:id/abrir-caja y /cartera/:id/cerrar-dia). El día de
// trabajo de la cartera es el day_key de su caja abierta (stats.
// diaDeTrabajo): la caja NO rueda a medianoche. Sin caja abierta, los
// registros (pago, marca, movimiento, condonación, alta, desembolso) se
// rechazan con este aviso, claro y el mismo en todas partes:
const MSJ_SIN_CAJA = 'La caja de esta cartera está cerrada; Víctor debe abrirla.';
// Coordenadas que manda el navegador (GPS del celular); null si no llegaron
// o no son válidas. La ubicación nunca bloquea un registro.
function coordsDe(req) {
  const lat = Number(req.body && req.body.lat);
  const lng = Number(req.body && req.body.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && (lat !== 0 || lng !== 0)) return { lat, lng };
  return { lat: null, lng: null };
}
function mapaLink(lat, lng) {
  return `https://www.google.com/maps?q=${lat},${lng}`;
}
// Día semanal de cobranza de cada cartera: todas cobran el sábado, excepto
// Junior Miércoles, que cobra el miércoles (Junior tiene las dos rutas).
function diaCobranzaNombre(portfolio) {
  return /mi[eé]rcoles/i.test(portfolio.name || '') ? 'Miércoles' : 'Sábado';
}

// Hora y ubicación (GPS) junto a un pago, para el Corte y el estado de cuenta.
function pagoExtraHtml(p) {
  if (!p) return '';
  const hora = fmtHora(p.created_at);
  const pin = p.lat ? ` · <a target="_blank" rel="noopener" href="${mapaLink(p.lat, p.lng)}">Ver ubicación</a>` : '';
  const linea = (hora || pin) ? ` <span class="muted">${hora}${pin}</span>` : '';
  const desc = p.descripcion ? `<div class="pago-desc">📝 ${esc(p.descripcion)}</div>` : '';
  return linea + desc;
}

function validDay(req) {
  const d = req.query.day || todayKey();
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : todayKey();
}
// Día que muestran las páginas de una cartera (Resumen, Corte,
// Movimientos, lista y sus PDF): el ?day= pedido si es válido; si no, el
// día de trabajo de la cartera (su caja abierta), y solo sin caja abierta
// el día calendario. Así, con la caja abierta desde ayer, esas páginas
// siguen mostrando el día de la caja y no ruedan a medianoche.
function diaVista(req, portfolioId) {
  const q = req.query.day;
  if (q && /^\d{4}-\d{2}-\d{2}$/.test(q)) return q;
  return stats.diaDeTrabajo(portfolioId) || todayKey();
}

// ---------- Tarjeta de cliente (tablero y respuesta AJAX al registrar pago) ----------
// Enlace de WhatsApp al cliente con el mensaje de pago ya escrito (plantilla
// pedida por Víctor). Es solo un enlace wa.me con el texto codificado: abre el
// chat con el mensaje listo y el asesor lo envía; no se manda nada solo.
// Devuelve null si el cliente no tiene teléfono registrado.
function waMensajePagoLink(c) {
  if (!c.phone) return null;
  const texto = `Buen día, ${c.name}. Me comunico de la financiera Red Valor. Le escribo para recordarle amablemente su pago: su cuota semanal es de ${fmtMoney(c.cuota_cents)}. Quedamos al pendiente. ¡Que tenga un excelente día!`;
  return waLink(c.phone, texto);
}
// Iniciales para el avatar de la tarjeta (primeras letras de nombre y apellido).
function inicialesNombre(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const a = parts[0].charAt(0);
  const b = parts.length > 1 ? parts[1].charAt(0) : '';
  return (a + b).toUpperCase();
}
// Fondos pastel suaves para el avatar de iniciales de la lista «Clientes»:
// el color varía por cliente de forma determinística (por su id), como en
// la app de referencia que mostró Víctor.
const AVA_PASTELES = ['#fde8e0', '#e2f0cb', '#cde7f0', '#f9e7b2', '#ead9f5', '#d5f0e0', '#fde0ec', '#dde7fb', '#e6f4d7', '#fbe9d5'];
function colorAvatar(c) {
  const base = String(c.id != null ? c.id : c.name || '');
  let h = 0;
  for (let i = 0; i < base.length; i++) h = (h * 31 + base.charCodeAt(i)) >>> 0;
  return AVA_PASTELES[h % AVA_PASTELES.length];
}
// ---------- Datos personales en campos divididos (Víctor, 2026-12-02) ----------
// Los formularios nuevos (persona sin crédito en «Clientes» y alta de
// venta en Ventas) capturan Nombre y Apellido por separado y la dirección
// en Calle, Colonia y Municipio; al guardar se componen el nombre completo
// y la dirección de siempre («Calle, Colonia, Municipio», solo las partes
// llenas). Al editar se dividen de vuelta con el criterio inverso.
function txtLimpio(v) { return String(v || '').trim() || null; }
function componerNombre(nombre, apellido) {
  return [nombre, apellido].map(x => String(x || '').trim()).filter(Boolean).join(' ');
}
function componerDireccion(calle, colonia, municipio) {
  return [calle, colonia, municipio].map(x => String(x || '').trim()).filter(Boolean).join(', ') || null;
}
function dividirNombre(nombreCompleto) {
  const parts = String(nombreCompleto || '').trim().split(/\s+/).filter(Boolean);
  return { nombre: parts[0] || '', apellido: parts.slice(1).join(' ') };
}
function dividirDireccion(direccion) {
  const parts = String(direccion || '').split(',').map(s => s.trim()).filter(Boolean);
  return { calle: parts[0] || '', colonia: parts[1] || '', municipio: parts.slice(2).join(', ') };
}
// Campos del formulario de datos personales (SOLO persona, sin crédito ni
// foto): tarjetas con icono estilo «Nuevo movimiento». Se usa en el alta
// de persona sin crédito de «Clientes» y en su edición. Con
// ambosRequeridos, Nombre y Apellido llevan «required» (el alta nueva);
// al editar solo el Nombre, para no bloquear a quien tenga un solo nombre.
function camposPersonaHtml(v = {}, ambosRequeridos = false) {
  const campo = (ico, label, input) => `<div class="campo-card"><div class="campo-ico">${ico}</div><div class="campo-main"><div class="campo-label">${label}</div>${input}</div></div>`;
  const inp = (name, extra = '') => `<input class="campo-input" name="${name}" value="${esc(v[name] || '')}" autocomplete="off" ${extra}>`;
  return `
    ${campo('👤', 'Nombre *', inp('nombre', 'required'))}
    ${campo('👥', 'Apellido *', inp('apellido', ambosRequeridos ? 'required' : ''))}
    ${campo('📱', 'Número de teléfono (WhatsApp)', inp('phone', 'inputmode="tel"'))}
    ${campo('🛣️', 'Calle', inp('calle'))}
    ${campo('🏘️', 'Colonia', inp('colonia'))}
    ${campo('🏙️', 'Municipio', inp('municipio'))}
    ${campo('📝', 'Referencia', inp('referencia'))}
    ${campo('🧑', 'Nombre de referencia', inp('referencia_nombre'))}
    ${campo('📞', 'Número de referencia', inp('referencia_telefono', 'inputmode="tel"'))}`;
}
const PIN_SVG = '<svg class="pin" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 21s-7-5.6-7-11a7 7 0 1 1 14 0c0 5.4-7 11-7 11z"/><circle cx="12" cy="10" r="2.6"/></svg>';
function clienteCardHtml(req, c, s, soloLectura = false) {
  // El «hoy» de la tarjeta es el día de las cifras (s.dayKey): con la caja
  // abierta desde un día anterior, la tarjeta sigue hablando del día de
  // la caja aunque el calendario ya haya cambiado. En soloLectura (sin
  // caja abierta) la hoja del cliente no ofrece registrar pago, marcas ni
  // condonar: solo consulta (estado de cuenta, recibos, información).
  const day = s.dayKey;
  const pagosHoy = s.pagos.filter(p => p.client_id === c.id);
  const totalPagadoHoy = pagosHoy.reduce((a, p) => a + p.amount_cents, 0);
  const marca = s.marcas.find(m => m.client_id === c.id);
  const desembolsoHoy = s.desembolsos.find(d => d.client_id === c.id);
  // Condonaciones de hoy de este cliente (vienen en s.condonaciones). Si la
  // de hoy lo dejó en $0, la venta quedó condonada: su tarjeta se queda
  // visible en la lista de hoy con la leyenda de «Venta condonada» y sale
  // de la lista al cerrar el día, como cualquier terminado (ver la ruta de
  // la cartera). Si la condonación fue parcial, solo va una nota discreta.
  const condonadoHoyCents = (s.condonaciones || []).filter(cd => cd.client_id === c.id).reduce((a, cd) => a + cd.amount_cents, 0);
  const condonadaHoy = c.termino_day_key === day && c.termino_motivo === 'condonacion';
  const condonacionesHoyCliente = (s.condonaciones || []).filter(cd => cd.client_id === c.id);
  // Adelantos del cliente (Víctor, 2026-12-02): los que siguen pendientes
  // de aplicar (nota naranja en la tarjeta) y los que se aplicaron hoy al
  // abrir la caja (el cliente queda «Pagado con adelanto»).
  const adelantoPendienteCents = (s.adelantosPendientes || []).filter(a => a.client_id === c.id).reduce((a2, a) => a2 + a.amount_cents, 0);
  const aplicadoHoyCents = (s.aplicadoPorCliente || {})[c.id] || 0;
  const pagadoConAdelanto = (s.pagadosConAdelanto || []).includes(c.id);
  const adelantosHoyCliente = (s.adelantos || []).filter(a => a.client_id === c.id && a.estado === 'pendiente');
  const aplicadosHoyCliente = (s.adelantosAplicados || []).filter(a => a.client_id === c.id);
  // Estado de hoy para los filtros: pagó / no pagó / desembolsó / sin registrar.
  let status = 'sin-registrar';
  if (pagosHoy.length) status = 'pagado';
  else if (pagadoConAdelanto) status = 'pagado';
  else if (marca) status = marca.reason === 'sin_pago' ? 'nopago' : 'desembolso';
  if (condonadaHoy) status = 'condonado';
  // Progreso del crédito: todos los créditos de Red Valor son a 8 cuotas.
  const totalCredito = c.cuota_cents * 8;
  const pagadoTotal = Math.max(0, totalCredito - c.saldo_cents);
  const progreso = Math.min(8, Math.max(0, 8 - (Number(c.cuotas_restantes) || 0)));
  const pctProgreso = Math.round((progreso / 8) * 100);
  const progresoTxt = fmtCuotas(Math.round(progreso * 100) / 100);
  const cuotaBtn = c.saldo_cents < c.cuota_cents
    ? `<button class="btn small primary" type="submit" name="modo" value="cuota">Pagar todo el saldo (${fmtMoney(c.saldo_cents)})</button>`
    : `<button class="btn small primary" type="submit" name="modo" value="cuota">Cuota completa (${fmtMoney(c.cuota_cents)})</button>`;
  const faltas = s.faltasPorCliente ? (s.faltasPorCliente[c.id] || 0) : 0;
  const semaforo = faltas >= 2
    ? `<span class="cc-badge critico">Crítico · ${faltas} faltas</span>`
    : faltas === 1 ? '<span class="cc-badge atrasado">Atrasado · 1 falta</span>' : '';
  const reciboLinks = pagosHoy.map(p =>
    `<a class="btn small" href="/pago/${p.id}/recibo">Recibo</a>${(p.saldo_antes_cents != null || !p.applied) && !s.cerrado ? ` <form method="post" action="/pago/${p.id}/eliminar" class="inline" onsubmit="return confirm('¿Quitar este pago? El saldo del cliente se regresa a como estaba.')">${csrfField(req)}<button class="btn small danger" type="submit">Quitar pago</button></form>` : ''}`
  ).join(' ');
  // En la tarjeta del condonado de hoy, los recibos se quedan solo de
  // consulta: quitar un pago de un crédito ya condonado desacomodaría el
  // saldo que la condonación dejó en $0.
  const reciboLinksVista = pagosHoy.map(p => `<a class="btn small" href="/pago/${p.id}/recibo">Recibo</a>`).join(' ');
  let statusBar = '';
  if (pagosHoy.length) statusBar = `<div class="cc-status pagado">✓ Pago: ${fmtMoney(totalPagadoHoy)}</div>`;
  else if (pagadoConAdelanto) statusBar = `<div class="cc-status adelanto">🟠 Pagado con adelanto: ${fmtMoney(aplicadoHoyCents)}</div>`;
  else if (marca && marca.reason === 'sin_pago') statusBar = '<div class="cc-status nopago">✕ No dio pago</div>';
  else if (marca && marca.reason === 'nuevo_desembolso') statusBar = `<div class="cc-status desembolso">Desembolsó de nuevo${desembolsoHoy ? ': ' + fmtMoney(desembolsoHoy.monto_cents) : ''}</div>`;
  // Barra de la venta condonada (manda sobre las demás) y nota discreta de
  // condonación parcial de hoy, bajo la barra de estado del día.
  let condNota = '';
  if (condonadaHoy) {
    statusBar = `<div class="cc-status condonada">💙 Venta condonada · Condonación: ${fmtMoney(condonadoHoyCents)}</div><p class="cc-leyenda">Después del corte del día ya no aparecerá en esta lista.</p>`;
  } else if (condonadoHoyCents > 0) {
    condNota = `<div class="cc-cond-nota">💙 Condonación hoy: ${fmtMoney(condonadoHoyCents)}</div>`;
  }
  // Nota naranja del adelanto, bajo la barra de estado: mientras tenga un
  // adelanto sin aplicar se avisa su monto; si hoy se le aplicó uno
  // parcial (no cubrió la cuota), se avisa cuánto le falta de su cuota.
  let adelantoNota = '';
  if (adelantoPendienteCents > 0) {
    adelantoNota = `<div class="cc-adelanto-nota">🟠 Adelanto pendiente: ${fmtMoney(adelantoPendienteCents)}</div>`;
  } else if (aplicadoHoyCents > 0 && !pagosHoy.length && !pagadoConAdelanto) {
    adelantoNota = `<div class="cc-adelanto-nota">🟠 Adelanto aplicado hoy: ${fmtMoney(aplicadoHoyCents)} · le falta ${fmtMoney(Math.max(0, c.cuota_cents - aplicadoHoyCents))} de su cuota</div>`;
  }
  // Grupos extra de la hoja del cliente: los adelantos de hoy (registrados
  // y aún pendientes, o ya aplicados al abrir la caja) con su «Quitar
  // adelanto», y las condonaciones de hoy con su «Quitar condonación»
  // (solo la cuenta maestra). Quitar sigue la regla de siempre: solo con
  // la caja de ese día abierta y sin cerrar.
  const puedeQuitar = !soloLectura && !s.cerrado;
  const adelantoGrupoFilas = [
    ...adelantosHoyCliente.map(a => `<span class="sheet-group-title">Adelanto de hoy:</span> ${fmtMoney(a.amount_cents)} <span class="muted">(${metodoPagoLabel(a.metodo)})</span>${puedeQuitar ? ` <form method="post" action="/adelanto/${a.id}/quitar" class="inline" onsubmit="return confirm('¿Quitar este adelanto? El dinero sale de la caja de hoy.')">${csrfField(req)}<button class="btn small danger" type="submit">Quitar adelanto</button></form>` : ''}`),
    ...aplicadosHoyCliente.map(a => `<span class="sheet-group-title">Pagado con adelanto hoy:</span> ${fmtMoney(a.amount_cents)}${puedeQuitar ? ` <form method="post" action="/adelanto/${a.id}/quitar" class="inline" onsubmit="return confirm('¿Quitar este adelanto aplicado? El saldo del cliente se regresa a como estaba y el adelanto queda pendiente de nuevo.')">${csrfField(req)}<button class="btn small danger" type="submit">Quitar adelanto</button></form>` : ''}`),
  ];
  const adelantoSheetHtml = adelantoGrupoFilas.length ? `<div class="sheet-group">${adelantoGrupoFilas.join('<br>')}</div>` : '';
  const condSheetHtml = condonacionesHoyCliente.length ? `<div class="sheet-group"><span class="sheet-group-title">Condonación de hoy:</span> ${condonacionesHoyCliente.map(cd => `${fmtMoney(cd.amount_cents)}${req.user.role === 'admin' && puedeQuitar ? ` <form method="post" action="/condonacion/${cd.id}/cancelar" class="inline" onsubmit="return confirm('¿Quitar esta condonación? El saldo del cliente sube de vuelta a como estaba.')">${csrfField(req)}<button class="btn small danger" type="submit">Quitar condonación</button></form>` : ''}`).join(' · ')}</div>` : '';
  // «Nuevo» para el filtro de la lista: dado de alta hoy O con un desembolso
  // de hoy (un redesembolso es de un cliente ya registrado: su created_at no
  // es de hoy, pero su desembolso sí, y ahí se consulta ahora que la tarjeta
  // de «Desembolsos de hoy» salió de la página).
  return `<div class="card client-card cc" data-client-id="${c.id}" data-name="${esc(c.name.toLowerCase())}" data-status="${status}" data-faltas="${faltas}" data-nuevo="${c.created_at === day || desembolsoHoy ? '1' : '0'}" data-cond="${condonadoHoyCents > 0 ? '1' : '0'}" data-resumen="Cuota ${fmtMoney(c.cuota_cents)} · Saldo ${fmtMoney(c.saldo_cents)}">
      <div class="cc-head">
        <div class="cc-main">
          <div class="cc-name">${esc(c.name)}</div>
          <div class="cc-addr">${PIN_SVG}<span>${c.direccion ? esc(c.direccion) : 'Sin registrar'}</span></div>
          <div class="cc-fecha">Desembolso: ${fmtFechaCorta(c.fecha_desembolso)}${c.phone ? ` · Tel: ${esc(c.phone)}` : ''}</div>
          ${marca && marca.reason === 'nuevo_desembolso' ? '<span class="cc-badge">Desembolsó de nuevo</span>' : ''}
          ${semaforo}
        </div>
        ${c.foto ? `<div class="cc-avatar foto"><img src="/cliente/${c.id}/foto" alt="Foto de ${esc(c.name)}" loading="lazy"></div>` : `<div class="cc-avatar">${esc(inicialesNombre(c.name))}</div>`}
      </div>
      <div class="cc-cols">
        <div>
          <div class="cc-label">CUOTA SEMANAL</div>
          <div class="cc-amount">${fmtMoney(c.cuota_cents)}</div>
          <div class="cc-sub">Le faltan ${fmtCuotas(c.cuotas_restantes)} pagos</div>
        </div>
        <div>
          <div class="cc-label">SALDO ACTUAL</div>
          <div class="cc-amount navy">${fmtMoney(c.saldo_cents)}</div>
          <div class="cc-sub">Total del crédito: ${fmtMoney(totalCredito)}</div>
        </div>
      </div>
      <div class="progress cc-progress"><div class="fill" style="width:${(progreso / 8 * 100).toFixed(1)}%"></div></div>
      <p class="cc-progress-txt">Progreso: <b>${progresoTxt}/8</b> (${pctProgreso}%) · Pagado: <b>${fmtMoney(pagadoTotal)}</b></p>
      <div class="cc-tap">${soloLectura ? 'Toca la tarjeta para ver su información' : condonadaHoy ? 'Toca la tarjeta para ver sus opciones' : 'Toca la tarjeta para registrar el pago u otras opciones'}</div>
      ${statusBar}
      ${condNota}
      ${adelantoNota}
      <div class="sheet-data" hidden>
        <div class="sheet-view sheet-view-pago" hidden>
        <form method="post" action="/cliente/${c.id}/pago" class="pay-form sheet-pay" data-cliente="${c.id}" data-cuota-cents="${c.cuota_cents}" data-saldo-cents="${c.saldo_cents}">
          ${csrfField(req)}
          <input type="hidden" name="lat" class="pago-lat">
          <input type="hidden" name="lng" class="pago-lng">
          <div class="pago-resumen">
            <div><span>Cuotas</span><b>${progresoTxt}/8</b></div>
            <div><span>Cuota</span><b>${fmtMoney(c.cuota_cents)}</b></div>
            <div><span>Saldo</span><b>${fmtMoney(c.saldo_cents)}</b></div>
            <div><span>Progreso</span><b>${pctProgreso}%</b></div>
            <div><span>Pagado</span><b>${fmtMoney(pagadoTotal)}</b></div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">💳</div>
            <div class="campo-main">
              <div class="campo-label">Tipo de pago *</div>
              <div class="sheet-metodo" role="radiogroup" aria-label="Forma de pago">
                <label><input type="radio" name="metodo" value="efectivo" checked> 💵 Efectivo</label>
                <label><input type="radio" name="metodo" value="transferencia"> 🏦 Transferencia</label>
              </div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">✔️</div>
            <div class="campo-main campo-row">
              <div><div class="campo-titulo">Pago total de la deuda</div>
              <div class="campo-ayuda">Carga el saldo completo en el valor. Al guardar, la deuda queda en 0.</div></div>
              <label class="switch"><input type="checkbox" class="pago-total-toggle"><span></span></label>
            </div>
          </div>
          <div class="campo-card adelantar">
            <div class="campo-ico">🧾</div>
            <div class="campo-main">
              <div class="campo-titulo">Adelantar cuotas</div>
              <div class="campo-ayuda">Sube o baja cuántas cuotas cargar en el valor. También puedes escribir el monto a mano.</div>
              <div class="stepper">
                <button type="button" class="step-btn" data-step="-1" aria-label="Quitar una cuota">−</button>
                <div class="step-centro"><div class="step-n" data-step-n>1</div><div class="step-u">CUOTA</div></div>
                <button type="button" class="step-btn mas" data-step="1" aria-label="Agregar una cuota">+</button>
              </div>
              <div class="step-total" data-step-total></div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">💵</div>
            <div class="campo-main">
              <div class="campo-label">Valor *</div>
              <input class="campo-input pago-monto" type="number" name="monto" step="0.01" min="0" inputmode="decimal" value="${(Math.min(c.cuota_cents, c.saldo_cents) / 100).toFixed(2)}">
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">📅</div>
            <div class="campo-main">
              <div class="campo-label">Fecha del pago</div>
              <div class="campo-valor">${fmtFechaLarga(day)}</div>
              <div class="campo-ayuda">El pago se registra en el día de la caja abierta.</div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">📝</div>
            <div class="campo-main">
              <div class="campo-label">Descripción</div>
              <input class="campo-input" type="text" name="descripcion" maxlength="200" placeholder="Descripción del pago (opcional)" autocomplete="off">
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">📍</div>
            <div class="campo-main">
              <div class="campo-label">Ubicación GPS</div>
              <div class="campo-valor gps-estado">Se guardará con el pago si el celular la comparte.</div>
            </div>
          </div>
          <button class="btn primary big pago-guardar" type="submit" name="modo" value="monto">Guardar pago</button>
        </form>
        </div>
        <div class="sheet-view sheet-view-adelanto" hidden>
        <form method="post" action="/cliente/${c.id}/adelanto" class="adelanto-form sheet-pay" data-cliente="${c.id}" data-cuota-cents="${c.cuota_cents}" data-saldo-cents="${c.saldo_cents}">
          ${csrfField(req)}
          <input type="hidden" name="lat" class="pago-lat">
          <input type="hidden" name="lng" class="pago-lng">
          <div class="pago-resumen">
            <div><span>Cuotas</span><b>${progresoTxt}/8</b></div>
            <div><span>Cuota</span><b>${fmtMoney(c.cuota_cents)}</b></div>
            <div><span>Saldo</span><b>${fmtMoney(c.saldo_cents)}</b></div>
            <div><span>Progreso</span><b>${pctProgreso}%</b></div>
            <div><span>Pagado</span><b>${fmtMoney(pagadoTotal)}</b></div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">💳</div>
            <div class="campo-main">
              <div class="campo-label">Tipo de pago *</div>
              <div class="sheet-metodo" role="radiogroup" aria-label="Forma de pago">
                <label><input type="radio" name="metodo" value="efectivo" checked> 💵 Efectivo</label>
                <label><input type="radio" name="metodo" value="transferencia"> 🏦 Transferencia</label>
              </div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">🟠</div>
            <div class="campo-main">
              <div class="campo-label">Valor del adelanto *</div>
              <input class="campo-input adelanto-monto" type="number" name="monto" step="0.01" min="0" inputmode="decimal" value="${(Math.min(c.cuota_cents, c.saldo_cents) / 100).toFixed(2)}">
              <div class="campo-ayuda">Normalmente es una cuota: se carga la cuota del cliente, pero puedes escribir otro monto.</div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">📅</div>
            <div class="campo-main">
              <div class="campo-label">Fecha del adelanto</div>
              <div class="campo-valor">${fmtFechaLarga(day)}</div>
              <div class="campo-ayuda">Se registra en el día de la caja abierta y se aplica en el siguiente día de caja de la cartera.</div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">📝</div>
            <div class="campo-main">
              <div class="campo-label">Descripción</div>
              <input class="campo-input" type="text" name="descripcion" maxlength="200" placeholder="Descripción del adelanto (opcional)" autocomplete="off">
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">📍</div>
            <div class="campo-main">
              <div class="campo-label">Ubicación GPS</div>
              <div class="campo-valor gps-estado">Se guardará con el adelanto si el celular la comparte.</div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">ℹ️</div>
            <div class="campo-main">
              <div class="campo-ayuda">Este dinero <b>entra a la caja de hoy</b>, pero <b>no es pago del día</b>: el saldo del cliente no baja todavía. Se aplica a su saldo en su siguiente cobro.</div>
            </div>
          </div>
          <button class="btn adelanto big adelanto-guardar" type="submit">Guardar adelanto</button>
        </form>
        </div>
        <div class="sheet-view sheet-view-opciones">
        ${soloLectura ? `<p class="muted">🔒 Caja cerrada: esta cartera está en modo de consulta. Víctor debe abrir la caja para registrar pagos o marcas.</p>`
        : condonadaHoy ? `<p class="muted">💙 Venta condonada hoy por ${fmtMoney(condonadoHoyCents)}. Después del corte del día ya no aparecerá en la lista.</p>` : `<button type="button" class="btn primary big abrir-pago">💵 Registrar pago</button>
        <button type="button" class="btn adelanto big abrir-adelanto">🟠 Adelanto</button>
        ${marca ? `<form method="post" action="/cliente/${c.id}/quitar-nopago">${csrfField(req)}<button class="sheet-opt-btn" type="submit">Quitar marca</button></form>`
          : `<form method="post" action="/cliente/${c.id}/nopago">${csrfField(req)}<input type="hidden" name="reason" value="sin_pago"><button class="sheet-opt-btn danger" type="submit">No dio pago</button></form>`}`}
        ${reciboLinks ? `<div class="sheet-group"><span class="sheet-group-title">Pago de hoy:</span> ${condonadaHoy || soloLectura ? reciboLinksVista : reciboLinks}</div>` : ''}
        ${adelantoSheetHtml}
        ${condSheetHtml}
        <a class="sheet-opt" href="/cliente/${c.id}/estado">Estado de cuenta</a>
        <a class="sheet-opt" href="/cliente/${c.id}/editar">Editar</a>
        ${c.phone ? `<a class="sheet-opt" target="_blank" rel="noopener" href="${waMensajePagoLink(c)}">Enviar mensaje por WhatsApp</a>` : ''}
        <button type="button" class="sheet-opt-btn abrir-mas">⋮ Más opciones</button>
        </div>
        <div class="sheet-view sheet-view-mas" hidden>
          <button type="button" class="sheet-opt-btn volver-opciones">‹ Atrás</button>
          <button type="button" class="sheet-opt-btn abrir-info">ℹ️ Información de la venta</button>
          ${c.phone ? `<a class="sheet-opt" target="_blank" rel="noopener" href="${waMensajePagoLink(c)}">💬 Enviar mensaje por WhatsApp</a>` : ''}
          ${req.user.role === 'admin' && !c.termino_day_key && !soloLectura ? '<button type="button" class="sheet-opt-btn abrir-condonar">💙 Condonar deuda</button>' : ''}
        </div>
        <div class="sheet-view sheet-view-info" hidden>
          <button type="button" class="sheet-opt-btn volver-mas">‹ Atrás</button>
          ${infoVentaHtml(c, s)}
        </div>
        ${req.user.role === 'admin' && !c.termino_day_key && !soloLectura ? `<div class="sheet-view sheet-view-condonar" hidden>
        <form method="post" action="/cliente/${c.id}/condonar" class="condonar-form sheet-pay" data-cliente="${c.id}" data-cuota-cents="${c.cuota_cents}" data-saldo-cents="${c.saldo_cents}">
          ${csrfField(req)}
          <div class="pago-resumen">
            <div><span>Cuotas</span><b>${progresoTxt}/8</b></div>
            <div><span>Cuota</span><b>${fmtMoney(c.cuota_cents)}</b></div>
            <div><span>Saldo</span><b>${fmtMoney(c.saldo_cents)}</b></div>
            <div><span>Progreso</span><b>${pctProgreso}%</b></div>
            <div><span>Pagado</span><b>${fmtMoney(pagadoTotal)}</b></div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">💙</div>
            <div class="campo-main">
              <div class="campo-label">Monto a condonar *</div>
              <div class="cond-atajos" role="group" aria-label="Atajos de condonación">
                <button type="button" class="cond-atajo" data-cond="1">1 pago</button>
                <button type="button" class="cond-atajo" data-cond="2">2 pagos</button>
                <button type="button" class="cond-atajo activo" data-cond="todo">Todo el saldo</button>
              </div>
              <input class="campo-input condonar-monto" type="number" name="monto" step="0.01" min="0" inputmode="decimal" value="${(c.saldo_cents / 100).toFixed(2)}">
              <div class="campo-ayuda">La deuda baja por este monto en el momento. Si queda en $0, el cliente termina hoy.</div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">📝</div>
            <div class="campo-main">
              <div class="campo-label">Descripción / motivo</div>
              <input class="campo-input" type="text" name="descripcion" maxlength="200" placeholder="Motivo de la condonación (opcional)" autocomplete="off">
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">ℹ️</div>
            <div class="campo-main">
              <div class="campo-ayuda">Este dinero <b>no entró a la caja</b>: la condonación solo baja la deuda. No cuenta como pago ni como recaudado, y queda guardada en el historial del cliente.</div>
            </div>
          </div>
          <button class="btn primary big condonar-guardar" type="submit">Guardar condonación</button>
        </form>
        </div>` : ''}
      </div>
    </div>`;
}

// ---------- Créditos de una misma persona (renovaciones) ----------
// Todos los créditos enlazados a la persona del cliente, excepto el
// indicado: cada uno con su cartera, fecha de desembolso, total (pagado +
// condonado + saldo, la misma fórmula del estado de cuenta) y su estado
// (activo / terminó / condonado). Sirve para la sección «Créditos de este
// cliente» de la Información de la venta y del estado de cuenta, y para el
// buscador de renovaciones del alta.
function creditosDePersona(personaId, excluirClientId) {
  if (!personaId) return [];
  const rows = db.prepare(`SELECT c.*, p.name AS portfolio_name FROM clients c
                           JOIN portfolios p ON p.id = c.portfolio_id
                           WHERE c.persona_id = ? AND c.id != ?
                           ORDER BY c.fecha_desembolso ASC, c.id ASC`)
    .all(personaId, excluirClientId || 0);
  return rows.map(c => {
    const pagado = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS t FROM payments WHERE client_id = ?').get(c.id).t;
    const condonado = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS t FROM condonaciones WHERE client_id = ?').get(c.id).t;
    return {
      id: c.id,
      cartera: c.portfolio_name,
      portfolio_id: c.portfolio_id,
      fecha: c.fecha_desembolso,
      total: pagado + condonado + c.saldo_cents,
      activo: !c.termino_day_key,
      estado: !c.termino_day_key ? 'Activo' : c.termino_motivo === 'condonacion' ? 'Condonado' : 'Terminó',
    };
  });
}

// ---------- Información de la venta (panel «Más opciones» de la hoja) ----------
// Los datos completos del crédito del cliente, como la pantalla de la app
// de referencia que mostró Víctor: capital, total, interés, cuota, pagos
// hechos y por cobrar, pagado, saldo, estado y datos de contacto.
function infoVentaHtml(c, s) {
  // Totales reales del historial: lo pagado de verdad y lo condonado se
  // consultan aparte, para que el «total pagado» no incluya condonaciones.
  const pagadoTotal = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS t FROM payments WHERE client_id = ?').get(c.id).t;
  const condonadoTotal = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS t FROM condonaciones WHERE client_id = ?').get(c.id).t;
  const totalCredito = pagadoTotal + condonadoTotal + c.saldo_cents;
  const capital = c.monto_otorgado_cents != null ? c.monto_otorgado_cents : Math.round(totalCredito / 1.44);
  const interes = Math.max(0, totalCredito - capital);
  const progreso = Math.min(8, Math.max(0, 8 - (Number(c.cuotas_restantes) || 0)));
  const estado = !c.termino_day_key ? 'Activo'
    : c.termino_motivo === 'condonacion' ? 'Crédito condonado' : 'Terminó de pagar';
  const fila = (k, v) => `<div class="info-row"><span>${k}</span><b>${v}</b></div>`;
  // Si la persona tiene más créditos enlazados (renovaciones), se listan
  // aquí para que se vea su historial completo en Red Valor.
  const otrosCreditos = creditosDePersona(c.persona_id, c.id);
  const seccionCreditos = otrosCreditos.length ? `
    <div class="info-sub">Créditos de este cliente</div>
    ${otrosCreditos.map(cr => `<a class="info-credito" href="/cliente/${cr.id}/estado"><span>${esc(cr.cartera)} · ${fmtFechaCorta(cr.fecha)} · Total ${fmtMoney(cr.total)}</span><b>${cr.estado}</b></a>`).join('')}` : '';
  return `<div class="info-venta">
    ${fila('Cliente', esc(c.name))}
    ${fila('Cartera', esc(s.portfolio.name))}
    ${fila('Fecha de desembolso', fmtFechaCorta(c.fecha_desembolso))}
    ${fila('Monto otorgado (capital)', fmtMoney(capital))}
    ${fila('Total del crédito', fmtMoney(totalCredito))}
    ${fila('Interés', fmtMoney(interes))}
    ${fila('Cuota semanal', fmtMoney(c.cuota_cents))}
    ${fila('Pagos realizados', `${fmtCuotas(Math.round(progreso * 100) / 100)} de 8`)}
    ${fila('Pagos por cobrar', fmtCuotas(c.cuotas_restantes))}
    ${fila('Total pagado', fmtMoney(pagadoTotal))}
    ${condonadoTotal ? fila('Deuda condonada', fmtMoney(condonadoTotal)) : ''}
    ${fila('Saldo actual', fmtMoney(c.saldo_cents))}
    ${fila('Estado', estado)}
    ${c.direccion ? fila('Dirección', esc(c.direccion)) : ''}
    ${c.phone ? fila('WhatsApp', esc(c.phone)) : ''}
    ${(c.referencia_nombre || c.referencia_telefono) ? fila('Referencia', [c.referencia_nombre, c.referencia_telefono].filter(Boolean).map(esc).join(' · ')) : ''}
    ${c.referencia ? fila('Referencia (nota)', esc(c.referencia)) : ''}
    ${seccionCreditos}
  </div>`;
}

// ---------- Avance del día ----------
// La barra de avance vive SOLO en el menú lateral (ver drawerHtml, con los
// hooks data-progress para que se actualice en vivo al registrar pagos);
// la página de la cartera ya no trae tarjeta de avance (Víctor, 2026-12-01).

// ---------- Mora por saldo (indicador por cartera, definición pedida por Víctor) ----------
// Clientes en mora: los del semáforo, es decir, con 1 o más faltas («No dio
// pago») en los últimos 30 días. Monto en mora: el SALDO TOTAL actual de esos
// clientes (capital + interés completo, no solo la cuota del día).
// Porcentaje: monto en mora ÷ saldo total por recaudar de la cartera. Es una
// definición distinta de la mora del día (la de la conciliación), que sigue
// contando solo la cuota del día de quienes no dieron pago hoy.
function moraTexto(s) {
  if (!s.moraSaldoCents) return 'Mora: 0% · Sin mora';
  const n = s.moraClientes;
  return `Mora: ${s.pctMoraSaldo.toFixed(1)}% · ${fmtMoney(s.moraSaldoCents)} en mora · ${n} cliente${n === 1 ? '' : 's'}`;
}
function moraDetalle(s) {
  if (!s.moraSaldoCents) return 'Sin mora';
  const n = s.moraClientes;
  return `${fmtMoney(s.moraSaldoCents)} en mora · ${n} cliente${n === 1 ? '' : 's'}`;
}
function moraCardHtml(s) {
  const hay = s.moraSaldoCents > 0;
  return `<div class="card stat${hay ? ' mora-on' : ''}" data-mora-card><span>Mora</span><b data-mora-pct>${hay ? s.pctMoraSaldo.toFixed(1) : '0'}%</b><small data-mora-detalle>${moraDetalle(s)}</small></div>`;
}
function moraLineaHtml(s) {
  return `<div class="mora-line${s.moraSaldoCents > 0 ? ' alerta' : ''}">${moraTexto(s)}</div>`;
}
function diffSemanaHtml(d) {
  if (d === null || d === undefined) return '<span class="diff none">—</span>';
  if (d > 0) return `<span class="diff up">▲ +${d}</span>`;
  if (d < 0) return `<span class="diff down">▼ ${d}</span>`;
  return '<span class="diff same">— 0</span>';
}

// ================= Autenticación =================
app.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.send(`<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Entrar — Red Valor</title><link rel="stylesheet" href="/style.css">${PWA_HEAD}</head>
<body><main class="login-wrap">
  <div class="card login-card">
    <img src="/logo.jpg" alt="Red Valor" class="login-logo">
    <h1>RED VALOR S.A. DE C.V.</h1>
    <p class="muted">Tablero de cobranza</p>
    ${req.query.err ? `<div class="flash error">${esc(req.query.err)}</div>` : ''}
    <form method="post" action="/login">
      <label>Usuario<input name="username" autocomplete="username" required></label>
      <label>Contraseña<input name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn primary big" type="submit">Entrar</button>
    </form>
  </div>
</main></body></html>`);
});
app.post('/login', (req, res) => {
  const { username, password } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim());
  if (!user || !user.active || !auth.verifyPassword(password || '', user.password_hash)) {
    return res.redirect('/login?err=' + encodeURIComponent('Usuario o contraseña incorrectos.'));
  }
  const cookie = auth.createSession(user.id);
  logActividad(user, 'Inicio de sesión', '');
  res.setHeader('Set-Cookie', `rv_session=${encodeURIComponent(cookie)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}`);
  res.redirect('/');
});
app.post('/logout', auth.requireLogin, (req, res) => {
  auth.destroySession(req.sessionCookie);
  res.setHeader('Set-Cookie', 'rv_session=; Path=/; HttpOnly; Max-Age=0');
  res.redirect('/login');
});
app.get('/cambiar-clave', auth.requireLogin, (req, res) => {
  res.send(layout(req, 'Mi contraseña', `
    <h1>Cambiar mi contraseña</h1>
    <div class="card">
      <form method="post" action="/cambiar-clave">
        ${csrfField(req)}
        <label>Contraseña actual<input type="password" name="actual" required autocomplete="current-password"></label>
        <label>Contraseña nueva<input type="password" name="nueva" required minlength="6" autocomplete="new-password"></label>
        <label>Confirmar la nueva<input type="password" name="confirmar" required minlength="6" autocomplete="new-password"></label>
        <button class="btn primary" type="submit">Guardar contraseña</button>
      </form>
    </div>`));
});
app.post('/cambiar-clave', auth.requireLogin, (req, res) => {
  const { actual, nueva, confirmar } = req.body;
  if (!auth.verifyPassword(actual || '', req.user.password_hash)) {
    return res.redirect(back('/cambiar-clave', { err: 'La contraseña actual no es correcta.' }));
  }
  if (String(nueva).length < 6) return res.redirect(back('/cambiar-clave', { err: 'La contraseña nueva debe tener al menos 6 caracteres.' }));
  if (nueva !== confirmar) return res.redirect(back('/cambiar-clave', { err: 'La confirmación no coincide.' }));
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(nueva), req.user.id);
  logActividad(req.user, 'Cambió su contraseña', '');
  res.redirect(back('/', { msg: 'Contraseña actualizada.' }));
});

// ---------- Círculo de avance (SVG) ----------
// El arco se llena según el porcentaje y el número va al centro, como en la
// app de referencia de Víctor. Se usa en las tarjetas de cartera del
// inicio.
function anillo(pct, color, etiqueta, detalle) {
  const p = Math.max(0, Math.min(100, pct || 0));
  const C = 163.4; // Circunferencia del círculo (r = 26).
  const off = (C * (1 - p / 100)).toFixed(1);
  return `<div class="anillo-item">
      <svg class="anillo" viewBox="0 0 64 64" aria-hidden="true">
        <circle class="anillo-fondo" cx="32" cy="32" r="26"></circle>
        <circle class="anillo-arco" cx="32" cy="32" r="26" stroke="${color}" stroke-dasharray="${C}" stroke-dashoffset="${off}"></circle>
        <text x="32" y="37" text-anchor="middle" class="anillo-pct">${p.toFixed(0)}%</text>
      </svg>
      <div class="anillo-info"><b>${etiqueta}</b><span>${detalle}</span></div>
    </div>`;
}

// ================= Inicio: carteras =================
// Entrada a la app: directo a la última cartera que el usuario abrió
// (users.last_portfolio_id, se guarda al entrar a su Ventas); si aún
// no tiene ninguna registrada o ya no tiene acceso a ella, entra a la
// PRIMERA de su lista. La lista completa de carteras vive en /carteras.
app.get('/', auth.requireLogin, (req, res) => {
  const portfolios = auth.accessiblePortfolios(req.user);
  if (!portfolios.length) return res.redirect('/carteras');
  const ultima = req.user.last_portfolio_id
    ? portfolios.find(p => p.id === req.user.last_portfolio_id)
    : null;
  res.redirect(`/cartera/${(ultima || portfolios[0]).id}`);
});

app.get('/carteras', auth.requireLogin, (req, res) => {
  stats.ensureWeeklySnapshots();
  const day = todayKey();
  const portfolios = auth.accessiblePortfolios(req.user);
  const cards = portfolios.map(p => {
    // El «hoy» de cada tarjeta es el día de su caja abierta (la caja no
    // rueda a medianoche); sin caja abierta se usa el día calendario y la
    // tarjeta se marca «Caja cerrada».
    const s = stats.statsCartera(p, stats.diaDeTrabajo(p.id) || day);
    const pct = s.esperado > 0 ? Math.min(100, (s.recaudado / s.esperado) * 100) : 0;
    const estadoCard = s.caja ? 'Día abierto' : (s.cerrado ? 'Día cerrado ✔' : 'Caja cerrada');
    return `<a class="card portfolio-card" href="/cartera/${p.id}">
      <h2>${esc(p.name)}</h2>
      <div class="big-num" data-count-cents="${s.recaudado}">${fmtMoney(s.recaudado)}</div>
      <div class="muted">recaudado hoy · ${s.conteos.activos} clientes${req.user.role === 'admin' ? ` · saldo por recaudar ${fmtMoney(s.saldoPorRecaudar)}` : ''}</div>
      <div data-progress data-recaudado-cents="${s.recaudado}" data-esperado-cents="${s.esperado}" data-cerrado="${s.cerrado ? 1 : 0}">
        <div class="progress mini"><div class="fill" data-fill style="width:0%"></div></div>
        <div class="muted"><b data-pct>${pct.toFixed(0)}%</b> del esperado de hoy · <span data-motivador></span></div>
      </div>
      <div class="card-rings">
        ${anillo(s.conteos.aVisitar > 0 ? (s.conteos.visitados / s.conteos.aVisitar) * 100 : 0, '#1d9e4b', 'Visitas hoy', `${s.conteos.visitados} de ${s.conteos.aVisitar} clientes`)}
        ${anillo(s.pctCobrado, '#0d2b52', 'Recaudo hoy', `${fmtMoney(s.recaudado)} de ${fmtMoney(s.esperado)}`)}
      </div>
      ${moraLineaHtml(s)}
      <div class="muted">${estadoCard} · Desembolsado hoy: ${fmtMoney(s.desembolsado)}</div>
    </a>`;
  }).join('');
  res.send(layout(req, 'Carteras', `
    <h1>Carteras</h1>
    <p class="muted">${esc(fmtFechaLarga(day))}</p>
    <div class="grid">${cards || '<p>No tienes carteras asignadas.</p>'}</div>
    ${req.user.role === 'admin' ? '<p><a class="btn" href="/resumen-carteras">🧾 Ver Resumen de carteras</a></p>' : ''}
  `));
});

// ================= Ventas (página de la cartera) =================
app.get('/cartera/:id', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  // Última cartera del usuario: queda guardada para que la próxima
  // vez que entre a la app abra directo aquí (ver la ruta «/»).
  if (req.user.last_portfolio_id !== portfolio.id) {
    db.prepare('UPDATE users SET last_portfolio_id = ? WHERE id = ?').run(portfolio.id, req.user.id);
    req.user.last_portfolio_id = portfolio.id;
  }
  stats.ensureWeeklySnapshots();
  // El día de trabajo de la cartera es el de su caja abierta: la caja NO
  // rueda a medianoche, así que con la caja abierta desde ayer esta
  // página sigue mostrando y trabajando ese día. Sin caja abierta, la
  // cartera queda en modo de consulta (solo lectura) con las cifras del
  // día calendario y el aviso de «Caja cerrada».
  const caja = stats.cajaAbierta(portfolio.id);
  const day = caja ? caja.day_key : todayKey();
  const s = stats.statsCartera(portfolio, day);
  const soloLectura = !caja;
  req.drawerData = { portfolio, s };
  // La lista se muestra completa: el buscador y los filtros de estado de hoy
  // trabajan en el navegador sobre las tarjetas (ver public/app.js).
  const activos = s.activosAhora;
  // Los condonados de hoy (saldo $0 por una condonación total de hoy) se
  // quedan visibles en la lista mientras el día está abierto, con su
  // leyenda de «Venta condonada» (Víctor, 2026-12-01). Al cerrar el día
  // salen de la lista y quedan solo en «Ya terminaron», como cualquier
  // terminado; su estado de cuenta sigue accesible desde ahí.
  const condonadosHoy = s.cerrado ? [] : s.terminadosHoy.filter(c => c.termino_motivo === 'condonacion');
  const idsCondonadosHoy = new Set(condonadosHoy.map(c => c.id));
  const listaClientes = activos.concat(condonadosHoy);
  const idsPagaron = new Set(s.pagos.map(p => p.client_id));
  const idsPagaronAdelanto = new Set(s.pagadosConAdelanto || []);
  const nPagaron = activos.filter(c => idsPagaron.has(c.id) || idsPagaronAdelanto.has(c.id)).length;
  const nNoPagaron = s.sinPago.length;
  const nSinRegistrar = s.sinRegistrar.length;
  const nCriticos = activos.filter(c => (s.faltasPorCliente[c.id] || 0) >= 2).length;
  // «Nuevos» cuenta igual que el data-nuevo de las tarjetas: altas de hoy y
  // clientes con desembolso de hoy (incluye redesembolsos).
  const idsDesembolsoHoy = new Set(s.desembolsos.map(d => d.client_id));
  const nNuevos = listaClientes.filter(c => c.created_at === day || idsDesembolsoHoy.has(c.id)).length;
  // Conteo del filtro «Condonaciones»: clientes de la lista con alguna
  // condonación registrada hoy (parcial o total). Se cuenta solo sobre la
  // lista visible, igual que el reconteo del navegador (data-cond).
  const idsLista = new Set(listaClientes.map(c => c.id));
  const nCondonaciones = new Set(s.condonaciones.filter(cd => idsLista.has(cd.client_id)).map(cd => cd.client_id)).size;
  // Dar de alta un cliente es otorgar un crédito: solo la cuenta maestra.
  // «Nueva Venta» (Víctor, 2026-12-02): el botón flotante «+» abre la
  // pantalla completa estilo la app de referencia, que REEMPLAZA al
  // formulario de alta anterior. Sección CLIENTE: el campo «Seleccionar
  // cliente» abre su propia pantalla con buscador, la tarjeta «Crear
  // cliente» y la lista de TODAS las personas registradas (de todas las
  // carteras, incluidas las sin crédito); elegir una enlaza la venta a
  // su registro (renovación, sin recapturar datos) y «Crear cliente»
  // abre el mismo formulario de datos personales del «+» de Clientes y
  // deja a la persona creada y seleccionada. Sección CONDICIONES: tipo
  // de cobro SEMANAL fijo (sin diario), fecha de la venta (día de la
  // caja, editable), primer cobro informativo (+7 días) y monto
  // otorgado; el pie trae el resumen en vivo (valor neto, interés 44%,
  // total y 8 cuotas). Guardar usa el MISMO endpoint y las mismas
  // reglas de siempre (POST /cartera/:id/clientes): solo cambia la
  // interfaz y el flujo (ver public/app.js).
  const agregarClienteHtml = (req.user.role !== 'admin' || soloLectura) ? '' : `
    <button type="button" class="fab" id="venta-add" aria-label="Nueva venta">+</button>
    <div class="mov-overlay" id="venta-overlay" hidden>
      <div class="mov-form-head">
        <button type="button" class="sheet-head-btn" id="venta-cancel">‹ Volver</button>
        <div class="mov-form-title">Nueva Venta</div>
        <button type="submit" form="form-venta" class="sheet-save">✓ Guardar</button>
      </div>
      <form method="post" action="/cartera/${portfolio.id}/clientes" id="form-venta">
        ${csrfField(req)}
        <input type="hidden" name="persona_id" id="venta-persona-id" value="">
        <input type="hidden" name="name" id="venta-name" value="">
        <input type="hidden" name="phone" id="venta-phone" value="">
        <input type="hidden" name="direccion" id="venta-direccion" value="">
        <input type="hidden" name="referencia_nombre" id="venta-ref-nombre" value="">
        <input type="hidden" name="referencia_telefono" id="venta-ref-telefono" value="">
        <input type="hidden" name="modo" value="credito">
        <div class="venta-sec">Cliente</div>
        <button type="button" class="venta-cliente-campo" id="venta-cliente-campo">
          <span class="venta-cliente-txt" id="venta-cliente-txt">👤 Seleccionar cliente</span>
          <span class="venta-cliente-flecha">›</span>
        </button>
        <div id="venta-cliente-detalle" class="venta-cliente-detalle" hidden></div>
        <p class="venta-aviso" id="venta-aviso" hidden></p>
        <div class="venta-sec">Condiciones</div>
        <div class="campo-card"><div class="campo-ico">📅</div><div class="campo-main"><div class="campo-label">Tipo de cobro</div><div class="campo-fijo">Semanal</div></div></div>
        <div class="campo-card"><div class="campo-ico">🗓️</div><div class="campo-main"><div class="campo-label">Fecha de la venta</div><input class="campo-input" type="date" name="fecha" id="venta-fecha" value="${day}"></div></div>
        <div class="campo-card"><div class="campo-ico">🔔</div><div class="campo-main"><div class="campo-label">Primer cobro</div><div class="campo-fijo" id="venta-primer-cobro">${esc(fmtFechaCorta(addDaysKey(day, 7)))}</div></div></div>
        <div class="campo-card"><div class="campo-ico">💵</div><div class="campo-main"><div class="campo-label">Monto otorgado $</div><input class="campo-input" type="number" name="monto" id="venta-monto" step="0.01" min="0" inputmode="decimal" placeholder="0.00"></div></div>
        <div class="venta-pie" id="venta-pie">
          <div class="venta-pie-row"><span>Valor neto</span><b id="vp-neto">$0.00</b></div>
          <div class="venta-pie-row"><span>Interés (44%)</span><b id="vp-interes">$0.00</b></div>
          <div class="venta-pie-row total"><span>Total a pagar</span><b id="vp-total">$0.00</b></div>
          <div class="venta-pie-row"><span>Cuotas</span><b id="vp-cuotas">8 cuotas de $0.00</b></div>
          <div class="venta-pie-row"><span>Primera cuota</span><b id="vp-primera">${esc(fmtFechaCorta(addDaysKey(day, 7)))}</b></div>
        </div>
        <button class="btn primary big" type="submit">Guardar venta</button>
      </form>
    </div>
    <div class="mov-overlay" id="selector-overlay" hidden>
      <div class="mov-form-head">
        <button type="button" class="sheet-head-btn" id="selector-cancel">‹ Volver</button>
        <div class="mov-form-title">Seleccionar cliente</div>
      </div>
      <div class="cc-search">
        <input type="search" id="sel-buscar" placeholder="Buscar cliente" autocomplete="off">
      </div>
      <button type="button" class="sel-crear-card" id="sel-crear">
        <span class="sel-crear-ico">➕</span>
        <span class="sel-crear-txt"><b>Crear cliente</b><span>Si no está en la lista, créalo aquí</span></span>
      </button>
      <div class="sel-lista" id="sel-lista"><p class="muted">Cargando clientes…</p></div>
    </div>
    <div class="mov-overlay" id="crear-overlay" hidden>
      <div class="mov-form-head">
        <button type="button" class="sheet-head-btn" id="crear-cancel">‹ Volver</button>
        <div class="mov-form-title">Crear cliente</div>
        <button type="button" class="sheet-save" id="crear-guardar">Guardar</button>
      </div>
      <form id="form-crear-persona" data-cartera="${portfolio.id}">
        <p class="muted">Solo los datos de la persona. Al guardar queda registrada y <b>seleccionada para esta venta</b>; el crédito se captura en la pantalla de la venta.</p>
        ${camposPersonaHtml({}, true)}
        <div id="crear-aviso" class="aviso-duplicado" hidden></div>
        <button class="btn primary big" type="button" id="crear-guardar-2">Guardar y seleccionar</button>
      </form>
    </div>`;
  // Los condonados de hoy no se repiten aquí: mientras el día está abierto
  // van en la lista principal con su leyenda (ver listaClientes).
  const terminadosLista = s.terminados.filter(c => !idsCondonadosHoy.has(c.id));
  const terminadosHtml = terminadosLista.length ? `
    <h2>Ya terminaron</h2>
    ${terminadosLista.map(c => `<div class="card client-card done"><strong>${esc(c.name)}</strong> <span class="muted">— ${c.termino_motivo === 'condonacion' ? 'crédito condonado el' : 'terminó el'} ${fmtFechaCorta(c.termino_day_key)}</span> <a class="btn small" href="/cliente/${c.id}/estado">Estado de cuenta</a></div>`).join('')}` : '';

  res.send(layout(req, portfolio.name, `
    <p><a href="/carteras">← Carteras</a></p>
    <div class="cartera-switch" id="cartera-switch">
      <button type="button" class="cartera-switch-btn" id="cartera-switch-btn" aria-haspopup="true" aria-expanded="false" aria-label="Cambiar de cartera"><span class="cartera-switch-nombre">${esc(portfolio.name)}</span><span class="cartera-switch-flecha">▾</span></button>
      <div class="cartera-switch-lista" id="cartera-switch-lista" hidden>
        ${auth.accessiblePortfolios(req.user).map(p => p.id === portfolio.id
          ? `<span class="cartera-switch-item actual"><span class="cs-check">✓</span>${esc(p.name)}</span>`
          : `<a class="cartera-switch-item" href="/cartera/${p.id}"><span class="cs-check"></span>${esc(p.name)}</a>`).join('')}
      </div>
    </div>
    <script>
    // Selector de cartera: su enlace vive AQUÍ, en la propia página, y no
    // en app.js (corrección 2026-12-02). Las páginas se sirven red-primero
    // (siempre frescas), pero app.js viaja en el caché del service worker
    // y puede llegar una versión vieja junto con el HTML nuevo: en el
    // iPhone de Víctor el botón quedaba sin ningún enlace y los toques
    // solo hacían el zoom de doble toque de iOS, sin desplegar la lista.
    // Este script se enlaza ANTES que app.js y usa
    // stopImmediatePropagation, así que aunque un app.js viejo en caché
    // también enlace el botón, el estado cambia una sola vez por toque.
    (function () {
      var btn = document.getElementById('cartera-switch-btn');
      var lista = document.getElementById('cartera-switch-lista');
      var wrap = document.getElementById('cartera-switch');
      if (!btn || !lista) return;
      function poner(abrir) {
        lista.hidden = !abrir;
        btn.setAttribute('aria-expanded', abrir ? 'true' : 'false');
        if (wrap) wrap.classList.toggle('abierto', abrir);
      }
      btn.addEventListener('click', function (e) {
        e.stopImmediatePropagation();
        e.stopPropagation();
        poner(lista.hidden);
      });
      lista.addEventListener('click', function (e) { e.stopPropagation(); });
      document.addEventListener('click', function () { poner(false); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') poner(false); });
    })();
    </script>
    <p class="muted">${esc(fmtFechaLarga(day))} · Día de cobranza: <b>${diaCobranzaNombre(portfolio)}</b> · ${caja ? `<b>🟢 Caja abierta desde ${esc(fmtFechaHora(caja.opened_at))}</b>` : s.cerrado ? '<b>Día cerrado ✔</b>' : '<b>🔒 Caja cerrada</b>'}</p>
    ${soloLectura ? `<div class="card caja-cerrada-aviso"><b>🔒 Caja cerrada.</b> <span>Esta cartera está en modo de consulta: no se pueden registrar pagos, marcas ni movimientos hasta que se abra la caja. ${req.user.role === 'admin' ? 'Ábrela desde <b>Resumen de carteras</b>.' : 'Víctor la abre desde su panel de carteras.'}</span></div>` : ''}
    <div class="formas-strip">💵 En efectivo hoy: <b data-forma="efectivo">${fmtMoney(s.recaudadoEfectivo)}</b> <span class="formas-sep">·</span> 🏦 Por transferencia hoy: <b data-forma="transferencia">${fmtMoney(s.recaudadoTransferencia)}</b></div>
    <div class="actions-row">
      <a class="btn" href="/cartera/${portfolio.id}/corte">Corte del día</a>
    </div>

${agregarClienteHtml}

    <h2>Clientes (${listaClientes.length})</h2>
    <div class="sticky-tools">
      <div class="cc-search">
        <input type="search" id="buscar-cliente" placeholder="Buscar cliente..." value="${esc(req.query.q || '')}" autocomplete="off">
      </div>
      <div class="chips-row" id="chips-filtro">
        <button type="button" class="fchip active" data-filter="todos">Todos <b data-count="todos">${listaClientes.length}</b></button>
        <button type="button" class="fchip" data-filter="pagado">Pagaron <b data-count="pagado">${nPagaron}</b></button>
        <button type="button" class="fchip" data-filter="nopago">No pagaron <b data-count="nopago">${nNoPagaron}</b></button>
        <button type="button" class="fchip" data-filter="sin-registrar">Sin registrar <b data-count="sin-registrar">${nSinRegistrar}</b></button>
        <button type="button" class="fchip nuevo" data-filter="nuevos">Nuevos <b data-count="nuevos">${nNuevos}</b></button>
        <button type="button" class="fchip cond" data-filter="condonaciones">Condonaciones <b data-count="condonaciones">${nCondonaciones}</b></button>
        <button type="button" class="fchip crit" data-filter="criticos">Críticos <b data-count="criticos">${nCriticos}</b></button>
      </div>
    </div>
    <div id="lista-clientes">
    ${listaClientes.map(c => clienteCardHtml(req, c, s, soloLectura)).join('') || '<p class="muted">Sin clientes.</p>'}
    </div>
    <p class="muted" id="sin-resultados" hidden>Ningún cliente coincide con el filtro.</p>
    ${terminadosHtml}
    <div class="sheet-overlay" id="sheet-overlay" hidden></div>
    <div class="sheet" id="client-sheet" hidden>
      <div class="sheet-head">
        <button type="button" class="sheet-head-btn" id="sheet-back" hidden>‹ Volver</button>
        <div class="sheet-titles"><div class="sheet-title" id="sheet-title"></div><div class="sheet-sub" id="sheet-sub"></div></div>
        <button type="button" class="sheet-x" id="sheet-close" aria-label="Cerrar">✕</button>
        <button type="button" class="sheet-save" id="sheet-save" hidden>Guardar</button>
      </div>
      <div class="sheet-body" id="sheet-body"></div>
      <button type="button" class="sheet-cancel" id="sheet-cancel">Cancelar</button>
    </div>
  `));
});

// ================= Acciones de cliente =================
// Foto de una persona: la suya si la trae, o la de su crédito más
// reciente que tenga foto (la foto se captura por cliente en Editar).
function fotoDePersona(p) {
  if (p.foto) return p.foto;
  const row = db.prepare(`SELECT foto FROM clients WHERE persona_id = ? AND foto IS NOT NULL
                          ORDER BY fecha_desembolso DESC, id DESC LIMIT 1`).get(p.id);
  return row ? row.foto : null;
}
// Forma de una persona para los buscadores (renovaciones y la pantalla
// «Seleccionar cliente» de Nueva Venta): en qué carteras ha estado, si
// tiene un crédito activo ahora (aviso, no bloqueo: puede ser el caso
// en que el saldo anterior se descuenta del nuevo desembolso) y si aún
// no tiene ningún crédito («Sin crédito», registrada desde «Clientes»).
function personaBuscador(p) {
  const creditos = creditosDePersona(p.id, 0);
  const activo = creditos.find(cr => cr.activo);
  return {
    id: p.id,
    nombre: p.nombre,
    phone: p.phone || '',
    direccion: p.direccion || '',
    referencia: p.referencia || '',
    referencia_nombre: p.referencia_nombre || '',
    referencia_telefono: p.referencia_telefono || '',
    tieneFoto: !!fotoDePersona(p),
    carteras: [...new Set(creditos.map(cr => cr.cartera))],
    numCreditos: creditos.length,
    activoEn: activo ? activo.cartera : null,
    sinCredito: creditos.length === 0,
    registradaEn: p.portfolio_id
      ? (db.prepare('SELECT name FROM portfolios WHERE id = ?').get(p.portfolio_id) || {}).name || null
      : null,
  };
}
// Buscador de personas ya registradas: filtra en vivo por nombre (sin
// acentos ni mayúsculas) o por teléfono. Solo la cuenta maestra: es
// parte del alta. Sin texto (q vacío) devuelve la lista COMPLETA: es
// la que pinta la pantalla «Seleccionar cliente». Con ?cartera=:id la
// lista se limita a las personas DE ESA CARTERA (las que tienen al
// menos un crédito ahí, más las «sin crédito» registradas desde esa
// cartera): es el alcance que usa «Nueva Venta», para que al vender en
// una cartera no salgan las personas exclusivas de otra.
app.get('/api/personas', auth.requireLogin, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Solo la cuenta maestra.' });
  const crudo = String(req.query.q || '');
  const q = normalizarTexto(crudo);
  const qTel = crudo.replace(/\D/g, '');
  let personas = db.prepare('SELECT * FROM personas ORDER BY nombre COLLATE NOCASE ASC').all();
  const carteraId = Number(req.query.cartera) || null;
  if (carteraId) {
    personas = personas.filter(p => {
      const creditos = creditosDePersona(p.id, 0);
      if (creditos.some(cr => cr.portfolio_id === carteraId)) return true;
      return creditos.length === 0 && p.portfolio_id === carteraId;
    });
  }
  if (!crudo.trim()) return res.json(personas.slice(0, 500).map(personaBuscador));
  if (q.length < 2 && qTel.length < 3) return res.json([]);
  const salida = [];
  for (const p of personas) {
    const coincideNombre = q.length >= 2 && normalizarTexto(p.nombre).includes(q);
    const coincideTel = qTel.length >= 3 && p.phone && String(p.phone).replace(/\D/g, '').includes(qTel);
    if (!coincideNombre && !coincideTel) continue;
    salida.push(personaBuscador(p));
    if (salida.length >= 15) break;
  }
  res.json(salida);
});
// Crear una persona desde «Crear cliente» de la pantalla «Seleccionar
// cliente» (Nueva Venta): las MISMAS reglas del alta de persona de
// «Clientes» (nombre y dirección compuestos, asociada a la cartera,
// anti-duplicados), pero responde JSON para dejarla seleccionada en la
// venta sin recargar la página. NO mueve dinero: no exige caja abierta.
app.post('/api/personas', auth.requireLogin, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Solo la cuenta maestra.' });
  const portfolioId = Number(req.body.portfolio_id) || null;
  const portfolio = portfolioId ? db.prepare('SELECT * FROM portfolios WHERE id = ?').get(portfolioId) : null;
  const nombreCompleto = componerNombre(req.body.nombre, req.body.apellido);
  if (!nombreCompleto || !String(req.body.nombre || '').trim() || !String(req.body.apellido || '').trim()) {
    return res.status(400).json({ error: 'El nombre y el apellido son obligatorios.' });
  }
  const norm = normalizarTexto(nombreCompleto);
  const existe = db.prepare('SELECT * FROM personas').all().find(p => normalizarTexto(p.nombre) === norm);
  if (existe) {
    return res.status(409).json({
      error: `Ya existe una persona registrada como «${existe.nombre}». No se creó un registro doble.`,
      existente: personaBuscador(existe),
    });
  }
  const r = db.prepare(`INSERT INTO personas (nombre, phone, direccion, referencia, referencia_nombre, referencia_telefono, foto, created_at, portfolio_id)
              VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
    .run(nombreCompleto, txtLimpio(req.body.phone),
      componerDireccion(req.body.calle, req.body.colonia, req.body.municipio),
      txtLimpio(req.body.referencia), txtLimpio(req.body.referencia_nombre), txtLimpio(req.body.referencia_telefono),
      todayKey(), portfolio ? portfolio.id : null);
  const nueva = db.prepare('SELECT * FROM personas WHERE id = ?').get(Number(r.lastInsertRowid));
  logActividad(req.user, 'Registró una persona sin crédito', `${nombreCompleto}${portfolio ? ` (${portfolio.name})` : ''} — desde Nueva Venta`, portfolio ? { portfolioId: portfolio.id } : {});
  res.status(201).json(personaBuscador(nueva));
});
// Foto de una persona registrada (la misma que trae su crédito más
// reciente), para mostrarla al elegirla en el buscador de renovaciones.
app.get('/persona/:id/foto', auth.requireLogin, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  const p = db.prepare('SELECT * FROM personas WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.status(404).send('Sin foto');
  const foto = fotoDePersona(p);
  if (!foto) return res.status(404).send('Sin foto');
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(foto);
  if (!m) return res.status(404).send('Sin foto');
  res.set('Content-Type', m[1]);
  res.set('Cache-Control', 'private, max-age=300');
  res.send(Buffer.from(m[2], 'base64'));
});

app.post('/cartera/:id/clientes', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  // Dar de alta un cliente es otorgar un crédito nuevo: solo la cuenta maestra.
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  // Y exige la caja abierta de la cartera: el alta es un desembolso del
  // día de trabajo (el de la caja), no del día calendario.
  const diaCaja = stats.diaDeTrabajo(portfolio.id);
  if (!diaCaja) return res.redirect(back(`/cartera/${portfolio.id}`, { err: MSJ_SIN_CAJA }));
  const { name, phone, modo } = req.body;
  if (!name || !String(name).trim()) return res.redirect(back(`/cartera/${portfolio.id}`, { err: 'El nombre es obligatorio.' }));
  let data;
  if (modo === 'lista') {
    const saldo = parsePesosToCents(req.body.saldo);
    const cuota = parsePesosToCents(req.body.cuota);
    const cuotas = Number(req.body.cuotas);
    if (!saldo || !cuota || !Number.isFinite(cuotas) || cuotas <= 0) {
      return res.redirect(back(`/cartera/${portfolio.id}`, { err: 'Revisa los datos de la lista: saldo, cuota y pagos por cobrar.' }));
    }
    data = { fecha: req.body.fecha_lista || diaCaja, cuotas, saldo, cuota, monto: null };
  } else {
    const monto = parsePesosToCents(req.body.monto);
    if (!monto) return res.redirect(back(`/cartera/${portfolio.id}`, { err: 'Escribe el monto otorgado.' }));
    const c = creditoDesdeMonto(monto);
    data = { fecha: req.body.fecha || diaCaja, cuotas: c.cuotas, saldo: c.saldoCents, cuota: c.cuotaCents, monto };
  }
  // Persona del cliente: si el alta eligió un registro existente en el
  // buscador de renovaciones, el crédito nuevo queda ENLAZADO a esa
  // persona (y hereda su foto); si no, se crea la persona con los datos
  // capturados. Así los créditos de una misma persona se ven juntos en su
  // historial y no se duplica su registro por un error de dedo.
  const nombreAlta = String(name).trim();
  const telAlta = String(phone || '').trim() || null;
  const dirAlta = String(req.body.direccion || '').trim() || null;
  const refNomAlta = String(req.body.referencia_nombre || '').trim() || null;
  const refTelAlta = String(req.body.referencia_telefono || '').trim() || null;
  const personaElegida = Number(req.body.persona_id) || null;
  let nuevoClienteId = null;
  let esRenovacion = false;
  db.tx(() => {
    let personaId = null;
    let fotoAlta = null;
    const persona = personaElegida
      ? db.prepare('SELECT * FROM personas WHERE id = ?').get(personaElegida)
      : null;
    if (persona) {
      personaId = persona.id;
      esRenovacion = true;
      fotoAlta = persona.foto || null;
      // El registro de la persona se refresca con los datos capturados en
      // esta alta cuando traen algo (el buscador mostrará lo más nuevo).
      db.prepare(`UPDATE personas SET phone = COALESCE(?, phone), direccion = COALESCE(?, direccion),
                  referencia_nombre = COALESCE(?, referencia_nombre), referencia_telefono = COALESCE(?, referencia_telefono)
                  WHERE id = ?`)
        .run(telAlta, dirAlta, refNomAlta, refTelAlta, persona.id);
    } else {
      const r = db.prepare(`INSERT INTO personas (nombre, phone, direccion, referencia_nombre, referencia_telefono, foto, created_at)
                            VALUES (?, ?, ?, ?, ?, NULL, ?)`)
        .run(nombreAlta, telAlta, dirAlta, refNomAlta, refTelAlta, todayKey());
      personaId = Number(r.lastInsertRowid);
    }
    const infoAlta = db.prepare(`INSERT INTO clients (portfolio_id, name, phone, direccion, referencia_nombre, referencia_telefono, foto, persona_id, fecha_desembolso, cuotas_restantes, saldo_cents, cuota_cents, monto_otorgado_cents, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(portfolio.id, nombreAlta, telAlta, dirAlta, refNomAlta, refTelAlta, fotoAlta, personaId, data.fecha, data.cuotas, data.saldo, data.cuota, data.monto, diaCaja);
    nuevoClienteId = Number(infoAlta.lastInsertRowid);
    // Un crédito nuevo otorgado también es un desembolso: se registra en
    // disbursements para que cuente en «Desembolsado hoy», en el filtro
    // «Nuevos» de la lista y en el corte del día. Su day_key es el día de
    // la caja abierta (la fecha de desembolso del crédito es data.fecha).
    // El modo «lista» no trae monto otorgado (es una carga de datos, no
    // un desembolso) y no genera registro.
    if (data.monto) {
      db.prepare(`INSERT INTO disbursements (client_id, portfolio_id, day_key, monto_cents, saldo_cents, cuota_cents, cuotas, fecha_desembolso, prev_cuota_cents, prev_saldo_cents, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, datetime('now'))`)
        .run(nuevoClienteId, portfolio.id, diaCaja, data.monto, data.saldo, data.cuota, data.cuotas, data.fecha);
    }
  });
  logActividad(req.user, esRenovacion ? 'Agregó un cliente (renovación)' : 'Agregó un cliente',
    `${nombreAlta} (${portfolio.name})${esRenovacion ? ' — enlazado a su registro anterior' : ''}`, { portfolioId: portfolio.id });
  res.redirect(back(`/cartera/${portfolio.id}`, { msg: esRenovacion ? `Cliente agregado (renovación): ${nombreAlta}` : `Cliente agregado: ${nombreAlta}` }));
});

app.get('/cliente/:id/editar', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  // Asesores: el formulario solo trae los datos de contacto del Directorio.
  // Los datos del crédito (nombre, saldo, cuota, pagos, fecha) no se muestran
  // como campos y el servidor tampoco acepta cambios a ellos de un asesor.
  if (req.user.role !== 'admin') {
    return res.send(layout(req, 'Datos de contacto', `
    <p><a href="/cartera/${c.portfolio_id}/directorio">← Volver a Clientes</a></p>
    <h1>Datos de contacto</h1>
    <p class="muted">Cliente: <b>${esc(c.name)}</b>. Aquí solo se actualizan la dirección, el WhatsApp y la referencia del cliente; los datos de su crédito los maneja la oficina.</p>
    <div class="card">
      <form method="post" action="/cliente/${c.id}/editar">
        ${csrfField(req)}
        <input type="hidden" name="volver" value="directorio">
        <label>Teléfono WhatsApp<input name="phone" value="${esc(c.phone || '')}" inputmode="tel"></label>
        <label>Dirección<input name="direccion" value="${esc(c.direccion || '')}"></label>
        <label>Nombre de la referencia<input name="referencia_nombre" value="${esc(c.referencia_nombre || '')}"></label>
        <label>Teléfono de la referencia<input name="referencia_telefono" value="${esc(c.referencia_telefono || '')}" inputmode="tel"></label>
        <button class="btn primary" type="submit">Guardar datos de contacto</button>
      </form>
    </div>
    ${fotoClienteHtml(req, c, 'directorio')}
    ${ubicacionClienteHtml(req, c, 'directorio')}`));
  }
  const desdeDirectorio = req.query.volver === 'directorio';
  const urlVolver = desdeDirectorio ? `/cartera/${c.portfolio_id}/directorio` : `/cartera/${c.portfolio_id}`;
  const campoVolver = desdeDirectorio ? '<input type="hidden" name="volver" value="directorio">' : '';
  res.send(layout(req, 'Editar cliente', `
    <p><a href="${urlVolver}">← Volver ${desdeDirectorio ? 'a Clientes' : 'a la cartera'}</a></p>
    <h1>Editar cliente</h1>
    <div class="card">
      <form method="post" action="/cliente/${c.id}/editar">
        ${csrfField(req)}
        ${campoVolver}
        <label>Nombre completo<input name="name" value="${esc(c.name)}" required></label>
        <label>Teléfono WhatsApp<input name="phone" value="${esc(c.phone || '')}" inputmode="tel"></label>
        <label>Dirección<input name="direccion" value="${esc(c.direccion || '')}"></label>
        <label>Nombre de la referencia<input name="referencia_nombre" value="${esc(c.referencia_nombre || '')}"></label>
        <label>Teléfono de la referencia<input name="referencia_telefono" value="${esc(c.referencia_telefono || '')}" inputmode="tel"></label>
        <label>Fecha de desembolso<input type="date" name="fecha" value="${esc(c.fecha_desembolso)}" required></label>
        <label>Pagos por cobrar<input type="number" name="cuotas" step="0.00001" min="0" value="${c.cuotas_restantes}" required></label>
        <label>Saldo restante $<input type="number" name="saldo" step="0.01" min="0" value="${(c.saldo_cents / 100).toFixed(2)}" required></label>
        <label>Cuota semanal $<input type="number" name="cuota" step="0.01" min="0" value="${(c.cuota_cents / 100).toFixed(2)}" required></label>
        <button class="btn primary" type="submit">Guardar cambios</button>
      </form>
      <form method="post" action="/cliente/${c.id}/eliminar" onsubmit="return confirm('¿Eliminar a ${esc(c.name)}? Se borrarán también sus pagos y registros.')">
        ${csrfField(req)}
        ${campoVolver}
        <button class="btn danger" type="submit">Eliminar cliente</button>
      </form>
    </div>
    ${fotoClienteHtml(req, c, desdeDirectorio ? 'directorio' : '')}
    ${ubicacionClienteHtml(req, c, desdeDirectorio ? 'directorio' : '')}`));
});
app.post('/cliente/:id/editar', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  // Los asesores solo pueden actualizar los datos de contacto del Directorio.
  // Cualquier campo de crédito que venga en el envío se ignora por completo.
  if (req.user.role !== 'admin') {
    db.prepare('UPDATE clients SET phone = ?, direccion = ?, referencia_nombre = ?, referencia_telefono = ? WHERE id = ?')
      .run(String(req.body.phone || '').trim() || null,
        String(req.body.direccion || '').trim() || null,
        String(req.body.referencia_nombre || '').trim() || null,
        String(req.body.referencia_telefono || '').trim() || null,
        c.id);
    logActividad(req.user, 'Actualizó datos de contacto', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
    return res.redirect(back(`/cartera/${c.portfolio_id}/directorio`, { msg: 'Datos de contacto actualizados.' }));
  }
  const saldo = parsePesosToCents(req.body.saldo);
  const cuota = parsePesosToCents(req.body.cuota);
  const cuotas = Number(req.body.cuotas);
  const desdeDirectorio = req.body.volver === 'directorio';
  if (!req.body.name.trim() || saldo === null || cuota === null || !Number.isFinite(cuotas) || cuotas < 0) {
    const q = new URLSearchParams({ err: 'Revisa los datos del cliente.' });
    if (desdeDirectorio) q.set('volver', 'directorio');
    return res.redirect(`/cliente/${c.id}/editar?${q.toString()}`);
  }
  db.prepare('UPDATE clients SET name = ?, phone = ?, direccion = ?, referencia_nombre = ?, referencia_telefono = ?, fecha_desembolso = ?, cuotas_restantes = ?, saldo_cents = ?, cuota_cents = ? WHERE id = ?')
    .run(req.body.name.trim(), String(req.body.phone || '').trim() || null,
      String(req.body.direccion || '').trim() || null,
      String(req.body.referencia_nombre || '').trim() || null,
      String(req.body.referencia_telefono || '').trim() || null,
      req.body.fecha, cuotas, saldo, cuota, c.id);
  logActividad(req.user, 'Editó los datos del cliente', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
  res.redirect(back(desdeDirectorio ? `/cartera/${c.portfolio_id}/directorio` : `/cartera/${c.portfolio_id}`, { msg: 'Cliente actualizado.' }));
});
// ---------- Foto del cliente (identificación en tarjeta y Directorio) ----------
// La foto es un dato de identificación, como los de contacto: la captura el
// asesor en campo o la cuenta maestra. El navegador la reduce a 480px antes
// de subirla y viaja como data URI en un campo oculto; se guarda en la BD.
function fotoClienteHtml(req, c, volver) {
  const volverInput = volver ? `<input type="hidden" name="volver" value="${esc(volver)}">` : '';
  const actual = c.foto
    ? `<img class="foto-actual" src="/cliente/${c.id}/foto" alt="Foto de ${esc(c.name)}">`
    : `<div class="foto-actual foto-vacia">${esc(inicialesNombre(c.name))}</div>`;
  return `<div class="card foto-card">
    <h2>Foto del cliente</h2>
    <div class="foto-flex">
      ${actual}
      <div class="foto-acciones">
        <form method="post" action="/cliente/${c.id}/foto" class="foto-form">
          ${csrfField(req)}
          ${volverInput}
          <label class="btn small">Tomar o elegir foto<input type="file" accept="image/*" class="foto-input" hidden></label>
          <input type="hidden" name="foto_data" class="foto-data">
          <img class="foto-preview" alt="Vista previa de la foto" hidden>
          <button class="btn small primary foto-guardar" type="submit" disabled>Guardar foto</button>
          <p class="muted">La foto aparece en la tarjeta del cliente y en el Directorio, para identificarlo mejor.</p>
        </form>
        ${c.foto ? `<form method="post" action="/cliente/${c.id}/foto" onsubmit="return confirm('¿Quitar la foto de este cliente?')">${csrfField(req)}${volverInput}<input type="hidden" name="quitar" value="1"><button class="btn small danger" type="submit">Quitar foto</button></form>` : ''}
      </div>
    </div>
  </div>`;
}

// ---------- Ubicación del cliente (punto GPS de su domicilio) ----------
// Se captura con el GPS del celular estando en el domicilio; sirve para la
// ruta en mapa y para «Cómo llegar». La guardan asesores y cuenta maestra.
function ubicacionClienteHtml(req, c, volver) {
  const volverInput = volver ? `<input type="hidden" name="volver" value="${esc(volver)}">` : '';
  const estado = c.lat
    ? `<p>Ubicación guardada${c.ubicacion_en ? ` el ${fmtFechaCorta(String(c.ubicacion_en).slice(0, 10))}` : ''}. <a target="_blank" rel="noopener" href="${mapaLink(c.lat, c.lng)}">Ver en el mapa</a></p>`
    : '<p class="muted">Este cliente aún no tiene ubicación guardada.</p>';
  return `<div class="card">
    <h2>Ubicación del cliente</h2>
    ${estado}
    <form method="post" action="/cliente/${c.id}/ubicacion" class="ubicacion-form">
      ${csrfField(req)}
      ${volverInput}
      <input type="hidden" name="lat" class="ubi-lat">
      <input type="hidden" name="lng" class="ubi-lng">
      <button class="btn small primary" type="submit">Guardar mi ubicación actual como la del cliente</button>
      <p class="muted">Hazlo estando en el domicilio del cliente: el celular toma el punto GPS de donde estás parado.</p>
    </form>
  </div>`;
}

app.get('/cliente/:id/foto', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  if (!c.foto) return res.status(404).send('Sin foto');
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(c.foto);
  if (!m) return res.status(404).send('Sin foto');
  res.set('Content-Type', m[1]);
  res.set('Cache-Control', 'private, max-age=300');
  res.send(Buffer.from(m[2], 'base64'));
});

app.post('/cliente/:id/foto', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const volver = req.body.volver === 'directorio' ? 'directorio' : '';
  const destino = volver ? `/cliente/${c.id}/editar?volver=directorio` : `/cliente/${c.id}/editar`;
  if (req.body.quitar) {
    db.prepare('UPDATE clients SET foto = NULL WHERE id = ?').run(c.id);
    logActividad(req.user, 'Quitó la foto del cliente', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
    return res.redirect(back(destino, { msg: 'Foto eliminada.' }));
  }
  const data = String(req.body.foto_data || '');
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data) || data.length > 900000) {
    return res.redirect(back(destino, { err: 'No se pudo guardar la foto. Elige una imagen válida.' }));
  }
  db.prepare('UPDATE clients SET foto = ? WHERE id = ?').run(data, c.id);
  logActividad(req.user, 'Actualizó la foto del cliente', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
  res.redirect(back(destino, { msg: 'Foto guardada.' }));
});

app.post('/cliente/:id/ubicacion', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const volver = req.body.volver === 'directorio' ? 'directorio' : '';
  const destino = volver ? `/cliente/${c.id}/editar?volver=directorio` : `/cliente/${c.id}/editar`;
  const coords = coordsDe(req);
  if (!coords.lat) return res.redirect(back(destino, { err: 'No llegó la ubicación del celular. Activa el GPS y acepta el permiso de ubicación.' }));
  db.prepare("UPDATE clients SET lat = ?, lng = ?, ubicacion_en = datetime('now') WHERE id = ?").run(coords.lat, coords.lng, c.id);
  logActividad(req.user, 'Guardó la ubicación del cliente', c.name, { portfolioId: c.portfolio_id, clientId: c.id, lat: coords.lat, lng: coords.lng });
  res.redirect(back(destino, { msg: 'Ubicación del cliente guardada.' }));
});

app.post('/cliente/:id/eliminar', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  // Eliminar un cliente borra su crédito y su historial: solo la cuenta maestra.
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  db.prepare('DELETE FROM clients WHERE id = ?').run(c.id);
  logActividad(req.user, 'Eliminó un cliente', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
  const destino = req.body.volver === 'directorio' ? `/cartera/${c.portfolio_id}/directorio` : `/cartera/${c.portfolio_id}`;
  res.redirect(back(destino, { msg: 'Cliente eliminado.' }));
});

// Aplica un pago al saldo del cliente EN EL MOMENTO del registro (Víctor lo
// pidió el 2026-12-01 para que no haya confusiones con los clientes: antes
// el saldo bajaba hasta que se cerraba el día). Devuelve el saldo y las
// cuotas de ANTES del pago, que se guardan en el renglón del pago para
// poder revertirlo exacto si el pago se quita el mismo día. El saldo baja
// por el monto (sin pasar de $0) y las cuotas que faltan se recalculan del
// saldo (saldo ÷ cuota, con decimales cuando el pago fue parcial), que es
// la misma convención de la lista de clientes: así un pago que cubre
// varias cuotas (adelanto) las descuenta todas, y si el saldo llega a $0
// el cliente termina ese día.
function aplicarPagoAlCliente(c, amount, dayKey) {
  const saldoAntes = c.saldo_cents;
  const cuotasAntes = c.cuotas_restantes;
  const saldo = Math.max(0, saldoAntes - amount);
  let cuotas = saldo === 0 ? 0 : Math.round((saldo / c.cuota_cents) * 100) / 100;
  let termino = c.termino_day_key;
  if (saldo === 0) termino = dayKey;
  db.prepare('UPDATE clients SET saldo_cents = ?, cuotas_restantes = ?, termino_day_key = ? WHERE id = ?')
    .run(saldo, cuotas, termino, c.id);
  return { saldoAntes, cuotasAntes };
}

// Aplica una condonación al saldo del cliente EN EL MOMENTO, con la misma
// mecánica de un pago (el saldo baja por el monto sin pasar de $0 y las
// cuotas que faltan se recalculan del saldo), pero el dinero NUNCA entró:
// no se crea ningún pago ni movimiento de caja. Si el saldo llega a $0 el
// cliente termina ese día y su término queda marcado como condonación,
// para que el estado lo muestre «Crédito condonado» y no «terminó de
// pagar». Devuelve el saldo y las cuotas de ANTES, que se guardan en el
// renglón de la condonación.
function aplicarCondonacionAlCliente(c, amount, dayKey) {
  const saldoAntes = c.saldo_cents;
  const cuotasAntes = c.cuotas_restantes;
  const saldo = Math.max(0, saldoAntes - amount);
  const cuotas = saldo === 0 ? 0 : Math.round((saldo / c.cuota_cents) * 100) / 100;
  if (saldo === 0) {
    db.prepare('UPDATE clients SET saldo_cents = ?, cuotas_restantes = ?, termino_day_key = ?, termino_motivo = ? WHERE id = ?')
      .run(saldo, cuotas, dayKey, 'condonacion', c.id);
  } else {
    db.prepare('UPDATE clients SET saldo_cents = ?, cuotas_restantes = ? WHERE id = ?')
      .run(saldo, cuotas, c.id);
  }
  return { saldoAntes, cuotasAntes };
}

// Condonar deuda (Víctor, 2026-12-01): sirve para sacar una venta cuando
// al cliente se le descuenta un pago o dos de su nuevo desembolso. La
// deuda baja (o queda en 0) pero ese dinero no entró, así que la
// condonación vive en su propia tabla y NO cuenta en lo recaudado, en el
// desglose efectivo/transferencia, en la caja ni en la conciliación. El
// cliente condonado a $0 sale de las ventas activas al cerrar el día,
// como cualquier cliente terminado, y su historial queda guardado igual.
// Requiere internet (no entra al modo sin conexión), como los desembolsos.
app.post('/cliente/:id/condonar', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  // Condonar deuda es facultad solo de la cuenta maestra (Víctor lo
  // confirmó el 2026-12-01), igual que registrar desembolsos: el asesor
  // ni ve la opción en la hoja ni puede usar la ruta directamente.
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  // La condonación es un registro del día de trabajo: exige caja abierta
  // y queda con el day_key de la caja.
  const day = stats.diaDeTrabajo(c.portfolio_id);
  const destino = `/cartera/${c.portfolio_id}`;
  if (!day) return res.redirect(back(destino, { err: MSJ_SIN_CAJA }));
  if (c.termino_day_key) return res.redirect(back(destino, { err: 'Este cliente ya terminó; no tiene deuda que condonar.' }));
  let amount = parsePesosToCents(req.body.monto);
  if (!amount || amount <= 0) return res.redirect(back(destino, { err: 'Escribe el monto a condonar.' }));
  if (amount > c.saldo_cents) amount = c.saldo_cents;
  const descripcion = String(req.body.descripcion || '').trim().slice(0, 200) || null;
  let saldoDespues = 0;
  db.tx(() => {
    const antes = aplicarCondonacionAlCliente(c, amount, day);
    saldoDespues = Math.max(0, c.saldo_cents - amount);
    db.prepare('INSERT INTO condonaciones (client_id, portfolio_id, day_key, amount_cents, descripcion, user_id, saldo_antes_cents, cuotas_antes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(c.id, c.portfolio_id, day, amount, descripcion, req.user.id, antes.saldoAntes, antes.cuotasAntes);
  });
  // Igual que un pago: condonar quita la marca de «No dio pago» de hoy.
  db.prepare('DELETE FROM no_payments WHERE client_id = ? AND day_key = ?').run(c.id, day);
  logActividad(req.user, 'Condonó deuda', `${c.name}: ${fmtMoney(amount)}${descripcion ? ` · ${descripcion}` : ''}`, { portfolioId: c.portfolio_id, clientId: c.id });
  res.redirect(back(destino, { msg: `Deuda condonada a ${c.name}: ${fmtMoney(amount)}. Su saldo quedó en ${fmtMoney(saldoDespues)} (ese dinero no entró a la caja).` }));
});

// ================= Adelanto (Víctor, 2026-12-02) =================
// Dinero que el cliente deja pagado HOY pero que NO es pago del día: se
// usa cuando al desembolsar se le descuenta el primer pago, o cuando un
// día paga doble y el siguiente cobro ya no le toca pagar. Al registrarlo:
// el saldo y las cuotas NO se mueven, el cliente NO queda pagado hoy y el
// monto NO cuenta en el recaudo ni en la conciliación del día; el dinero
// SÍ entra a la caja del día como ingreso (Movimientos lo lista como
// «Adelanto · {cliente}» y el cuadre lo suma). El adelanto queda pendiente
// y se aplica al abrir la siguiente caja de la cartera (ver
// aplicarAdelantosAlAbrir). Lo registran asesor y cuenta maestra, como
// los pagos, y viaja en la cola del modo sin conexión con sus reglas.
app.post('/cliente/:id/adelanto', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const wantsJson = String(req.body.ajax || '') === '1' || String(req.headers.accept || '').includes('application/json');
  const fail = (msg) => wantsJson
    ? res.status(400).json({ ok: false, error: msg })
    : res.redirect(back(`/cartera/${c.portfolio_id}`, { err: msg }));
  // El adelanto se registra en el día de trabajo (el de la caja abierta);
  // sin caja abierta no se registra nada, como los pagos.
  const day = stats.diaDeTrabajo(c.portfolio_id);
  if (!day) return fail(MSJ_SIN_CAJA);
  if (c.termino_day_key) return fail('Este cliente ya terminó de pagar.');
  let amount = parsePesosToCents(req.body.monto);
  if (!amount || amount <= 0) return fail('Escribe el monto del adelanto.');
  if (amount > c.saldo_cents) amount = c.saldo_cents;
  const coords = coordsDe(req);
  const metodo = req.body.metodo === 'transferencia' ? 'transferencia' : 'efectivo';
  const descripcion = String(req.body.descripcion || '').trim().slice(0, 200) || null;
  // El saldo NO se toca: el adelanto nace «pendiente» de aplicar.
  const info = db.prepare('INSERT INTO adelantos (client_id, portfolio_id, day_key, amount_cents, metodo, descripcion, user_id, lat, lng) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(c.id, c.portfolio_id, day, amount, metodo, descripcion, req.user.id, coords.lat, coords.lng);
  logActividad(req.user, 'Adelanto registrado', `${c.name}: ${fmtMoney(amount)}${metodo === 'transferencia' ? ' · Transferencia' : ''}`, { portfolioId: c.portfolio_id, clientId: c.id, lat: coords.lat, lng: coords.lng });
  const carteraAdelanto = db.prepare('SELECT name FROM portfolios WHERE id = ?').get(c.portfolio_id);
  push.avisarAdelanto({ portfolioId: c.portfolio_id, portfolioNombre: carteraAdelanto ? carteraAdelanto.name : 'Cartera', clienteNombre: c.name, monto: amount, metodo, usuarioQueRegistro: req.user }).catch(() => {});
  if (wantsJson) {
    const portfolio = db.prepare('SELECT * FROM portfolios WHERE id = ?').get(c.portfolio_id);
    const s = stats.statsCartera(portfolio, day);
    const cuadreAdelanto = cuadreCaja(portfolio.id, day, s);
    const actualizado = db.prepare('SELECT * FROM clients WHERE id = ?').get(c.id);
    return res.json({
      ok: true,
      adelantoId: Number(info.lastInsertRowid),
      msg: `¡Adelanto registrado! ${c.name}: ${fmtMoney(amount)} (se aplica en su siguiente cobro)`,
      cardHtml: clienteCardHtml(req, actualizado, s),
      stats: {
        recaudado: s.recaudado, esperado: s.esperado, desembolsado: s.desembolsado,
        recaudadoEfectivo: s.recaudadoEfectivo, recaudadoTransferencia: s.recaudadoTransferencia,
        adelantosCents: s.adelantosCents,
        saldoCaja: cuadreAdelanto.saldo, ingMan: cuadreAdelanto.ingMan, egrMan: cuadreAdelanto.egrMan,
        movimientosHtml: movManualesListaHtml(cuadreAdelanto),
        ...(req.user.role === 'admin' ? { saldoPorRecaudar: s.saldoPorRecaudar } : {}),
        pctCobrado: s.pctCobrado, cerrado: s.cerrado,
        moraSaldoCents: s.moraSaldoCents, pctMoraSaldo: s.pctMoraSaldo, moraClientes: s.moraClientes,
      },
    });
  }
  res.redirect(back(`/cartera/${c.portfolio_id}`, { msg: `Adelanto registrado: ${c.name}: ${fmtMoney(amount)} (se aplica en su siguiente cobro).` }));
});

app.post('/cliente/:id/pago', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const wantsJson = String(req.body.ajax || '') === '1' || String(req.headers.accept || '').includes('application/json');
  const fail = (msg) => wantsJson
    ? res.status(400).json({ ok: false, error: msg })
    : res.redirect(back(`/cartera/${c.portfolio_id}`, { err: msg }));
  // El pago se registra en el día de trabajo (el de la caja abierta), no
  // en el día calendario: la caja no rueda a medianoche. Sin caja abierta
  // no se registra nada. La hora real del registro queda en created_at.
  const day = stats.diaDeTrabajo(c.portfolio_id);
  if (!day) return fail(MSJ_SIN_CAJA);
  if (c.termino_day_key) return fail('Este cliente ya terminó de pagar.');
  let amount;
  if (req.body.modo === 'cuota') amount = Math.min(c.cuota_cents, c.saldo_cents);
  else amount = parsePesosToCents(req.body.monto);
  if (!amount || amount <= 0) return fail('Escribe el monto del pago o usa Cuota completa.');
  const coords = coordsDe(req);
  const metodo = req.body.metodo === 'transferencia' ? 'transferencia' : 'efectivo';
  // Descripción opcional del pago: cualquier detalle que anote el asesor.
  // Nunca bloquea el registro; sin texto queda NULL.
  const descripcion = String(req.body.descripcion || '').trim().slice(0, 200) || null;
  // El pago se aplica al saldo del cliente en este momento (applied = 1) y
  // guarda el saldo/cuotas anteriores para poder revertirlo si se quita.
  let info;
  db.tx(() => {
    const antes = aplicarPagoAlCliente(c, amount, day);
    info = db.prepare('INSERT INTO payments (client_id, portfolio_id, day_key, amount_cents, applied, lat, lng, metodo, saldo_antes_cents, cuotas_antes, descripcion) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)')
      .run(c.id, c.portfolio_id, day, amount, coords.lat, coords.lng, metodo, antes.saldoAntes, antes.cuotasAntes, descripcion);
  });
  logActividad(req.user, 'Pago registrado', `${c.name}: ${fmtMoney(amount)}${metodo === 'transferencia' ? ' · Transferencia' : ''}`, { portfolioId: c.portfolio_id, clientId: c.id, lat: coords.lat, lng: coords.lng });
  // Aviso push a la cuenta maestra: Víctor sigue en vivo los pagos que
  // registran los asesores (sin bloquear la respuesta).
  const carteraPago = db.prepare('SELECT name FROM portfolios WHERE id = ?').get(c.portfolio_id);
  push.avisarPago({ portfolioId: c.portfolio_id, portfolioNombre: carteraPago ? carteraPago.name : 'Cartera', clienteNombre: c.name, monto: amount, metodo, usuarioQuePago: req.user }).catch(() => {});
  // Registrar un pago quita la marca de no pago de ese día
  db.prepare('DELETE FROM no_payments WHERE client_id = ? AND day_key = ?').run(c.id, day);
  if (wantsJson) {
    // Respuesta para la interfaz en vivo: totales del día y la tarjeta del
    // cliente ya actualizada, sin recargar la página.
    const portfolio = db.prepare('SELECT * FROM portfolios WHERE id = ?').get(c.portfolio_id);
    const s = stats.statsCartera(portfolio, day);
    // Cuadre de caja del día: alimenta las bandas «DINERO DEL DÍA» del menú
    // lateral (saldo de caja y movimientos manuales) en la vista en vivo.
    const cuadrePago = cuadreCaja(portfolio.id, day, s);
    const actualizado = db.prepare('SELECT * FROM clients WHERE id = ?').get(c.id);
    return res.json({
      ok: true,
      pagoId: Number(info.lastInsertRowid),
      msg: `¡Pago registrado! ${c.name}: ${fmtMoney(amount)}`,
      cardHtml: clienteCardHtml(req, actualizado, s),
      stats: {
        recaudado: s.recaudado, esperado: s.esperado, desembolsado: s.desembolsado,
        recaudadoEfectivo: s.recaudadoEfectivo, recaudadoTransferencia: s.recaudadoTransferencia,
        adelantosCents: s.adelantosCents,
        saldoCaja: cuadrePago.saldo, ingMan: cuadrePago.ingMan, egrMan: cuadrePago.egrMan,
        movimientosHtml: movManualesListaHtml(cuadrePago),
        // El saldo total por recaudar de la cartera solo viaja a la cuenta maestra.
        ...(req.user.role === 'admin' ? { saldoPorRecaudar: s.saldoPorRecaudar } : {}),
        pctCobrado: s.pctCobrado, cerrado: s.cerrado,
        moraSaldoCents: s.moraSaldoCents, pctMoraSaldo: s.pctMoraSaldo, moraClientes: s.moraClientes,
      },
    });
  }
  res.redirect(`/pago/${info.lastInsertRowid}/recibo?msg=${encodeURIComponent('Pago registrado: ' + fmtMoney(amount))}`);
});
app.post('/pago/:id/eliminar', auth.requireLogin, (req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.status(404).send('Pago no encontrado');
  if (!auth.canAccessPortfolio(req.user, p.portfolio_id)) return res.status(403).send(auth.forbiddenPage());
  const cliPago = db.prepare('SELECT name FROM clients WHERE id = ?').get(p.client_id);
  const nombreCli = cliPago ? cliPago.name : 'Cliente';
  if (p.saldo_antes_cents == null) {
    // Pago de antes de la aplicación inmediata (o del historial importado):
    // si ya se aplicó al cerrar su día no se puede quitar; si quedó
    // pendiente de su cierre, se quita sin tocar el saldo (nunca se aplicó).
    if (p.applied) return res.redirect(back(`/cartera/${p.portfolio_id}`, { err: 'Ese pago ya se aplicó al cerrar el día; no se puede quitar.' }));
    db.prepare('DELETE FROM payments WHERE id = ?').run(p.id);
    logActividad(req.user, 'Pago eliminado', `${nombreCli}: ${fmtMoney(p.amount_cents)}`, { portfolioId: p.portfolio_id, clientId: p.client_id, lat: p.lat, lng: p.lng });
    return res.redirect(back(`/cartera/${p.portfolio_id}`, { msg: 'Pago eliminado.' }));
  }
  // Pago nuevo: ya se aplicó al saldo en el momento del registro. Solo se
  // puede quitar mientras la caja de su día sigue abierta (el día de
  // trabajo de la cartera), revirtiendo su efecto.
  const day = stats.diaDeTrabajo(p.portfolio_id);
  if (!day || p.day_key !== day || stats.diaCerrado(p.portfolio_id, day)) {
    return res.redirect(back(`/cartera/${p.portfolio_id}`, { err: 'Ese pago ya quedó en una caja cerrada; no se puede quitar.' }));
  }
  // Los pagos se quitan del más reciente al más antiguo: si este cliente
  // tiene un pago posterior, primero hay que quitar ese.
  const posterior = db.prepare('SELECT 1 AS ok FROM payments WHERE client_id = ? AND id > ?').get(p.client_id, p.id);
  if (posterior) return res.redirect(back(`/cartera/${p.portfolio_id}`, { err: 'Este cliente tiene un pago más reciente; quita primero ese.' }));
  db.tx(() => {
    db.prepare('UPDATE clients SET saldo_cents = ?, cuotas_restantes = ?, termino_day_key = NULL, termino_motivo = NULL WHERE id = ?')
      .run(p.saldo_antes_cents, p.cuotas_antes, p.client_id);
    db.prepare('DELETE FROM payments WHERE id = ?').run(p.id);
  });
  logActividad(req.user, 'Pago eliminado', `${nombreCli}: ${fmtMoney(p.amount_cents)} (saldo revertido)`, { portfolioId: p.portfolio_id, clientId: p.client_id, lat: p.lat, lng: p.lng });
  res.redirect(back(`/cartera/${p.portfolio_id}`, { msg: 'Pago eliminado y saldo actualizado.' }));
});

// Quitar un adelanto (Víctor, 2026-12-02), con las mismas reglas de
// «Quitar pago»:
//  · Pendiente: solo el mismo día de su registro y con la caja de ese día
//    abierta; se borra el renglón y su ingreso sale de la caja de hoy
//    (el cuadre se calcula desde la tabla, así que cuadra solo).
//  · Aplicado: solo mientras la caja del día de aplicación sigue abierta;
//    el saldo y las cuotas vuelven a los valores guardados de ANTES de
//    aplicarlo y el adelanto queda pendiente otra vez (se aplicará en el
//    siguiente día de caja). Si ese día el cliente registró después un
//    pago, una condonación o un redesembolso, primero hay que quitar eso.
app.post('/adelanto/:id/quitar', auth.requireLogin, (req, res) => {
  const a = db.prepare('SELECT * FROM adelantos WHERE id = ?').get(Number(req.params.id));
  if (!a) return res.status(404).send('Adelanto no encontrado');
  if (!auth.canAccessPortfolio(req.user, a.portfolio_id)) return res.status(403).send(auth.forbiddenPage());
  const cliAd = db.prepare('SELECT name FROM clients WHERE id = ?').get(a.client_id);
  const nombreAd = cliAd ? cliAd.name : 'Cliente';
  const destino = `/cartera/${a.portfolio_id}`;
  const day = stats.diaDeTrabajo(a.portfolio_id);
  if (a.estado === 'pendiente') {
    if (!day || a.day_key !== day || stats.diaCerrado(a.portfolio_id, day)) {
      return res.redirect(back(destino, { err: 'Ese adelanto ya quedó en una caja cerrada; no se puede quitar.' }));
    }
    db.prepare('DELETE FROM adelantos WHERE id = ?').run(a.id);
    logActividad(req.user, 'Quitó un adelanto', `${nombreAd}: ${fmtMoney(a.amount_cents)}`, { portfolioId: a.portfolio_id, clientId: a.client_id, lat: a.lat, lng: a.lng });
    return res.redirect(back(destino, { msg: 'Adelanto quitado: el dinero salió de la caja de hoy.' }));
  }
  // Aplicado: se revierte como el pago del día de aplicación.
  if (!day || a.applied_day_key !== day || stats.diaCerrado(a.portfolio_id, day)) {
    return res.redirect(back(destino, { err: 'Ese adelanto ya quedó aplicado en una caja cerrada; no se puede quitar.' }));
  }
  const pagoEseDia = db.prepare('SELECT 1 AS ok FROM payments WHERE client_id = ? AND day_key = ?').get(a.client_id, a.applied_day_key);
  if (pagoEseDia) return res.redirect(back(destino, { err: 'Este cliente tiene un pago registrado ese día; quita primero ese pago.' }));
  const otroAplicado = db.prepare("SELECT 1 AS ok FROM adelantos WHERE client_id = ? AND estado = 'aplicado' AND applied_day_key = ? AND id > ?").get(a.client_id, a.applied_day_key, a.id);
  if (otroAplicado) return res.redirect(back(destino, { err: 'Este cliente tiene un adelanto aplicado más reciente; quita primero ese.' }));
  const condEseDia = db.prepare('SELECT 1 AS ok FROM condonaciones WHERE client_id = ? AND day_key = ?').get(a.client_id, a.applied_day_key);
  if (condEseDia) return res.redirect(back(destino, { err: 'Este cliente tiene una condonación ese día; quita primero la condonación.' }));
  const desembolsoEseDia = db.prepare('SELECT 1 AS ok FROM disbursements WHERE client_id = ? AND day_key = ?').get(a.client_id, a.applied_day_key);
  if (desembolsoEseDia) return res.redirect(back(destino, { err: 'Este cliente desembolsó de nuevo ese día; no se puede quitar el adelanto aplicado.' }));
  db.tx(() => {
    db.prepare('UPDATE clients SET saldo_cents = ?, cuotas_restantes = ?, termino_day_key = NULL, termino_motivo = NULL WHERE id = ?')
      .run(a.saldo_antes_aplicar_cents, a.cuotas_antes_aplicar, a.client_id);
    db.prepare("UPDATE adelantos SET estado = 'pendiente', applied_day_key = NULL, saldo_antes_aplicar_cents = NULL, cuotas_antes_aplicar = NULL WHERE id = ?")
      .run(a.id);
  });
  logActividad(req.user, 'Revirtió un adelanto aplicado', `${nombreAd}: ${fmtMoney(a.amount_cents)} (saldo revertido; el adelanto quedó pendiente)`, { portfolioId: a.portfolio_id, clientId: a.client_id, lat: a.lat, lng: a.lng });
  res.redirect(back(destino, { msg: 'Adelanto retirado: el saldo del cliente se regresó y el adelanto quedó pendiente de nuevo.' }));
});

// Cancelar una condonación (Víctor, 2026-12-02): SOLO la cuenta maestra
// y SOLO mientras la caja del día de la condonación siga abierta. El
// saldo y las cuotas vuelven EXACTO a los valores que la condonación
// guardó de antes (la misma mecánica de «Quitar pago»); si el crédito
// había terminado por esa condonación, el cliente vuelve a estar activo.
// El renglón se borra: las cifras del día (sección Condonaciones, ajuste
// de lo esperado, nota de la tarjeta) se calculan desde la tabla, así
// que la condonación cancelada desaparece de todo como si no hubiera
// existido y la conciliación sigue cerrando exacta. Se llega desde la
// hoja del cliente en Ventas («Quitar condonación») o desde el estado de
// cuenta («Cancelar condonación», con volver=estado).
app.post('/condonacion/:id/cancelar', auth.requireLogin, (req, res) => {
  const cd = db.prepare('SELECT * FROM condonaciones WHERE id = ?').get(Number(req.params.id));
  if (!cd) return res.status(404).send('Condonación no encontrada');
  if (!auth.canAccessPortfolio(req.user, cd.portfolio_id)) return res.status(403).send(auth.forbiddenPage());
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  const volverEstado = req.body.volver === 'estado';
  const destino = volverEstado ? `/cliente/${cd.client_id}/estado` : `/cartera/${cd.portfolio_id}`;
  const day = stats.diaDeTrabajo(cd.portfolio_id);
  if (!day || cd.day_key !== day || stats.diaCerrado(cd.portfolio_id, day)) {
    return res.redirect(back(destino, { err: 'La caja de ese día ya está cerrada; ya no se puede cancelar la condonación.' }));
  }
  const cli = db.prepare('SELECT * FROM clients WHERE id = ?').get(cd.client_id);
  if (!cli) return res.status(404).send('Cliente no encontrado');
  // Las condonaciones se cancelan de la más reciente a la más antigua, y
  // tampoco puede haber un pago posterior a esta condonación (su saldo
  // de antes se calculó ya con la condonación aplicada): primero hay que
  // quitar lo posterior, igual que con los pagos.
  const posteriorCond = db.prepare('SELECT 1 AS ok FROM condonaciones WHERE client_id = ? AND id > ?').get(cd.client_id, cd.id);
  if (posteriorCond) return res.redirect(back(destino, { err: 'Este cliente tiene una condonación más reciente; cancela primero esa.' }));
  const saldoTrasCond = cd.saldo_antes_cents != null ? Math.max(0, cd.saldo_antes_cents - cd.amount_cents) : null;
  const pagoPosterior = db.prepare(`SELECT 1 AS ok FROM payments WHERE client_id = ? AND day_key = ?
    AND (created_at > ? OR (created_at = ? AND saldo_antes_cents = ?))`)
    .get(cd.client_id, cd.day_key, cd.created_at, cd.created_at, saldoTrasCond);
  if (pagoPosterior) return res.redirect(back(destino, { err: 'Este cliente tiene un pago registrado después de la condonación; quita primero ese pago.' }));
  let saldoRestaurado;
  db.tx(() => {
    // Si el término del cliente vino de ESTA condonación, se limpia: el
    // cliente vuelve a estar activo. Cualquier otro término no se toca.
    const limpiaTermino = cli.termino_day_key === cd.day_key && cli.termino_motivo === 'condonacion';
    if (cd.saldo_antes_cents != null) {
      saldoRestaurado = cd.saldo_antes_cents;
      db.prepare('UPDATE clients SET saldo_cents = ?, cuotas_restantes = ?, termino_day_key = ?, termino_motivo = ? WHERE id = ?')
        .run(cd.saldo_antes_cents, cd.cuotas_antes,
          limpiaTermino ? null : cli.termino_day_key, limpiaTermino ? null : cli.termino_motivo, cd.client_id);
    } else {
      // Respaldo (la tabla siempre guarda los valores de antes): el saldo
      // sube por el monto y las cuotas se recalculan desde el saldo.
      saldoRestaurado = cli.saldo_cents + cd.amount_cents;
      const cuotas = saldoRestaurado === 0 ? 0 : Math.round((saldoRestaurado / cli.cuota_cents) * 100) / 100;
      db.prepare('UPDATE clients SET saldo_cents = ?, cuotas_restantes = ?, termino_day_key = ?, termino_motivo = ? WHERE id = ?')
        .run(saldoRestaurado, cuotas,
          limpiaTermino ? null : cli.termino_day_key, limpiaTermino ? null : cli.termino_motivo, cd.client_id);
    }
    db.prepare('DELETE FROM condonaciones WHERE id = ?').run(cd.id);
  });
  logActividad(req.user, 'Canceló una condonación', `${cli.name}: ${fmtMoney(cd.amount_cents)} (su saldo volvió a ${fmtMoney(saldoRestaurado)})`, { portfolioId: cd.portfolio_id, clientId: cd.client_id });
  res.redirect(back(destino, { msg: `Condonación cancelada: ${cli.name} vuelve a deber ${fmtMoney(saldoRestaurado)}.` }));
});

app.post('/cliente/:id/nopago', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  // La marca va al día de trabajo (el de la caja abierta); sin caja no
  // se marca nada.
  const day = stats.diaDeTrabajo(c.portfolio_id);
  if (!day) return res.redirect(back(`/cartera/${c.portfolio_id}`, { err: MSJ_SIN_CAJA }));
  // La marca «Desembolsó de nuevo» implica un crédito nuevo: solo la maestra.
  if (req.user.role !== 'admin' && req.body.reason === 'nuevo_desembolso') {
    return res.status(403).send(auth.forbiddenPage());
  }
  const reason = req.body.reason === 'nuevo_desembolso' ? 'nuevo_desembolso' : 'sin_pago';
  db.prepare(`INSERT INTO no_payments (client_id, portfolio_id, day_key, reason) VALUES (?, ?, ?, ?)
              ON CONFLICT(client_id, day_key) DO UPDATE SET reason = excluded.reason`)
    .run(c.id, c.portfolio_id, day, reason);
  logActividad(req.user, reason === 'sin_pago' ? 'Marcó «No dio pago»' : 'Marcó «Desembolsó de nuevo»', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
  res.redirect(back(`/cartera/${c.portfolio_id}`, { msg: `${c.name}: marcado como ${reason === 'sin_pago' ? 'No dio pago' : 'Desembolsó de nuevo'}.` }));
});
app.post('/cliente/:id/quitar-nopago', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const day = stats.diaDeTrabajo(c.portfolio_id);
  if (!day) return res.redirect(back(`/cartera/${c.portfolio_id}`, { err: MSJ_SIN_CAJA }));
  db.prepare('DELETE FROM no_payments WHERE client_id = ? AND day_key = ?').run(c.id, day);
  logActividad(req.user, 'Quitó la marca', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
  res.redirect(back(`/cartera/${c.portfolio_id}`, { msg: 'Marca quitada.' }));
});

// ---------- Modo sin conexión: sincronizar lo guardado en el celular ----------
// Sin internet, el celular del asesor guarda pagos y marcas «No dio pago» en
// una cola y los manda en lote al volver la conexión. Cada operación trae un
// id único (opId) que queda registrado en sync_ops: si el lote se reenvía
// porque la respuesta se perdió, lo ya aplicado se reporta «duplicado» y NO
// se registra dos veces. El día y la hora que cuentan son los del momento en
// que se registró en campo (op.ts), no los de la sincronización. Si ese día
// ya se cerró, la operación se rechaza con el motivo para que se resuelva a
// mano, nunca se aplica en silencio sobre un corte cerrado.
// ---------- Notificaciones push ----------
// El celular pide la clave pública, se suscribe con el navegador y manda su
// suscripción aquí; SOLO la primera vez (suscripción nueva) se le envía un
// aviso de prueba a ese celular. Si la suscripción ya existía (refresco en
// cada visita o segundo toque del botón), no se manda otra prueba: Víctor
// recibió tres idénticas el 2026-12-01 y pidió que no lleguen siempre así.
app.get('/push/clave', auth.requireLogin, (req, res) => {
  res.json({ key: push.clavePublica() });
});

app.post('/push/suscribir', auth.requireLogin, async (req, res) => {
  const sub = req.body && req.body.subscription;
  if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
    return res.status(400).json({ ok: false, error: 'Suscripción incompleta' });
  }
  const yaExistia = !!db.prepare('SELECT 1 FROM push_subs WHERE endpoint = ?').get(sub.endpoint);
  push.guardarSuscripcion(req.user.id, sub);
  if (yaExistia) return res.json({ ok: true, prueba: false, yaActiva: true });
  const llego = await push.enviarASuscripcion(
    { endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth },
    { title: '🔔 Notificaciones activadas', body: 'Así te llegarán los avisos de Red Valor.', url: '/' }
  );
  res.json({ ok: true, prueba: llego, yaActiva: false });
});

app.post('/push/desuscribir', auth.requireLogin, (req, res) => {
  if (req.body && req.body.endpoint) push.quitarSuscripcion(req.body.endpoint);
  res.json({ ok: true });
});

app.post('/sync-offline', auth.requireLogin, (req, res) => {
  const ops = Array.isArray(req.body.ops) ? req.body.ops.slice(0, 200) : [];
  const resultados = [];
  const pagosSync = new Map(); // pagos aplicados por cartera, para el aviso push resumido
  const adelantosSync = new Map(); // adelantos aplicados por cartera, para su aviso resumido
  for (const op of ops) {
    const opId = String((op && op.opId) || '');
    const r = { opId, status: 'rechazado', error: 'Operación no válida.' };
    resultados.push(r);
    try {
      if (!/^[A-Za-z0-9-]{8,64}$/.test(opId)) throw new Error('Operación no válida.');
      if (db.prepare('SELECT 1 FROM sync_ops WHERE op_id = ?').get(opId)) {
        r.status = 'duplicado'; delete r.error; continue;
      }
      const c = db.prepare('SELECT * FROM clients WHERE id = ?').get(Number(op.clientId));
      if (!c) throw new Error('El cliente ya no existe.');
      if (!auth.canAccessPortfolio(req.user, c.portfolio_id)) throw new Error('Sin acceso a esa cartera.');
      const ts = Number(op.ts);
      if (!Number.isFinite(ts) || ts <= 0) throw new Error('Sin hora de registro.');
      const fecha = new Date(ts);
      const opDay = todayKey(fecha);
      // Con las cajas explícitas (Víctor, 2026-12-02): si la caja de la
      // cartera sigue abierta, el registro entra al día de la caja,
      // aunque en el celular se haya capturado ya cambiado el calendario
      // (la caja no rueda a medianoche). Si Víctor ya cerró esa caja, o
      // el registro es de una caja anterior, se rechaza con el aviso de
      // siempre para resolverlo a mano, nunca se aplica sobre lo cerrado.
      const cajaSync = stats.cajaAbierta(c.portfolio_id);
      if (!cajaSync) {
        throw new Error('La caja de esta cartera está cerrada; avisa a Víctor para registrarlo a mano.');
      }
      if (opDay < cajaSync.day_key || stats.diaCerrado(c.portfolio_id, opDay)) {
        throw new Error('Ese día ya está cerrado; avisa a Víctor para registrarlo a mano.');
      }
      const dayKey = cajaSync.day_key;
      const coords = coordsDe({ body: op });
      const marcarAplicada = () => db.prepare('INSERT INTO sync_ops (op_id, user_id) VALUES (?, ?)').run(opId, req.user.id);
      if (op.tipo === 'pago') {
        if (c.termino_day_key) throw new Error('Este cliente ya terminó de pagar.');
        let amount;
        if (op.modo === 'cuota') amount = Math.min(c.cuota_cents, c.saldo_cents);
        else amount = Math.round(Number(op.montoCents));
        if (!amount || amount <= 0) throw new Error('Monto no válido.');
        if (amount > c.saldo_cents) amount = c.saldo_cents;
        const createdAt = fecha.toISOString().slice(0, 19).replace('T', ' ');
        const metodoSync = op.metodo === 'transferencia' ? 'transferencia' : 'efectivo';
        const descripcionSync = String(op.descripcion || '').trim().slice(0, 200) || null;
        db.tx(() => {
          const antes = aplicarPagoAlCliente(c, amount, dayKey);
          db.prepare('INSERT INTO payments (client_id, portfolio_id, day_key, amount_cents, applied, lat, lng, created_at, metodo, saldo_antes_cents, cuotas_antes, descripcion) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)')
            .run(c.id, c.portfolio_id, dayKey, amount, coords.lat, coords.lng, createdAt, metodoSync, antes.saldoAntes, antes.cuotasAntes, descripcionSync);
          db.prepare('DELETE FROM no_payments WHERE client_id = ? AND day_key = ?').run(c.id, dayKey);
          marcarAplicada();
        });
        logActividad(req.user, 'Pago registrado (sin conexión)', `${c.name}: ${fmtMoney(amount)}${metodoSync === 'transferencia' ? ' · Transferencia' : ''}`, { portfolioId: c.portfolio_id, clientId: c.id, lat: coords.lat, lng: coords.lng });
        const accSync = pagosSync.get(c.portfolio_id) || { cantidad: 0, total: 0 };
        accSync.cantidad++; accSync.total += amount;
        pagosSync.set(c.portfolio_id, accSync);
      } else if (op.tipo === 'adelanto') {
        // El adelanto viaja en la cola con las mismas reglas de los pagos
        // (id único anti-duplicados y rechazo si la caja ya cerró, en las
        // revisiones de arriba). Nace «pendiente»: el saldo no se mueve.
        if (c.termino_day_key) throw new Error('Este cliente ya terminó de pagar.');
        let amount = Math.round(Number(op.montoCents));
        if (!amount || amount <= 0) throw new Error('Monto no válido.');
        if (amount > c.saldo_cents) amount = c.saldo_cents;
        const createdAt = fecha.toISOString().slice(0, 19).replace('T', ' ');
        const metodoSync = op.metodo === 'transferencia' ? 'transferencia' : 'efectivo';
        const descripcionSync = String(op.descripcion || '').trim().slice(0, 200) || null;
        db.tx(() => {
          db.prepare('INSERT INTO adelantos (client_id, portfolio_id, day_key, amount_cents, metodo, descripcion, user_id, lat, lng, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(c.id, c.portfolio_id, dayKey, amount, metodoSync, descripcionSync, req.user.id, coords.lat, coords.lng, createdAt);
          marcarAplicada();
        });
        logActividad(req.user, 'Adelanto registrado (sin conexión)', `${c.name}: ${fmtMoney(amount)}${metodoSync === 'transferencia' ? ' · Transferencia' : ''}`, { portfolioId: c.portfolio_id, clientId: c.id, lat: coords.lat, lng: coords.lng });
        const accAd = adelantosSync.get(c.portfolio_id) || { cantidad: 0, total: 0 };
        accAd.cantidad++; accAd.total += amount;
        adelantosSync.set(c.portfolio_id, accAd);
      } else if (op.tipo === 'sin_pago') {
        const pago = db.prepare('SELECT 1 FROM payments WHERE client_id = ? AND day_key = ?').get(c.id, dayKey);
        if (pago) throw new Error('Ese cliente ya tiene un pago ese día.');
        db.tx(() => {
          db.prepare(`INSERT INTO no_payments (client_id, portfolio_id, day_key, reason) VALUES (?, ?, ?, 'sin_pago')
                      ON CONFLICT(client_id, day_key) DO UPDATE SET reason = 'sin_pago'`)
            .run(c.id, c.portfolio_id, dayKey);
          marcarAplicada();
        });
        logActividad(req.user, 'Marcó «No dio pago» (sin conexión)', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
      } else if (op.tipo === 'quitar_marca') {
        db.tx(() => {
          db.prepare('DELETE FROM no_payments WHERE client_id = ? AND day_key = ?').run(c.id, dayKey);
          marcarAplicada();
        });
        logActividad(req.user, 'Quitó la marca (sin conexión)', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
      } else {
        throw new Error('Tipo de operación desconocido.');
      }
      r.status = 'aplicado'; delete r.error;
    } catch (e) {
      r.status = 'rechazado';
      r.error = (e && e.message) || 'No se pudo aplicar.';
    }
  }
  // Aviso push a la cuenta maestra: un solo resumen por cartera con los
  // pagos que llegaron de la sincronización sin conexión.
  for (const [portfolioId, accSync] of pagosSync) {
    const pSync = db.prepare('SELECT name FROM portfolios WHERE id = ?').get(portfolioId);
    push.avisarPagosSincronizados({ portfolioId, portfolioNombre: pSync ? pSync.name : 'Cartera', cantidad: accSync.cantidad, total: accSync.total, usuario: req.user }).catch(() => {});
  }
  for (const [portfolioId, accAd] of adelantosSync) {
    const pAd = db.prepare('SELECT name FROM portfolios WHERE id = ?').get(portfolioId);
    push.avisarAdelantosSincronizados({ portfolioId, portfolioNombre: pAd ? pAd.name : 'Cartera', cantidad: accAd.cantidad, total: accAd.total, usuario: req.user }).catch(() => {});
  }
  res.json({ ok: true, resultados });
});

app.post('/cliente/:id/desembolso', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  // Registrar un nuevo crédito por redesembolso: solo la cuenta maestra.
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  // Y con la caja abierta: el desembolso entra al día de la caja.
  const day = stats.diaDeTrabajo(c.portfolio_id);
  if (!day) return res.redirect(back(`/cartera/${c.portfolio_id}`, { err: MSJ_SIN_CAJA }));
  const monto = parsePesosToCents(req.body.monto);
  if (!monto) return res.redirect(back(`/cartera/${c.portfolio_id}`, { err: 'Escribe el monto otorgado del nuevo crédito.' }));
  const pagoHoy = db.prepare('SELECT 1 AS ok FROM payments WHERE client_id = ? AND day_key = ?').get(c.id, day);
  if (pagoHoy) return res.redirect(back(`/cartera/${c.portfolio_id}`, { err: `${c.name} ya tiene un pago registrado hoy; no se le puede registrar un desembolso.` }));
  const nc = creditoDesdeMonto(monto);
  const fecha = req.body.fecha || day;
  db.tx(() => {
    db.prepare(`INSERT INTO disbursements (client_id, portfolio_id, day_key, monto_cents, saldo_cents, cuota_cents, cuotas, fecha_desembolso, prev_cuota_cents, prev_saldo_cents, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`)
      .run(c.id, c.portfolio_id, day, monto, nc.saldoCents, nc.cuotaCents, nc.cuotas, fecha, c.cuota_cents, c.saldo_cents);
    db.prepare(`UPDATE clients SET saldo_cents = ?, cuota_cents = ?, cuotas_restantes = ?, fecha_desembolso = ?, monto_otorgado_cents = ?, termino_day_key = NULL, termino_motivo = NULL WHERE id = ?`)
      .run(nc.saldoCents, nc.cuotaCents, nc.cuotas, fecha, monto, c.id);
    db.prepare(`INSERT INTO no_payments (client_id, portfolio_id, day_key, reason) VALUES (?, ?, ?, 'nuevo_desembolso')
                ON CONFLICT(client_id, day_key) DO UPDATE SET reason = 'nuevo_desembolso'`)
      .run(c.id, c.portfolio_id, day);
  });
  logActividad(req.user, 'Registró nuevo crédito (desembolso)', `${c.name}: ${fmtMoney(monto)}`, { portfolioId: c.portfolio_id, clientId: c.id });
  res.redirect(back(`/cartera/${c.portfolio_id}`, { msg: `Nuevo crédito registrado para ${c.name}: saldo ${fmtMoney(nc.saldoCents)}, cuota ${fmtMoney(nc.cuotaCents)}.` }));
});

// Aplica los adelantos pendientes de una cartera al abrir su caja
// (Víctor, 2026-12-02): corre ANTES de cualquier registro del día. GUARDA
// de su ejemplo real: solo se aplican los adelantos registrados en un
// day_key ANTERIOR al de la caja que se abre (day_key < día de la caja):
// si la misma caja se cierra y se reabre el mismo día, los adelantos de
// ese día NO se aplican todavía, porque el cliente debe pagar en su
// siguiente día de cobro, no en el mismo. Cada aplicación baja el saldo
// con las mismas reglas de un pago (aplicarPagoAlCliente: puede terminar
// el crédito si llega a $0), guarda los valores de antes para poder
// revertirla y queda en bitácora como «Adelanto aplicado».
function aplicarAdelantosAlAbrir(portfolio, nuevoDayKey, user) {
  const pendientes = db.prepare(`SELECT a.* FROM adelantos a JOIN clients c ON c.id = a.client_id
    WHERE a.portfolio_id = ? AND a.estado = 'pendiente' AND a.day_key < ? AND c.termino_day_key IS NULL
    ORDER BY a.id ASC`).all(portfolio.id, nuevoDayKey);
  let cantidad = 0;
  let total = 0;
  for (const a of pendientes) {
    const c = db.prepare('SELECT * FROM clients WHERE id = ?').get(a.client_id);
    if (!c || c.termino_day_key) continue;
    db.tx(() => {
      const antes = aplicarPagoAlCliente(c, a.amount_cents, nuevoDayKey);
      db.prepare("UPDATE adelantos SET estado = 'aplicado', applied_day_key = ?, saldo_antes_aplicar_cents = ?, cuotas_antes_aplicar = ? WHERE id = ?")
        .run(nuevoDayKey, antes.saldoAntes, antes.cuotasAntes, a.id);
    });
    cantidad++;
    total += a.amount_cents;
    logActividad(user, 'Adelanto aplicado', `${c.name}: ${fmtMoney(a.amount_cents)} (registrado el ${fmtFechaCorta(a.day_key)})`, { portfolioId: portfolio.id, clientId: c.id });
  }
  return { cantidad, total };
}

// ================= Abrir la caja (solo cuenta maestra) =================
// La caja de una cartera la abre SOLO Víctor: crea el renglón en cajas
// con el day_key de hoy (America/Chihuahua) y queda en la bitácora como
// «Abrió la caja». Máximo una caja abierta por cartera: si ya hay una,
// se avisa y no se crea otra. Si la caja de hoy se cerró y se quiere
// seguir trabajando, «abrir» REABRE esa misma caja (se le quita el
// cierre y se retira el corte del día), para que el día quede otra vez
// abierto tal como estaba.
app.post('/cartera/:id/abrir-caja', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  const destino = `/cartera/${portfolio.id}`;
  const abierta = stats.cajaAbierta(portfolio.id);
  if (abierta) {
    return res.redirect(back(destino, { err: `La caja de ${portfolio.name} ya está abierta (desde ${fmtFechaHora(abierta.opened_at)}, día ${fmtFechaCorta(abierta.day_key)}).` }));
  }
  const hoy = todayKey();
  const cerradaHoy = stats.cajaDelDia(portfolio.id, hoy);
  if (cerradaHoy) {
    db.tx(() => {
      db.prepare('UPDATE cajas SET closed_at = NULL, closed_by = NULL WHERE id = ?').run(cerradaHoy.id);
      db.prepare('DELETE FROM day_closes WHERE portfolio_id = ? AND day_key = ?').run(portfolio.id, hoy);
    });
    logActividad(req.user, 'Reabrió la caja', `${portfolio.name} · día ${hoy}`, { portfolioId: portfolio.id });
    // Al reabrir también se aplican los adelantos pendientes de días
    // ANTERIORES a hoy (la guarda day_key < hoy deja fuera los de hoy).
    const apRe = aplicarAdelantosAlAbrir(portfolio, hoy, req.user);
    const extraRe = apRe.cantidad ? ` Se aplicaron ${apRe.cantidad} adelanto${apRe.cantidad === 1 ? '' : 's'} pendiente${apRe.cantidad === 1 ? '' : 's'} (${fmtMoney(apRe.total)}).` : '';
    return res.redirect(back(destino, { msg: `Caja reabierta: ${portfolio.name} sigue trabajando el día ${fmtFechaCorta(hoy)}.${extraRe}` }));
  }
  db.prepare('INSERT INTO cajas (portfolio_id, day_key, opened_by) VALUES (?, ?, ?)').run(portfolio.id, hoy, req.user.id);
  logActividad(req.user, 'Abrió la caja', `${portfolio.name} · día ${hoy}`, { portfolioId: portfolio.id });
  // Antes de cualquier registro del día nuevo se aplican los adelantos
  // pendientes registrados en días anteriores (ver la guarda en
  // aplicarAdelantosAlAbrir).
  const apNueva = aplicarAdelantosAlAbrir(portfolio, hoy, req.user);
  const extraNueva = apNueva.cantidad ? ` Se aplicaron ${apNueva.cantidad} adelanto${apNueva.cantidad === 1 ? '' : 's'} pendiente${apNueva.cantidad === 1 ? '' : 's'} (${fmtMoney(apNueva.total)}).` : '';
  res.redirect(back(destino, { msg: `Caja abierta: ${portfolio.name} · día ${fmtFechaCorta(hoy)}.${extraNueva}` }));
});

// ================= Cerrar el día (solo cuenta maestra) =================
// Cerrar el día también es SOLO de Víctor: los asesores ni ven el botón
// y la ruta les devuelve 403. El día a cerrar es el que mande el
// formulario (el botón del Corte trae el día en pantalla; el del menú
// lateral, el día de la caja); sin día explícito se cierra el día de la
// caja abierta, o el de hoy si no hay caja. Al cerrar: se crea el corte
// (day_closes) como siempre y, si la caja abierta es de ese día, la caja
// queda marcada cerrada con su hora y autor. Cerrar un día pasado que
// nunca tuvo caja (p. ej. un día trabajado antes de esta función) sigue
// siendo posible desde el Corte de ese día: su corte queda sin caja y su
// apertura se muestra «sin registro».
app.post('/cartera/:id/cerrar-dia', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  const caja = stats.cajaAbierta(portfolio.id);
  const diaForm = /^\d{4}-\d{2}-\d{2}$/.test(req.body.day || '') ? req.body.day : null;
  const day = diaForm || (caja ? caja.day_key : todayKey());
  const s = stats.statsCartera(portfolio, day); // cifras del día, para el aviso push del cierre
  const pendientes = db.prepare('SELECT * FROM payments WHERE portfolio_id = ? AND day_key = ? AND applied = 0 ORDER BY id ASC').all(portfolio.id, day);
  db.tx(() => {
    for (const p of pendientes) {
      const c = db.prepare('SELECT * FROM clients WHERE id = ?').get(p.client_id);
      if (!c) continue;
      // Pagos viejos que quedaron pendientes de aplicar: se aplican con la
      // misma función de los pagos nuevos (saldo y cuotas al momento).
      aplicarPagoAlCliente(c, p.amount_cents, day);
      db.prepare('UPDATE payments SET applied = 1 WHERE id = ?').run(p.id);
    }
    // El cierre guarda hora exacta (closed_at) y quién cerró, para el
    // control de apertura y cierre de cada cartera.
    db.prepare('INSERT OR IGNORE INTO day_closes (portfolio_id, day_key, closed_by, closed_by_name) VALUES (?, ?, ?, ?)')
      .run(portfolio.id, day, req.user.id, req.user.display_name);
    // Si la caja abierta es la de este día, queda cerrada en el mismo
    // momento y con el mismo autor.
    if (caja && caja.day_key === day) {
      db.prepare("UPDATE cajas SET closed_at = datetime('now'), closed_by = ? WHERE id = ?").run(req.user.id, caja.id);
    }
  });
  stats.ensureWeeklySnapshots(true);
  logActividad(req.user, 'Cerró el día', `${portfolio.name}: se aplicaron ${pendientes.length} pagos`, { portfolioId: portfolio.id });
  // Aviso push a la cuenta maestra (sin bloquear la respuesta).
  push.avisarCierreDia({ portfolio, s, usuarioQueCerro: req.user }).catch(() => {});
  res.redirect(back(`/cartera/${portfolio.id}/corte?day=${day}`, { msg: pendientes.length ? `Día cerrado: se aplicaron ${pendientes.length} pagos que estaban pendientes.` : 'Día cerrado.' }));
});

// ================= Movimientos de caja (cuadre por cartera) =================
// Apartado para cuadrar cada cartera: junta los movimientos automáticos
// del día (pagos = ingresos, desembolsos = egresos) con los movimientos
// capturados a mano, cada uno con su descripción de qué ingreso o egreso
// es. La caja de cada día abre en $0: al cerrar el día el saldo se entrega
// y el siguiente día de corte empieza de cero.
function movimientosDelDia(portfolioId, dayKey) {
  return db.prepare('SELECT * FROM movimientos WHERE portfolio_id = ? AND day_key = ? ORDER BY id ASC').all(portfolioId, dayKey);
}
// Lista chica de los movimientos capturados a mano, para el sub-apartado
// «MOVIMIENTOS» del bloque de caja (menú lateral y detalle del panel
// «Resumen de carteras»): un renglón por movimiento con descripción, hora
// y monto con signo, para ver de un vistazo qué entró y qué salió a mano.
function movManualesListaHtml(cuadre) {
  if (!cuadre || !cuadre.manuales || !cuadre.manuales.length) return '';
  return cuadre.manuales.map(m => {
    const ing = m.tipo === 'ingreso';
    const hora = m.created_at ? fmtHora(m.created_at) : '';
    return `<div class="dmov-row ${ing ? 'ing' : 'egr'}"><span class="dmov-desc">${esc(m.descripcion)}</span>${hora ? `<span class="dmov-hora">${esc(hora)}</span>` : ''}<b class="dmov-monto">${ing ? '+' : '−'}${fmtMoney(m.monto_cents)}</b></div>`;
  }).join('');
}
function cuadreCaja(portfolioId, dayKey, s) {
  const manuales = movimientosDelDia(portfolioId, dayKey);
  const ingMan = manuales.filter(m => m.tipo === 'ingreso').reduce((t, m) => t + m.monto_cents, 0);
  const egrMan = manuales.filter(m => m.tipo === 'egreso').reduce((t, m) => t + m.monto_cents, 0);
  // Los adelantos registrados hoy entran a la caja como ingreso (aunque
  // no sean recaudo del día): sin sumarlos, el saldo de caja no cuadraría
  // con el dinero que físicamente se tiene.
  const adelantosCents = s.adelantosCents || 0;
  const ingresos = s.recaudado + adelantosCents + ingMan;
  const egresos = s.desembolsado + egrMan;
  return { manuales, ingMan, egrMan, adelantosCents, ingresos, egresos, saldo: ingresos - egresos };
}
function diaCerradoDb(portfolioId, dayKey) {
  return !!db.prepare('SELECT 1 AS ok FROM day_closes WHERE portfolio_id = ? AND day_key = ?').get(portfolioId, dayKey);
}

app.get('/cartera/:id/movimientos', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = diaVista(req, portfolio.id);
  const s = stats.statsCartera(portfolio, day);
  req.drawerData = { portfolio, s };
  const cuadre = cuadreCaja(portfolio.id, day, s);
  // Se captura solo en el día de la caja abierta mientras siga abierta.
  const editable = !!s.caja && day === s.caja.day_key && !s.cerrado;
  const items = [];
  for (const p of s.pagos) items.push({ ts: p.created_at || '', tipo: 'ingreso', desc: `Pago de ${p.client_name}`, detalle: metodoPagoLabel(p.metodo), monto: p.amount_cents });
  // Los adelantos registrados hoy son ingreso automático de la caja (no
  // son pago del día, pero el dinero sí entró hoy).
  for (const a of s.adelantos) items.push({ ts: a.created_at || '', tipo: 'ingreso', desc: `Adelanto · ${a.client_name}`, detalle: metodoPagoLabel(a.metodo), monto: a.amount_cents });
  for (const d of s.desembolsos) items.push({ ts: d.created_at || '', tipo: 'egreso', desc: `Desembolso a ${d.client_name}`, detalle: d.prev_saldo_cents ? 'Desembolsó de nuevo' : 'Cliente nuevo', monto: d.monto_cents });
  for (const m of cuadre.manuales) items.push({ ts: m.created_at || '', tipo: m.tipo, desc: m.descripcion, detalle: `Registrado por ${m.username || '—'}`, monto: m.monto_cents, manualId: m.id });
  items.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  let acumulado = 0;
  const filas = items.map(it => {
    acumulado += it.tipo === 'ingreso' ? it.monto : -it.monto;
    return `<div class="mov-card">
      <span class="mov-ico ${it.tipo}">${it.tipo === 'ingreso' ? '↑' : '↓'}</span>
      <div class="mov-info"><b>${esc(it.desc)}</b>
        <div class="mov-fecha">📅 ${it.ts ? esc(fmtFechaHora(it.ts)) : esc(fmtFechaCorta(day))}</div>
        <div class="mov-det">${esc(it.detalle)}</div></div>
      <div class="mov-lado">
        <div class="mov-monto ${it.tipo}">${it.tipo === 'ingreso' ? '+' : '−'} ${fmtMoney(it.monto)}</div>
        <div class="mov-saldo">Saldo: ${fmtMoney(acumulado)}</div>
        ${it.manualId && editable ? `<form method="post" action="/movimiento/${it.manualId}/eliminar" class="inline" onsubmit="return confirm('¿Quitar este movimiento?')">${csrfField(req)}<button class="btn small danger" type="submit">Quitar</button></form>` : ''}
      </div>
    </div>`;
  }).join('');
  res.send(layout(req, 'Movimientos', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <div class="card mov-head">
      <div class="mov-head-top">
        <span class="mov-wallet">💼</span>
        <div class="mov-head-nombres"><div class="mov-consultando">CONSULTANDO</div><div class="mov-cartera">${esc(portfolio.name)}</div></div>
        <span class="mov-estado">${s.cerrado ? 'Día cerrado ✔' : (s.caja && s.caja.day_key === day) ? 'Día abierto' : 'Caja cerrada'} · ${esc(fmtFechaCorta(day))}</span>
      </div>
      <div class="mov-div"></div>
      <div class="mov-balance-label">BALANCE</div>
      <div class="mov-balance${cuadre.saldo < 0 ? ' neg' : ''}">${fmtMoney(cuadre.saldo)}</div>
      <div class="mov-count">${items.length} movimiento${items.length === 1 ? '' : 's'} · la caja abre en $0 cada día</div>
      <div class="mov-div"></div>
      <div class="mov-totales">
        <div class="mov-total ing"><span class="mov-arrow ing">↑</span><div><span>Ingresos</span><b>${fmtMoney(cuadre.ingresos)}</b><small>pagos ${fmtMoney(s.recaudado)}${cuadre.adelantosCents ? ` + adelantos ${fmtMoney(cuadre.adelantosCents)}` : ''}${cuadre.ingMan ? ` + otros ${fmtMoney(cuadre.ingMan)}` : ''}</small></div></div>
        <div class="mov-total egr"><span class="mov-arrow egr">↓</span><div><span>Egresos</span><b>${fmtMoney(cuadre.egresos)}</b><small>desembolsos ${fmtMoney(s.desembolsado)}${cuadre.egrMan ? ` + otros ${fmtMoney(cuadre.egrMan)}` : ''}</small></div></div>
      </div>
    </div>
    <div class="mov-lista">
      ${items.length ? filas : '<div class="card"><p class="muted">Sin movimientos todavía. La caja de hoy empieza en $0.</p></div>'}
    </div>
    ${editable ? `<button type="button" class="fab" id="mov-add" aria-label="Agregar movimiento">+</button>
    <div class="mov-overlay" id="mov-overlay" hidden>
      <div class="mov-form-head">
        <button type="button" class="sheet-head-btn" id="mov-cancel">‹ Volver</button>
        <div class="mov-form-title">Nuevo movimiento</div>
        <button type="submit" form="mov-form" class="sheet-save">Guardar</button>
      </div>
      <form id="mov-form" method="post" action="/cartera/${portfolio.id}/movimientos">
        ${csrfField(req)}
        <div class="campo-card"><div class="campo-ico">⇄</div><div class="campo-main">
          <div class="campo-label">Tipo *</div>
          <div class="sheet-metodo" role="radiogroup" aria-label="Tipo de movimiento">
            <label><input type="radio" name="tipo" value="ingreso" checked> ⬆ Ingreso</label>
            <label><input type="radio" name="tipo" value="egreso"> ⬇ Egreso</label>
          </div>
          <div class="campo-ayuda">Ingreso: entra dinero a la caja. Egreso: sale dinero.</div>
        </div></div>
        <div class="campo-card"><div class="campo-ico">💵</div><div class="campo-main">
          <div class="campo-label">Valor *</div>
          <input class="campo-input" type="number" name="monto" step="0.01" min="0" inputmode="decimal" required placeholder="0">
        </div></div>
        <div class="campo-card"><div class="campo-ico">📝</div><div class="campo-main">
          <div class="campo-label">Descripción *</div>
          <input class="campo-input" name="descripcion" required placeholder="Descripción del movimiento">
        </div></div>
        <div class="campo-card"><div class="campo-ico">💼</div><div class="campo-main">
          <div class="campo-label">Cartera</div>
          <div class="campo-valor">${esc(portfolio.name)}</div>
        </div></div>
        <button class="btn primary big" type="submit">Guardar movimiento</button>
      </form>
    </div>` : '<div class="card"><p class="muted">Este día no es el de la caja abierta (o ya se cerró): los movimientos quedan solo de consulta. La caja de cada día de corte abre en $0.</p></div>'}
  `));
});

app.post('/cartera/:id/movimientos', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  // El movimiento manual entra al día de la caja abierta; sin caja, no.
  const day = stats.diaDeTrabajo(portfolio.id);
  const destino = `/cartera/${portfolio.id}/movimientos`;
  if (!day) return res.redirect(back(destino, { err: MSJ_SIN_CAJA }));
  if (diaCerradoDb(portfolio.id, day)) return res.redirect(back(destino, { err: 'El día ya está cerrado; no se pueden agregar movimientos.' }));
  const tipo = req.body.tipo === 'egreso' ? 'egreso' : 'ingreso';
  const monto = parsePesosToCents(req.body.monto);
  const descripcion = String(req.body.descripcion || '').trim();
  if (!monto) return res.redirect(back(destino, { err: 'Escribe el monto del movimiento.' }));
  if (!descripcion) return res.redirect(back(destino, { err: 'Escribe la descripción: qué ingreso o egreso es.' }));
  db.prepare('INSERT INTO movimientos (portfolio_id, day_key, tipo, monto_cents, descripcion, user_id, username) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(portfolio.id, day, tipo, monto, descripcion, req.user.id, req.user.username);
  logActividad(req.user, tipo === 'ingreso' ? 'Registró un ingreso' : 'Registró un egreso', `${descripcion}: ${fmtMoney(monto)} (${portfolio.name})`, { portfolioId: portfolio.id });
  res.redirect(back(destino, { msg: 'Movimiento agregado.' }));
});

app.post('/movimiento/:id/eliminar', auth.requireLogin, (req, res) => {
  const m = db.prepare('SELECT * FROM movimientos WHERE id = ?').get(req.params.id);
  if (!m) return res.redirect(back('/', { err: 'Movimiento no encontrado.' }));
  const portfolio = getPortfolio(req, res, m.portfolio_id);
  if (!portfolio) return;
  const destino = `/cartera/${portfolio.id}/movimientos`;
  if (m.day_key !== stats.diaDeTrabajo(portfolio.id) || diaCerradoDb(portfolio.id, m.day_key)) {
    return res.redirect(back(destino, { err: 'Solo se pueden quitar movimientos del día de la caja abierta, mientras siga abierta.' }));
  }
  db.prepare('DELETE FROM movimientos WHERE id = ?').run(m.id);
  logActividad(req.user, 'Quitó un movimiento', `${m.descripcion}: ${fmtMoney(m.monto_cents)} (${portfolio.name})`, { portfolioId: portfolio.id });
  res.redirect(back(destino, { msg: 'Movimiento quitado.' }));
});

// ================= Corte del día (panel) =================
function listaNombres(items, render) {
  if (!items.length) return '<p class="muted">Ninguno.</p>';
  return '<ul class="plain-list">' + items.map(render).join('') + '</ul>';
}
app.get('/cartera/:id/corte', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = diaVista(req, portfolio.id);
  const s = stats.statsCartera(portfolio, day);
  const cuadre = cuadreCaja(portfolio.id, day, s);
  req.drawerData = { portfolio, s };
  res.send(layout(req, 'Corte del día', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <h1>Corte del día — ${esc(portfolio.name)}</h1>
    <p class="muted">${esc(fmtFechaLarga(day))} (${day}) · ${s.cerrado ? '<b>Día cerrado ✔</b>' : '<b>Día abierto</b>'}</p>
    <p class="muted">🟢 Apertura: <b>${s.apertura ? `${esc(fmtFechaHora(s.apertura.opened_at))}${s.apertura.usuario ? ` · ${esc(s.apertura.usuario)}` : ''}` : 'sin registro'}</b> · 🔴 Cierre: <b>${s.cierre ? `${esc(fmtFechaHora(s.cierre.closed_at))}${s.cierre.usuario ? ` · ${esc(s.cierre.usuario)}` : ''}` : 'sin cierre'}</b></p>
    ${s.cerrado ? '<div class="celebra" data-celebrar>🎉 <b>¡Día cerrado!</b> Buen trabajo: los pagos de hoy ya se aplicaron a los saldos.</div>' : ''}
    <div class="card">
      <h2>Pagos recibidos (${s.pagos.length})</h2>
      ${listaNombres(s.pagos, p => `<li>${esc(p.client_name)} — <b>${fmtMoney(p.amount_cents)}</b> <span class="muted">(${metodoPagoLabel(p.metodo)})</span>${pagoExtraHtml(p)}</li>`)}
      <p><b>Total recaudado: ${fmtMoney(s.recaudado)}</b></p>
      <p>💵 En efectivo: <b>${fmtMoney(s.recaudadoEfectivo)}</b> · 🏦 Por transferencia: <b>${fmtMoney(s.recaudadoTransferencia)}</b><br>
      Efectivo en mano (efectivo − desembolsos): <b>${fmtMoney(s.recaudadoEfectivo - s.desembolsado)}</b></p>
    </div>
    <div class="card">
      <h2>No dieron pago (${s.marcas.length})</h2>
      ${listaNombres(s.marcas, m => `<li>${esc(m.client_name)} — ${m.reason === 'sin_pago' ? 'No dio pago' : 'Desembolsó de nuevo'}</li>`)}
    </div>
    <div class="card">
      <h2>Desembolsos (${s.desembolsos.length})</h2>
      ${listaNombres(s.desembolsos, d => `<li>${esc(d.client_name)} — desembolso <b>${fmtMoney(d.monto_cents)}</b> · nuevo saldo ${fmtMoney(d.saldo_cents)} · ${fmtCuotas(d.cuotas)} pagos de ${fmtMoney(d.cuota_cents)} · ${fmtFechaCorta(d.fecha_desembolso)}</li>`)}
      <p><b>Total desembolsado: ${fmtMoney(s.desembolsado)}</b></p>
    </div>
    ${s.condonaciones.length ? `<div class="card">
      <h2>Condonaciones (${s.condonaciones.length})</h2>
      ${listaNombres(s.condonaciones, cd => `<li>${esc(cd.client_name)} — <b>${fmtMoney(cd.amount_cents)}</b>${cd.descripcion ? ` <span class="muted">· ${esc(cd.descripcion)}</span>` : ''}</li>`)}
      <p><b>Total condonado: ${fmtMoney(s.condonadoCents)}</b></p>
      <p class="muted">No es dinero en caja: no suma a lo recaudado ni al saldo de caja. La condonación solo baja la deuda del cliente; ese dinero nunca entró.</p>
    </div>` : ''}
    ${s.adelantos.length ? `<div class="card adelantos-card">
      <h2 class="adelanto-titulo">Adelantos (${s.adelantos.length})</h2>
      ${listaNombres(s.adelantos, a => `<li>${esc(a.client_name)} — <b>${fmtMoney(a.amount_cents)}</b> <span class="muted">(${metodoPagoLabel(a.metodo)})</span>${a.descripcion ? ` <span class="muted">· ${esc(a.descripcion)}</span>` : ''}</li>`)}
      <p><b>Total de adelantos: ${fmtMoney(s.adelantosCents)}</b></p>
      <p class="muted">No cuentan en el recaudo de este día; se aplican en el siguiente cobro del cliente. El dinero sí entró a la caja de hoy.</p>
    </div>` : ''}
    ${s.adelantosAplicados.length ? `<div class="card adelantos-card">
      <h2 class="adelanto-titulo">Pagados con adelanto (${s.adelantosAplicados.length})</h2>
      ${listaNombres(s.adelantosAplicados, a => `<li>${esc(a.client_name)} — <b>${fmtMoney(a.amount_cents)}</b> aplicado a su saldo</li>`)}
      <p><b>Total aplicado: ${fmtMoney(s.adelantosAplicadosCents)}</b></p>
      <p class="muted">Este dinero entró a la caja el día en que se registró el adelanto; hoy solo se aplicó al saldo y cuenta como recuperado «con adelanto» en la conciliación.</p>
    </div>` : ''}
    <div class="card">
      <h2>Cuadre de caja</h2>
      <p>Ingresos: pagos ${fmtMoney(s.recaudado)}${cuadre.adelantosCents ? ` + adelantos ${fmtMoney(cuadre.adelantosCents)}` : ''}${cuadre.ingMan ? ` + otros ingresos ${fmtMoney(cuadre.ingMan)}` : ''} = <b>${fmtMoney(cuadre.ingresos)}</b><br>
      Egresos: desembolsos ${fmtMoney(s.desembolsado)}${cuadre.egrMan ? ` + otros egresos ${fmtMoney(cuadre.egrMan)}` : ''} = <b>${fmtMoney(cuadre.egresos)}</b></p>
      ${cuadre.adelantosCents ? `<p>Adelantos: 💵 efectivo <b>${fmtMoney(s.adelantosEfectivo)}</b> · 🏦 transferencia <b>${fmtMoney(s.adelantosTransferencia)}</b> <span class="muted">(entran a la caja; no son recaudo del día)</span></p>` : ''}
      <p><b>Saldo de caja del día: ${fmtMoney(cuadre.saldo)}</b></p>
      <p class="muted">Al cerrar el día, la caja queda en $0 y el siguiente día de corte abre en $0. El detalle, movimiento por movimiento, está en <a href="/cartera/${portfolio.id}/movimientos?day=${day}">Movimientos</a>.</p>
    </div>
    <div class="card">
      <h2>Sin registrar (${s.sinRegistrar.length})</h2>
      ${listaNombres(s.sinRegistrar, c => `<li>${esc(c.name)}</li>`)}
      <h2>Terminaron de pagar hoy (${s.terminadosHoy.length})</h2>
      ${listaNombres(s.terminadosHoy, c => `<li>${esc(c.name)}${c.termino_motivo === 'condonacion' ? ' <span class="muted">(deuda condonada)</span>' : ''}</li>`)}
    </div>
    <div class="actions-row">
      <a class="btn primary" href="/cartera/${portfolio.id}/corte.pdf?day=${day}">Descargar PDF de corte</a>
      <button class="btn" type="button" data-share-pdf="/cartera/${portfolio.id}/corte.pdf?day=${day}" data-share-title="Corte del día — ${esc(portfolio.name)}">Enviar PDF de corte por WhatsApp</button>
      ${s.desembolsos.length ? `<a class="btn" href="/cartera/${portfolio.id}/desembolsos.pdf?day=${day}">Descargar PDF de desembolsos</a>
      <button class="btn" type="button" data-share-pdf="/cartera/${portfolio.id}/desembolsos.pdf?day=${day}" data-share-title="Desembolsos — ${esc(portfolio.name)}">Enviar PDF de desembolsos por WhatsApp</button>` : ''}
      ${!s.cerrado && req.user.role === 'admin' ? `<form method="post" action="/cartera/${portfolio.id}/cerrar-dia" class="inline" onsubmit="return confirm('¿Cerrar el día?')">${csrfField(req)}<input type="hidden" name="day" value="${day}"><button class="btn warn" type="submit">Cerrar el día</button></form>` : ''}
    </div>
  `));
});

// ================= Clientes por semana =================
app.get('/cartera/:id/semana', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  stats.ensureWeeklySnapshots();
  req.drawerData = { portfolio, s: stats.statsCartera(portfolio, stats.diaDeTrabajo(portfolio.id) || todayKey()) };
  const actual = stats.semanaActual(portfolio.id);
  const historial = stats.historialSemanas(portfolio.id);
  const fila = (w, etiqueta) => `<tr>
      <td>${etiqueta}<br><span class="muted">${fmtFechaCorta(w.weekStart)} al ${fmtFechaCorta(w.weekEnd)}</span></td>
      <td class="num"><b>${w.activos}</b></td>
      <td class="num">${w.nuevos}</td>
      <td class="num">${w.terminados}</td>
      <td class="num">${diffSemanaHtml(w.diferencia)}</td>
    </tr>`;
  res.send(layout(req, 'Clientes por semana', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <h1>Clientes por semana — ${esc(portfolio.name)}</h1>
    <p class="muted">Cómo va creciendo o bajando la cartera, semana a semana (lunes a domingo).</p>
    <div class="card week-now">
      <h2>Semana actual</h2>
      <div class="grid stats-grid">
        <div class="card stat"><span>Clientes activos</span><b>${actual.activos}</b></div>
        <div class="card stat"><span>Nuevos esta semana</span><b>${actual.nuevos}</b></div>
        <div class="card stat"><span>Terminaron esta semana</span><b>${actual.terminados}</b></div>
        <div class="card stat"><span>Diferencia vs. semana anterior</span><b>${diffSemanaHtml(actual.diferencia)}</b></div>
      </div>
      ${actual.diferencia === null ? '<p class="muted">Es la primera semana registrada de esta cartera: la diferencia se empezará a ver desde la próxima semana.</p>' : ''}
    </div>
    <div class="card">
      <h2>Historial de cortes semanales</h2>
      ${historial.length ? `<div class="tabla-wrap"><table class="tabla">
        <thead><tr><th>Semana</th><th class="num">Activos al cierre</th><th class="num">Nuevos</th><th class="num">Terminaron</th><th class="num">Diferencia</th></tr></thead>
        <tbody>
          ${fila(actual, '<b>Semana actual</b> (en curso)')}
          ${historial.map(w => fila(w, w.esInicial ? 'Semana inicial' : 'Semana')).join('')}
        </tbody>
      </table></div>` : '<p class="muted">Todavía no hay cortes guardados.</p>'}
      <p class="muted">El corte de cada semana se guarda solo al terminar la semana. «Nuevos» son los clientes dados de alta esa semana y «Terminaron» los que acabaron de pagar esa semana.</p>
    </div>
  `));
});

// ================= Tu resumen de ayer (asesor) =================
// Pantalla que abre el aviso push del día siguiente al cierre: cómo quedó
// la cartera de ese asesor tras cerrar el día. Solo conteos y porcentajes
// (clientes en mora, % de mora y su diferencia en puntos contra la semana
// anterior, clientes activos y su diferencia, gráfica de barras del % de
// mora de las últimas 5 semanas). NUNCA muestra saldos: ni el total por
// recaudar ni la mora en pesos. Por eso tampoco se prepara req.drawerData:
// el menú lateral de esta pantalla no trae las cifras en dinero del día.
function difPuntosHtml(d) {
  if (Math.abs(d) < 0.05) return '<span class="diff same">— igual que la semana anterior</span>';
  const v = Math.abs(d).toFixed(1);
  // En la mora, subir es malo (rojo) y bajar es bueno (verde).
  return d > 0
    ? `<span class="diff down">▲ subió ${v} puntos vs. la semana anterior</span>`
    : `<span class="diff up">▼ bajó ${v} puntos vs. la semana anterior</span>`;
}
app.get('/cartera/:id/resumen-ayer', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  stats.ensureWeeklySnapshots();
  const ultimo = db.prepare('SELECT MAX(day_key) AS d FROM day_closes WHERE portfolio_id = ? AND day_key < ?')
    .get(portfolio.id, todayKey());
  if (!ultimo || !ultimo.d) {
    return res.send(layout(req, 'Tu resumen de ayer', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <h1>Tu resumen de ayer — ${esc(portfolio.name)}</h1>
    <div class="card"><p class="muted">Todavía no hay un día cerrado de esta cartera para resumir. Cuando se cierre el día, al día siguiente te llegará el aviso con tu resumen.</p></div>
  `));
  }
  const r = stats.resumenAsesor(portfolio.id, ultimo.d);
  const maxPct = Math.max(...r.semanas.map(w => w.pctMora), 1);
  const barras = r.semanas.map(w => `
      <div class="gm-col">
        <div class="gm-val">${w.pctMora.toFixed(1)}%</div>
        <div class="gm-track"><div class="gm-barra${w.esCierre ? ' cierre' : ''}" style="height:${Math.max(w.pctMora > 0 ? 6 : 0, (w.pctMora / maxPct) * 100).toFixed(0)}%"></div></div>
        <div class="gm-sem">${fmtFechaCorta(w.weekStart)}${w.esCierre ? '<br><b>esta</b>' : ''}</div>
      </div>`).join('');
  res.send(layout(req, 'Tu resumen de ayer', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <h1>Tu resumen de ayer</h1>
    <p class="muted">${esc(portfolio.name)} · Cierre del ${esc(fmtFechaLarga(r.cierreDay))}</p>
    <div class="grid stats-grid resumen-ayer-grid">
      <div class="card stat big-stat"><span>Clientes en mora</span><b>${r.clientesMora}</b><small>con 1 o más faltas en 30 días</small></div>
      <div class="card stat big-stat"><span>Mora de tu cartera</span><b>${r.pctMora.toFixed(1)}%</b><small>${difPuntosHtml(r.difPuntos)}</small></div>
      <div class="card stat big-stat"><span>Clientes activos</span><b>${r.activos}</b><small>${diffSemanaHtml(r.difActivos)} vs. la semana anterior</small></div>
    </div>
    <div class="card">
      <h2>Mora por semana (%)</h2>
      <div class="grafica-mora">${barras}</div>
      <p class="muted">El % de mora de tu cartera al cierre de cada semana (lunes a domingo). La última barra es la semana del cierre de ayer.</p>
    </div>
  `));
});

// ================= Lista de cobranza imprimible =================
// La hoja de la cartera como las listas originales: clientes activos al
// inicio del día de hoy, ordenados por pagos por cobrar, con su fecha de
// desembolso, saldo por pagar y cuota semanal, lista para imprimir o
// guardar en PDF. La fila de totales (saldo y cuota de toda la cartera)
// solo la ve la cuenta maestra; el asesor no ve el saldo total.
app.get('/cartera/:id/lista', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = stats.diaDeTrabajo(portfolio.id) || todayKey();
  const s = stats.statsCartera(portfolio, day);
  req.drawerData = { portfolio, s };
  const clientes = stats.clientesActivosAlInicio(portfolio.id, day);
  const esAdmin = req.user.role === 'admin';
  const totalSaldo = clientes.reduce((t, c) => t + c.saldo_cents, 0);
  const totalCuota = clientes.reduce((t, c) => t + c.cuota_cents, 0);
  const filas = clientes.map((c, i) => `<tr>
      <td class="num">${i + 1}</td>
      <td><b>${esc(c.name)}</b></td>
      <td>${fmtFechaCorta(c.fecha_desembolso)}</td>
      <td class="num">${fmtCuotas(c.cuotas_restantes)}</td>
      <td class="num">${fmtMoney(c.saldo_cents)}</td>
      <td class="num">${fmtMoney(c.cuota_cents)}</td>
    </tr>`).join('');
  res.send(layout(req, 'Lista de cobranza', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <h1>Lista de cobranza — ${esc(portfolio.name)}</h1>
    <p class="muted">Día de cobranza: <b>${diaCobranzaNombre(portfolio)}</b> · ${esc(fmtFechaLarga(day))} · ${clientes.length} clientes activos al inicio del día, en el orden de la hoja (por pagos por cobrar).</p>
    <div class="actions-row">
      <a class="btn primary" href="/cartera/${portfolio.id}/lista.pdf">Descargar PDF</a>
      <button class="btn" type="button" data-share-pdf="/cartera/${portfolio.id}/lista.pdf" data-share-title="Lista de cobranza — ${esc(portfolio.name)}">Compartir por WhatsApp</button>
    </div>
    <div class="card">
      ${clientes.length ? `<div class="tabla-wrap"><table class="tabla">
        <thead><tr><th class="num">#</th><th>Cliente</th><th>Fecha de desembolso</th><th class="num">Pagos por cobrar</th><th class="num">Saldo por pagar</th><th class="num">Cuota semanal</th></tr></thead>
        <tbody>${filas}
        ${esAdmin ? `<tr class="total"><td></td><td><b>TOTAL</b></td><td></td><td></td><td class="num"><b>${fmtMoney(totalSaldo)}</b></td><td class="num"><b>${fmtMoney(totalCuota)}</b></td></tr>` : ''}
        </tbody>
      </table></div>` : '<p class="muted">Sin clientes activos en esta cartera.</p>'}
      ${esAdmin ? '' : '<p class="muted">La hoja en PDF trae los mismos datos, sin fila de totales.</p>'}
    </div>
  `));
});
app.get('/cartera/:id/lista.pdf', auth.requireLogin, async (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = stats.diaDeTrabajo(portfolio.id) || todayKey();
  const clientes = stats.clientesActivosAlInicio(portfolio.id, day);
  const buf = await pdfs.listaPDF({
    portfolioName: portfolio.name, dayKey: day,
    diaCobranza: diaCobranzaNombre(portfolio),
    clientes, esAdmin: req.user.role === 'admin',
  });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="lista-cobranza-${portfolio.id}-${day}.pdf"`);
  res.send(buf);
});

// ================= Clientes (antes «Directorio de clientes») =================
// Enlace directo al chat de WhatsApp de un número (mismo criterio que waLink:
// si son 10 dígitos se antepone el 52 de México).
function waChatLink(phone) {
  const p = String(phone || '').replace(/\D/g, '');
  if (!p) return null;
  const full = p.length === 10 ? '52' + p : p;
  return `https://wa.me/${full}`;
}
app.get('/cartera/:id/directorio', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const todos = db.prepare('SELECT * FROM clients WHERE portfolio_id = ? ORDER BY name COLLATE NOCASE ASC').all(portfolio.id);
  req.drawerData = { portfolio, s: stats.statsCartera(portfolio, stats.diaDeTrabajo(portfolio.id) || todayKey()) };
  const nActivos = todos.filter(c => !c.termino_day_key).length;
  const nTerminados = todos.length - nActivos;
  // Personas registradas SIN crédito desde esta cartera (botón «+» de esta
  // misma pantalla): se mezclan en la lista con chip «Sin crédito» hasta
  // que reciban un crédito en esta cartera; entonces su renglón pasa a ser
  // el normal de cliente y este desaparece.
  const personasSinCredito = db.prepare(`SELECT pr.* FROM personas pr WHERE pr.portfolio_id = ?
    AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.persona_id = pr.id AND c.portfolio_id = ?)
    ORDER BY pr.nombre COLLATE NOCASE ASC`).all(portfolio.id, portfolio.id);
  // Lista limpia estilo la referencia de Víctor: renglones con cuadrito de
  // foto o iniciales en pastel, nombre, dirección con pin y chip de estado.
  // El buscador y los chips filtran en el navegador (public/app.js).
  const filasClientes = todos.map(c => {
    const estado = !c.termino_day_key ? 'activo' : c.termino_motivo === 'condonacion' ? 'condonado' : 'terminado';
    const chipHtml = estado === 'activo'
      ? '<span class="cli-chip ok">✓ Activo</span>'
      : estado === 'condonado'
        ? '<span class="cli-chip cond">💙 Condonado</span>'
        : '<span class="cli-chip fin">Terminado</span>';
    const avatar = c.foto
      ? `<a class="cli-ava foto" href="/cliente/${c.id}/estado"><img src="/cliente/${c.id}/foto" alt="Foto de ${esc(c.name)}" loading="lazy"></a>`
      : `<a class="cli-ava" style="background:${colorAvatar(c)}" href="/cliente/${c.id}/estado">${esc(inicialesNombre(c.name))}</a>`;
    const dirHtml = c.lat
      ? `<a class="cli-dir link" target="_blank" rel="noopener" href="${mapaLink(c.lat, c.lng)}" title="Ver ubicación">${PIN_SVG}<span>${c.direccion ? esc(c.direccion) : 'Ver ubicación'}</span></a>`
      : c.direccion
        ? `<span class="cli-dir">${PIN_SVG}<span>${esc(c.direccion)}</span></span>`
        : '<span class="cli-dir sin">Sin dirección registrada</span>';
    const extras = [];
    if (c.phone) extras.push(`📞 ${esc(c.phone)}`);
    const ref = [c.referencia_nombre, c.referencia_telefono].filter(Boolean).map(esc).join(' · ');
    if (ref) extras.push(`Ref: ${ref}`);
    if (c.referencia) extras.push(`Referencia: ${esc(c.referencia)}`);
    const wa = waChatLink(c.phone);
    const waMsg = waMensajePagoLink(c);
    return { k: normalizarTexto(c.name), html: `<div class="cli-row" data-dir-row data-name="${esc(c.name)}" data-estado="${estado}" data-href="/cliente/${c.id}/estado">
      ${avatar}
      <div class="cli-info">
        <a class="cli-nombre" href="/cliente/${c.id}/estado">${esc(c.name)}</a>
        ${dirHtml}
        ${extras.length ? `<div class="cli-extra">${extras.join(' &nbsp;·&nbsp; ')}</div>` : ''}
      </div>
      <div class="cli-side">
        ${chipHtml}
        <div class="cli-btns">
          ${waMsg ? `<a class="cli-btn" target="_blank" rel="noopener" href="${waMsg}" title="Enviar mensaje por WhatsApp" aria-label="Enviar mensaje por WhatsApp a ${esc(c.name)}">💬</a>` : ''}
          ${wa ? `<a class="cli-btn" target="_blank" rel="noopener" href="${wa}" title="Abrir WhatsApp" aria-label="Abrir WhatsApp de ${esc(c.name)}">📲</a>` : ''}
          <a class="cli-btn" href="/cliente/${c.id}/editar?volver=directorio" title="Editar" aria-label="Editar a ${esc(c.name)}">✏️</a>
        </div>
      </div>
    </div>` };
  });
  const filasPersonas = personasSinCredito.map(p => {
    const urlEditar = `/persona/${p.id}/editar?cartera=${portfolio.id}`;
    const extras = [];
    if (p.phone) extras.push(`📞 ${esc(p.phone)}`);
    const ref = [p.referencia_nombre, p.referencia_telefono].filter(Boolean).map(esc).join(' · ');
    if (ref) extras.push(`Ref: ${ref}`);
    if (p.referencia) extras.push(`Referencia: ${esc(p.referencia)}`);
    return { k: normalizarTexto(p.nombre), html: `<div class="cli-row" data-dir-row data-name="${esc(p.nombre)}" data-estado="sin-credito" data-href="${urlEditar}">
      <a class="cli-ava" style="background:${colorAvatar({ id: 'p' + p.id })}" href="${urlEditar}">${esc(inicialesNombre(p.nombre))}</a>
      <div class="cli-info">
        <a class="cli-nombre" href="${urlEditar}">${esc(p.nombre)}</a>
        ${p.direccion ? `<span class="cli-dir">${PIN_SVG}<span>${esc(p.direccion)}</span></span>` : '<span class="cli-dir sin">Sin dirección registrada</span>'}
        ${extras.length ? `<div class="cli-extra">${extras.join(' &nbsp;·&nbsp; ')}</div>` : ''}
      </div>
      <div class="cli-side">
        <span class="cli-chip sincred">Sin crédito</span>
        <div class="cli-btns">
          <a class="cli-btn" href="${urlEditar}" title="Editar datos" aria-label="Editar datos de ${esc(p.nombre)}">✏️</a>
        </div>
      </div>
    </div>` };
  });
  // Clientes y personas sin crédito mezclados en un solo orden alfabético.
  const filas = [...filasClientes, ...filasPersonas]
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
    .map(f => f.html).join('');
  const hayFilas = todos.length > 0 || personasSinCredito.length > 0;
  res.send(layout(req, 'Clientes', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera ${esc(portfolio.name)}</a></p>
    <h1>Clientes</h1>
    <p class="muted">Cartera ${esc(portfolio.name)} · Dirección, WhatsApp y referencia de cada cliente. Toca un cliente para ver su estado de cuenta; los que dicen «Sin crédito» solo tienen sus datos registrados y al tocarlos se editan.${req.user.role === 'admin' ? ' Con el botón + registras a una persona sin crédito.' : ''}</p>
    <div class="cc-search">
      <input type="search" id="buscar-directorio" placeholder="Buscar cliente..." value="${esc(req.query.q || '')}" autocomplete="off">
    </div>
    <div class="chips-row" id="chips-directorio">
      <button type="button" class="fchip active" data-filter="todos">Todos <b>${todos.length + personasSinCredito.length}</b></button>
      <button type="button" class="fchip" data-filter="activos">Activos <b>${nActivos}</b></button>
      <button type="button" class="fchip" data-filter="terminados">Terminados <b>${nTerminados}</b></button>
    </div>
    ${hayFilas ? `<div class="dir-lista" id="lista-directorio">${filas}</div>
    <p class="muted" id="dir-sin-resultados" hidden>Ningún cliente coincide con la búsqueda.</p>` : '<p class="muted">Esta cartera aún no tiene clientes.</p>'}
    ${req.user.role === 'admin' ? `
    <button type="button" class="fab" id="persona-add" aria-label="Agregar persona">+</button>
    <div class="mov-overlay" id="persona-overlay" hidden>
      <div class="mov-form-head">
        <button type="button" class="sheet-head-btn" id="persona-cancel">‹ Volver</button>
        <div class="mov-form-title">Nuevo cliente</div>
        <button type="submit" form="form-persona-nueva" class="sheet-save">Guardar</button>
      </div>
      <form method="post" action="/cartera/${portfolio.id}/personas" id="form-persona-nueva">
        ${csrfField(req)}
        <p class="muted">Solo los datos de la persona, <b>sin crédito</b>. Cuando le des un crédito, en Ventas búscala como renovación y quedará enlazada a este registro.</p>
        ${camposPersonaHtml({}, true)}
        <button class="btn primary big" type="submit">Guardar</button>
      </form>
    </div>` : ''}
  `));
});

// ================= Persona sin crédito (alta y edición de solo datos) =================
// Registrar a una persona NO mueve dinero: no exige caja abierta. Solo la
// cuenta maestra, como las altas. Con el aviso anti-duplicados de siempre:
// si el nombre completo ya existe como persona, se avisa y no se duplica.
app.post('/cartera/:id/personas', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  const nombre = String(req.body.nombre || '').trim();
  const apellido = String(req.body.apellido || '').trim();
  if (!nombre || !apellido) {
    return res.redirect(back(`/cartera/${portfolio.id}/directorio`, { err: 'El nombre y el apellido son obligatorios.' }));
  }
  const nombreCompleto = `${nombre} ${apellido}`;
  const norm = normalizarTexto(nombreCompleto);
  const existe = db.prepare('SELECT * FROM personas').all().find(p => normalizarTexto(p.nombre) === norm);
  if (existe) {
    return res.redirect(back(`/cartera/${portfolio.id}/directorio`, { err: `Ya existe una persona registrada como «${existe.nombre}». No se creó un registro doble: búscala en la lista para editar sus datos.` }));
  }
  db.prepare(`INSERT INTO personas (nombre, phone, direccion, referencia, referencia_nombre, referencia_telefono, foto, created_at, portfolio_id)
              VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
    .run(nombreCompleto, txtLimpio(req.body.phone),
      componerDireccion(req.body.calle, req.body.colonia, req.body.municipio),
      txtLimpio(req.body.referencia), txtLimpio(req.body.referencia_nombre), txtLimpio(req.body.referencia_telefono),
      todayKey(), portfolio.id);
  logActividad(req.user, 'Registró una persona sin crédito', `${nombreCompleto} (${portfolio.name})`, { portfolioId: portfolio.id });
  res.redirect(back(`/cartera/${portfolio.id}/directorio`, { msg: `Persona registrada sin crédito: ${nombreCompleto}` }));
});

// Edición de los datos de una persona (el mismo formulario, precargado):
// es la pantalla que abre el renglón «Sin crédito» de la lista de Clientes.
app.get('/persona/:id/editar', auth.requireLogin, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  const p = db.prepare('SELECT * FROM personas WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.status(404).send('Persona no encontrada');
  const carteraId = Number(req.query.cartera) || p.portfolio_id || null;
  const portfolio = carteraId ? db.prepare('SELECT * FROM portfolios WHERE id = ?').get(carteraId) : null;
  const urlVolver = portfolio ? `/cartera/${portfolio.id}/directorio` : '/';
  const nom = dividirNombre(p.nombre);
  const dir = dividirDireccion(p.direccion);
  const valores = {
    nombre: nom.nombre, apellido: nom.apellido, phone: p.phone || '',
    calle: dir.calle, colonia: dir.colonia, municipio: dir.municipio,
    referencia: p.referencia || '', referencia_nombre: p.referencia_nombre || '',
    referencia_telefono: p.referencia_telefono || '',
  };
  res.send(layout(req, 'Editar datos', `
    <div class="mov-overlay">
      <div class="mov-form-head">
        <a class="sheet-head-btn" href="${urlVolver}">‹ Volver</a>
        <div class="mov-form-title">Editar cliente</div>
        <button type="submit" form="form-persona-editar" class="sheet-save">Guardar</button>
      </div>
      <form method="post" action="/persona/${p.id}/editar" id="form-persona-editar">
        ${csrfField(req)}
        <input type="hidden" name="cartera" value="${portfolio ? portfolio.id : ''}">
        <p class="muted">Datos de la persona${portfolio ? ` · registrada en la cartera ${esc(portfolio.name)}` : ''}. Al guardar se actualiza su registro; si tiene créditos, esos no cambian aquí.</p>
        ${camposPersonaHtml(valores, false)}
        <button class="btn primary big" type="submit">Guardar</button>
      </form>
    </div>`));
});
app.post('/persona/:id/editar', auth.requireLogin, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  const p = db.prepare('SELECT * FROM personas WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.status(404).send('Persona no encontrada');
  const carteraId = Number(req.body.cartera) || p.portfolio_id || null;
  const destino = carteraId ? `/cartera/${carteraId}/directorio` : '/';
  const nombreCompleto = componerNombre(req.body.nombre, req.body.apellido);
  if (!nombreCompleto) {
    return res.redirect(back(`/persona/${p.id}/editar?cartera=${carteraId || ''}`, { err: 'El nombre es obligatorio.' }));
  }
  const norm = normalizarTexto(nombreCompleto);
  const choque = db.prepare('SELECT * FROM personas WHERE id != ?').all(p.id)
    .find(x => normalizarTexto(x.nombre) === norm);
  if (choque) {
    return res.redirect(back(destino, { err: `Ya existe otra persona registrada como «${choque.nombre}»; no se guardó el cambio para no duplicar registros.` }));
  }
  db.prepare(`UPDATE personas SET nombre = ?, phone = ?, direccion = ?, referencia = ?,
              referencia_nombre = ?, referencia_telefono = ? WHERE id = ?`)
    .run(nombreCompleto, txtLimpio(req.body.phone),
      componerDireccion(req.body.calle, req.body.colonia, req.body.municipio),
      txtLimpio(req.body.referencia), txtLimpio(req.body.referencia_nombre), txtLimpio(req.body.referencia_telefono),
      p.id);
  logActividad(req.user, 'Editó los datos de una persona', nombreCompleto, carteraId ? { portfolioId: carteraId } : {});
  res.redirect(back(destino, { msg: `Datos actualizados: ${nombreCompleto}` }));
});

// ================= Resumen del día =================
function resumenTexto(portfolio, day, s) {
  const L = [];
  L.push(`RESUMEN DEL DÍA — ${portfolio.name}`);
  L.push(`Fecha: ${fmtFechaLarga(day)}`);
  L.push(`Se esperaba cobrar: ${fmtMoney(s.esperado)}`);
  L.push(`Recaudado: ${fmtMoney(s.recaudado)}`);
  L.push(`Falta por cobrar: ${fmtMoney(Math.max(0, s.esperado - s.recaudado))}`);
  L.push(`Avance: ${s.pctCobrado.toFixed(1)}%`);
  L.push('');
  L.push(`YA PAGARON (${s.pagos.length}):`);
  for (const p of s.pagos) L.push(`- ${p.client_name}: ${fmtMoney(p.amount_cents)}`);
  L.push('');
  L.push(`FALTAN POR PAGAR (${s.sinRegistrar.length}):`);
  for (const c of s.sinRegistrar) L.push(`- ${c.name}: cuota ${fmtMoney(c.cuota_cents)}`);
  L.push('');
  L.push(`NO DIERON PAGO (${s.marcas.length}):`);
  for (const m of s.marcas) L.push(`- ${m.client_name}: ${m.reason === 'sin_pago' ? 'No dio pago' : 'Desembolsó de nuevo'}`);
  L.push('');
  L.push(`DESEMBOLSARON HOY (${s.desembolsos.length}):`);
  for (const d of s.desembolsos) L.push(`- ${d.client_name}: ${fmtMoney(d.monto_cents)}`);
  L.push('');
  L.push(`CONDONADOS HOY (${s.condonaciones.length}):`);
  for (const cd of s.condonaciones) L.push(`- ${cd.client_name}: ${fmtMoney(cd.amount_cents)}`);
  L.push('');
  L.push(`ADELANTOS DE HOY (${s.adelantos.length}):`);
  for (const a of s.adelantos) L.push(`- ${a.client_name}: ${fmtMoney(a.amount_cents)}`);
  if (s.adelantos.length) L.push('(No cuentan en el recaudo de este día; se aplican en el siguiente cobro del cliente)');
  if (s.adelantosAplicados.length) {
    L.push('');
    L.push(`PAGARON CON ADELANTO (${s.adelantosAplicados.length}):`);
    for (const a of s.adelantosAplicados) L.push(`- ${a.client_name}: ${fmtMoney(a.amount_cents)} aplicado a su saldo`);
  }
  const cuadre = cuadreCaja(portfolio.id, day, s);
  L.push('');
  L.push('CUADRE DE CAJA:');
  L.push(`Ingresos: ${fmtMoney(cuadre.ingresos)}`);
  L.push(`Egresos: ${fmtMoney(cuadre.egresos)}`);
  L.push(`Saldo de caja: ${fmtMoney(cuadre.saldo)}`);
  return L.join('\n');
}
// ---------- Ruta en mapa (clientes con ubicación GPS guardada) ----------
app.get('/cartera/:id/mapa', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  req.drawerData = { portfolio, s: stats.statsCartera(portfolio, stats.diaDeTrabajo(portfolio.id) || todayKey()) };
  const activos = stats.clientesActivos(portfolio.id);
  const conUbi = activos.filter(c => c.lat && c.lng);
  const sinUbi = activos.filter(c => !c.lat || !c.lng);
  const puntos = conUbi.map(c => ({ id: c.id, name: c.name, lat: c.lat, lng: c.lng, cuota: fmtMoney(c.cuota_cents), saldo: fmtMoney(c.saldo_cents) }));
  const mapaHtml = conUbi.length ? `
    <div id="mapa" class="mapa"></div>
    <p><button type="button" class="btn small" id="btn-mi-ubicacion">Mostrar mi ubicación</button></p>
    <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
    <script>
      (function () {
        var puntos = ${JSON.stringify(puntos).replace(/</g, '\\u003c')};
        var map = L.map('mapa');
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
        var grupo = [];
        puntos.forEach(function (p) {
          var m = L.marker([p.lat, p.lng]).addTo(map);
          m.bindPopup('<b>' + p.name + '</b><br>Cuota: ' + p.cuota + '<br>Saldo: ' + p.saldo + '<br><a href="/cliente/' + p.id + '/estado">Estado de cuenta</a> · <a target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=' + p.lat + ',' + p.lng + '">Cómo llegar</a>');
          grupo.push([p.lat, p.lng]);
        });
        map.fitBounds(grupo, { padding: [30, 30] });
        var btn = document.getElementById('btn-mi-ubicacion');
        if (btn) btn.addEventListener('click', function () {
          if (!navigator.geolocation) return;
          navigator.geolocation.getCurrentPosition(function (pos) {
            var ll = [pos.coords.latitude, pos.coords.longitude];
            L.circleMarker(ll, { radius: 8, color: '#0d2b52', fillColor: '#2f7fe0', fillOpacity: 0.9 }).addTo(map).bindPopup('Estás aquí').openPopup();
            map.setView(ll, 15);
          }, function () { alert('No se pudo obtener tu ubicación.'); }, { enableHighAccuracy: true, timeout: 8000 });
        });
      })();
    </script>` : '<div class="card"><p class="muted">Todavía ningún cliente de esta cartera tiene ubicación guardada. La ubicación se guarda desde <b>Editar</b> de cada cliente, con el botón «Guardar mi ubicación actual», estando en su domicilio.</p></div>';
  res.send(layout(req, `Ruta en mapa — ${portfolio.name}`, `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <h1>Ruta en mapa · ${esc(portfolio.name)}</h1>
    <p class="muted">${conUbi.length} de ${activos.length} clientes con ubicación guardada.</p>
    ${mapaHtml}
    ${sinUbi.length ? `<div class="card"><h2>Sin ubicación guardada (${sinUbi.length})</h2><ul class="plain-list">${sinUbi.map(c => `<li>${esc(c.name)} — <a href="/cliente/${c.id}/editar">Editar para guardar su ubicación</a></li>`).join('')}</ul></div>` : ''}
  `, '<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">'));
});

// ---------- Bitácora de actividad (solo la cuenta maestra) ----------
app.get('/bitacora', auth.requireAdmin, (req, res) => {
  const usuarios = db.prepare('SELECT username, display_name FROM users ORDER BY display_name').all();
  const carteras = db.prepare('SELECT * FROM portfolios ORDER BY id').all();
  const fUser = String(req.query.user || '');
  const fCartera = Number(req.query.cartera || 0);
  const fDia = /^\d{4}-\d{2}-\d{2}$/.test(req.query.dia || '') ? req.query.dia : todayKey();
  // El día es hora de Chihuahua (UTC-6 fijo): en UTC va de las 06:00 del día
  // a las 06:00 del día siguiente.
  let rows = db.prepare('SELECT * FROM actividad WHERE ts >= ? AND ts < ? ORDER BY id DESC LIMIT 1000')
    .all(`${fDia} 06:00:00`, `${addDaysKey(fDia, 1)} 06:00:00`);
  if (fUser) rows = rows.filter(r => r.username === fUser);
  if (fCartera) rows = rows.filter(r => r.portfolio_id === fCartera);
  const nombreCartera = id => { const p = carteras.find(x => x.id === id); return p ? p.name : ''; };
  res.send(layout(req, 'Bitácora de actividad', `
    <p><a href="/admin">← Volver a administración</a></p>
    <h1>Bitácora de actividad</h1>
    <p class="muted">Todo lo que hace cada asesor queda registrado aquí: pagos con su hora y ubicación, marcas, cambios y cierres de día.</p>
    <form method="get" action="/bitacora" class="filtros-bitacora">
      <label>Asesor <select name="user"><option value="">Todos</option>${usuarios.map(u => `<option value="${esc(u.username)}" ${fUser === u.username ? 'selected' : ''}>${esc(u.display_name)} (${esc(u.username)})</option>`).join('')}</select></label>
      <label>Cartera <select name="cartera"><option value="">Todas</option>${carteras.map(p => `<option value="${p.id}" ${fCartera === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
      <label>Día <input type="date" name="dia" value="${fDia}"></label>
      <button class="btn small primary" type="submit">Filtrar</button>
    </form>
    ${rows.length ? `<div class="tabla-wrap"><table class="tabla">
      <thead><tr><th>Hora</th><th>Asesor</th><th>Acción</th><th>Detalle</th><th>Ubicación</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${fmtHora(r.ts)}</td>
        <td>${esc(r.username || '')}${r.portfolio_id ? `<br><span class="muted">${esc(nombreCartera(r.portfolio_id))}</span>` : ''}</td>
        <td>${esc(r.accion)}</td>
        <td>${esc(r.detalle || '')}</td>
        <td>${r.lat ? `<a target="_blank" rel="noopener" href="${mapaLink(r.lat, r.lng)}">Ver</a>` : '<span class="muted">—</span>'}</td>
      </tr>`).join('')}</tbody></table></div>` : '<p class="muted">Sin actividad registrada con esos filtros.</p>'}
  `));
});

app.get('/cartera/:id/resumen', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = diaVista(req, portfolio.id);
  const s = stats.statsCartera(portfolio, day);
  req.drawerData = { portfolio, s };
  const pct = Math.min(100, Math.max(0, s.pctCobrado));
  res.send(layout(req, 'Resumen del día', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <h1>Resumen del día — ${esc(portfolio.name)}</h1>
    <p class="muted">${esc(fmtFechaLarga(day))}</p>
    <div class="grid stats-grid">
      <div class="card stat"><span>Se esperaba cobrar</span><b>${fmtMoney(s.esperado)}</b></div>
      <div class="card stat"><span>Recaudado</span><b>${fmtMoney(s.recaudado)}</b></div>
      <div class="card stat"><span>💵 En efectivo</span><b>${fmtMoney(s.recaudadoEfectivo)}</b></div>
      <div class="card stat"><span>🏦 Por transferencia</span><b>${fmtMoney(s.recaudadoTransferencia)}</b></div>
      <div class="card stat"><span>Falta por cobrar</span><b>${fmtMoney(Math.max(0, s.esperado - s.recaudado))}</b></div>
      <div class="card stat"><span>Avance</span><b>${s.pctCobrado.toFixed(1)}%</b></div>
    </div>
    <div data-progress data-recaudado-cents="${s.recaudado}" data-esperado-cents="${s.esperado}" data-cerrado="${s.cerrado ? 1 : 0}">
      <div class="progress big"><div class="fill" data-fill style="width:0%"></div></div>
      <p class="motivador" data-motivador></p>
    </div>
    <div class="grid stats-grid">
      ${req.user.role === 'admin' ? `<div class="card stat"><span>Saldo por recaudar</span><b>${fmtMoney(s.saldoPorRecaudar)}</b><small>total de la cartera · solo cuenta maestra</small></div>` : ''}
      <div class="card stat${s.moraSaldoCents ? ' mora-on' : ''}"><span>Mora de la cartera</span><b>${s.moraSaldoCents ? s.pctMoraSaldo.toFixed(1) : '0'}%</b><small>${s.moraSaldoCents ? `${fmtMoney(s.moraSaldoCents)} en mora · ${s.moraClientes} cliente${s.moraClientes === 1 ? '' : 's'} (saldo completo, semáforo)` : 'Sin mora'}</small></div>
    </div>
    <div class="card"><h2>Ya pagaron (${s.pagos.length})</h2>
      ${listaNombres(s.pagos, p => `<li>${esc(p.client_name)} — <b>${fmtMoney(p.amount_cents)}</b> <span class="muted">(${metodoPagoLabel(p.metodo)})</span>${pagoExtraHtml(p)}</li>`)}</div>
    <div class="card"><h2>Faltan por pagar (${s.sinRegistrar.length})</h2>
      ${listaNombres(s.sinRegistrar, c => { const ap = (s.aplicadoPorCliente || {})[c.id] || 0; return `<li>${esc(c.name)} — cuota ${fmtMoney(c.cuota_cents)}${ap ? ` <span class="muted">· con adelanto aplicado de ${fmtMoney(ap)}, le faltan ${fmtMoney(Math.max(0, c.cuota_cents - ap))}</span>` : ''}</li>`; })}</div>
    <div class="card"><h2>No dieron pago (${s.marcas.length})</h2>
      ${listaNombres(s.marcas, m => `<li>${esc(m.client_name)} — ${m.reason === 'sin_pago' ? 'No dio pago' : 'Desembolsó de nuevo'}</li>`)}</div>
    <div class="card"><h2>Desembolsaron hoy (${s.desembolsos.length})</h2>
      ${listaNombres(s.desembolsos, d => `<li>${esc(d.client_name)} — <b>${fmtMoney(d.monto_cents)}</b></li>`)}</div>
    <div class="card"><h2>Condonados hoy (${s.condonaciones.length})</h2>
      ${listaNombres(s.condonaciones, cd => `<li>${esc(cd.client_name)} — <b>${fmtMoney(cd.amount_cents)}</b>${cd.descripcion ? ` <span class="muted">· ${esc(cd.descripcion)}</span>` : ''}</li>`)}</div>
    ${s.adelantos.length ? `<div class="card adelantos-card"><h2 class="adelanto-titulo">Adelantos de hoy (${s.adelantos.length})</h2>
      ${listaNombres(s.adelantos, a => `<li>${esc(a.client_name)} — <b>${fmtMoney(a.amount_cents)}</b> <span class="muted">(${metodoPagoLabel(a.metodo)})</span>${a.descripcion ? ` <span class="muted">· ${esc(a.descripcion)}</span>` : ''}</li>`)}
      <p><b>Total de adelantos: ${fmtMoney(s.adelantosCents)}</b></p>
      <p class="muted">No cuentan en el recaudo de este día; se aplican en el siguiente cobro del cliente.</p></div>` : ''}
    ${s.adelantosAplicados.length ? `<div class="card adelantos-card"><h2 class="adelanto-titulo">Pagaron con adelanto (${s.adelantosAplicados.length})</h2>
      ${listaNombres(s.adelantosAplicados, a => `<li>${esc(a.client_name)} — <b>${fmtMoney(a.amount_cents)}</b> aplicado a su saldo</li>`)}
      <p class="muted">Este dinero entró a la caja el día del adelanto; hoy solo se aplicó al saldo.</p></div>` : ''}
    <div class="actions-row">
      <a class="btn primary" href="/cartera/${portfolio.id}/resumen.pdf?day=${day}">Descargar PDF</a>
      <button class="btn" type="button" data-share-pdf="/cartera/${portfolio.id}/resumen.pdf?day=${day}" data-share-title="Resumen del día — ${esc(portfolio.name)}">Enviar PDF por WhatsApp</button>
      <a class="btn" target="_blank" rel="noopener" href="${waLink('', resumenTexto(portfolio, day, s))}">Enviar en texto por WhatsApp</a>
    </div>
  `));
});

// ================= Estado de cuenta =================
function estadoDatos(clientId) {
  const c = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  const portfolio = db.prepare('SELECT * FROM portfolios WHERE id = ?').get(c.portfolio_id);
  const pagos = db.prepare('SELECT * FROM payments WHERE client_id = ? ORDER BY day_key ASC, id ASC').all(clientId);
  const marcas = db.prepare('SELECT * FROM no_payments WHERE client_id = ? ORDER BY day_key ASC, id ASC').all(clientId);
  const desembolsos = db.prepare('SELECT * FROM disbursements WHERE client_id = ? ORDER BY day_key ASC, id ASC').all(clientId);
  const condonaciones = db.prepare('SELECT * FROM condonaciones WHERE client_id = ? ORDER BY day_key ASC, id ASC').all(clientId);
  const adelantos = db.prepare('SELECT * FROM adelantos WHERE client_id = ? ORDER BY day_key ASC, id ASC').all(clientId);
  const totalPagado = pagos.reduce((s, p) => s + p.amount_cents, 0);
  const totalCondonado = condonaciones.reduce((s, cd) => s + cd.amount_cents, 0);
  // Faltas de los últimos 30 días: la base del semáforo del estado de cuenta,
  // la misma regla que el semáforo de las tarjetas.
  const faltas30 = db.prepare("SELECT COUNT(*) AS n FROM no_payments WHERE client_id = ? AND reason = 'sin_pago' AND day_key >= ?")
    .get(clientId, addDaysKey(todayKey(), -30)).n;
  return { c, portfolio, pagos, marcas, desembolsos, condonaciones, adelantos, totalPagado, totalCondonado, faltas30 };
}
function estadoTexto(clientId) {
  const { c, portfolio, pagos, desembolsos, condonaciones, adelantos, totalPagado } = estadoDatos(clientId);
  const L = [];
  L.push('ESTADO DE CUENTA — RED VALOR');
  L.push(`Cliente: ${c.name}`);
  L.push(`Cartera: ${portfolio.name}`);
  L.push(`Fecha de desembolso: ${fmtFechaCorta(c.fecha_desembolso)}`);
  L.push(`Saldo restante: ${fmtMoney(c.saldo_cents)}`);
  L.push(`Pagos por cobrar: ${fmtCuotas(c.cuotas_restantes)} de ${fmtMoney(c.cuota_cents)}`);
  L.push('');
  L.push('PAGOS:');
  if (!pagos.length) L.push('- Sin pagos registrados.');
  for (const p of pagos) L.push(`- ${fmtFechaCorta(p.day_key)}: ${fmtMoney(p.amount_cents)}`);
  L.push(`Total pagado: ${fmtMoney(totalPagado)}`);
  if (desembolsos.length) {
    L.push('');
    L.push('DESEMBOLSOS:');
    for (const d of desembolsos) {
      L.push(`- ${fmtFechaCorta(d.fecha_desembolso)}: monto entregado ${fmtMoney(d.monto_cents)} · nuevo saldo ${fmtMoney(d.saldo_cents)} · ${fmtCuotas(d.cuotas)} pagos de ${fmtMoney(d.cuota_cents)}`);
    }
  }
  if (condonaciones.length) {
    L.push('');
    L.push('CONDONACIONES:');
    for (const cd of condonaciones) {
      L.push(`- ${fmtFechaCorta(cd.day_key)}: deuda condonada ${fmtMoney(cd.amount_cents)}${cd.descripcion ? ` · ${cd.descripcion}` : ''}`);
    }
  }
  if (adelantos.length) {
    L.push('');
    L.push('ADELANTOS:');
    for (const a of adelantos) {
      L.push(`- ${fmtFechaCorta(a.day_key)}: adelanto ${fmtMoney(a.amount_cents)} (se aplica en su siguiente cobro)`);
      if (a.estado === 'aplicado' && a.applied_day_key) {
        L.push(`- ${fmtFechaCorta(a.applied_day_key)}: adelanto aplicado ${fmtMoney(a.amount_cents)}`);
      }
    }
  }
  return L.join('\n');
}
app.get('/cliente/:id/estado', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const { portfolio, pagos, marcas, desembolsos, condonaciones, adelantos, totalPagado, totalCondonado, faltas30 } = estadoDatos(c.id);
  // Día de la caja abierta de la cartera: el botón «Cancelar condonación»
  // de cada evento solo aparece (para la cuenta maestra) mientras la caja
  // del día de esa condonación siga abierta.
  const diaTrabajoEstado = stats.diaDeTrabajo(c.portfolio_id);
  // Tarjeta resumen estilo «Lista de Pagos»: saldo, avance, total/pagado y el
  // desglose capital/interés (capital = total ÷ 1.44, o el monto otorgado
  // real cuando el crédito se registró por desembolso). El total del
  // crédito incluye lo condonado: fue deuda real aunque no se pagó.
  const totalCredito = totalPagado + totalCondonado + c.saldo_cents;
  const capital = c.monto_otorgado_cents != null ? c.monto_otorgado_cents : Math.round(totalCredito / 1.44);
  const interes = Math.max(0, totalCredito - capital);
  const pctInteres = capital > 0 ? (interes / capital) * 100 : 0;
  const pctPagado = totalCredito > 0 ? (totalPagado / totalCredito) * 100 : 0;
  const sem = faltas30 <= 0
    ? { cls: 'bueno', label: 'Buen cliente', detalle: 'sin faltas en 30 días' }
    : faltas30 === 1
      ? { cls: 'obs', label: 'En observación', detalle: '1 falta en 30 días' }
      : { cls: 'atencion', label: 'Requiere atención', detalle: `${faltas30} faltas en 30 días` };
  const conUbicacion = pagos.filter(p => p.lat && p.lng).length;
  // Otros créditos de la misma persona (renovaciones enlazadas): se
  // muestran para que se vea el historial completo de la persona.
  const otrosCreditos = creditosDePersona(c.persona_id, c.id);
  // Historial en línea de tiempo, lo más reciente primero: pagos (con su
  // forma de pago), días sin pago y redesembolsos.
  const eventos = [];
  for (const p of pagos) eventos.push({ tipo: 'pago', fecha: p.day_key, id: p.id, p });
  for (const m of marcas) if (m.reason === 'sin_pago') eventos.push({ tipo: 'nopago', fecha: m.day_key, id: m.id, m });
  for (const d of desembolsos) eventos.push({ tipo: 'desembolso', fecha: d.day_key, id: d.id, d });
  for (const cd of condonaciones) eventos.push({ tipo: 'condonacion', fecha: cd.day_key, id: cd.id, cd });
  for (const a of adelantos) {
    eventos.push({ tipo: 'adelanto', fecha: a.day_key, id: a.id, a });
    if (a.estado === 'aplicado' && a.applied_day_key) eventos.push({ tipo: 'adelanto-aplicado', fecha: a.applied_day_key, id: a.id, a });
  }
  eventos.sort((a, b) => (a.fecha > b.fecha ? -1 : a.fecha < b.fecha ? 1 : b.id - a.id));
  const itemHtml = (ev) => {
    if (ev.tipo === 'pago') {
      const p = ev.p;
      const hora = fmtHora(p.created_at);
      return `<div class="tl-item">
        <div class="tl-node pago">${p.metodo === 'transferencia' ? '🏦' : '💵'}</div>
        <div class="tl-card">
          <div class="tl-row"><b>Pago</b><span class="tl-monto">${fmtMoney(p.amount_cents)}</span></div>
          <div class="tl-sub">${fmtFechaCorta(p.day_key)}${hora ? ` · ${hora}` : ''} · #${p.id}</div>
          <div class="tl-div"></div>
          <div class="tl-row"><span class="muted">Forma de pago</span><b>${metodoPagoLabel(p.metodo)}</b></div>
          ${p.descripcion ? `<div class="tl-row"><span class="muted">Descripción</span><span>${esc(p.descripcion)}</span></div>` : ''}
        </div>
      </div>`;
    }
    if (ev.tipo === 'nopago') {
      return `<div class="tl-item">
        <div class="tl-node nopago">✕</div>
        <div class="tl-card">
          <div class="tl-row"><b class="tl-nopago-txt">No dio pago</b></div>
          <div class="tl-sub">${fmtFechaCorta(ev.m.day_key)}</div>
        </div>
      </div>`;
    }
    if (ev.tipo === 'condonacion') {
      const cd = ev.cd;
      const hora = fmtHora(cd.created_at);
      // Cancelar la condonación desde aquí: solo la cuenta maestra y solo
      // mientras la caja del día de la condonación siga abierta.
      const btnCancelar = (req.user.role === 'admin' && diaTrabajoEstado === cd.day_key)
        ? `<div class="tl-div"></div><form method="post" action="/condonacion/${cd.id}/cancelar" onsubmit="return confirm('¿Cancelar esta condonación? El saldo del cliente sube de vuelta a como estaba.')">${csrfField(req)}<input type="hidden" name="volver" value="estado"><button class="btn small danger" type="submit">Cancelar condonación</button></form>`
        : '';
      return `<div class="tl-item">
        <div class="tl-node condonacion">💙</div>
        <div class="tl-card">
          <div class="tl-row"><b>Deuda condonada</b><span class="tl-monto cond">−${fmtMoney(cd.amount_cents)}</span></div>
          <div class="tl-sub">${fmtFechaCorta(cd.day_key)}${hora ? ` · ${hora}` : ''} · No es dinero en caja</div>
          ${cd.descripcion ? `<div class="tl-div"></div><div class="tl-row"><span class="muted">Motivo</span><span>${esc(cd.descripcion)}</span></div>` : ''}
          ${btnCancelar}
        </div>
      </div>`;
    }
    if (ev.tipo === 'adelanto') {
      const a = ev.a;
      const hora = fmtHora(a.created_at);
      return `<div class="tl-item">
        <div class="tl-node adelanto">🟠</div>
        <div class="tl-card">
          <div class="tl-row"><b>Adelanto</b><span class="tl-monto adel">${fmtMoney(a.amount_cents)}</span></div>
          <div class="tl-sub">${fmtFechaCorta(a.day_key)}${hora ? ` · ${hora}` : ''} · Se aplica en su siguiente cobro · no bajó el saldo de ese día</div>
          <div class="tl-div"></div>
          <div class="tl-row"><span class="muted">Forma de pago</span><b>${metodoPagoLabel(a.metodo)}</b></div>
          <div class="tl-row"><span class="muted">Estado</span><b>${a.estado === 'aplicado' && a.applied_day_key ? `Aplicado el ${fmtFechaCorta(a.applied_day_key)}` : 'Pendiente de aplicar'}</b></div>
          ${a.descripcion ? `<div class="tl-row"><span class="muted">Descripción</span><span>${esc(a.descripcion)}</span></div>` : ''}
        </div>
      </div>`;
    }
    if (ev.tipo === 'adelanto-aplicado') {
      const a = ev.a;
      return `<div class="tl-item">
        <div class="tl-node adelanto">✔</div>
        <div class="tl-card">
          <div class="tl-row"><b>Adelanto aplicado</b><span class="tl-monto adel">−${fmtMoney(a.amount_cents)}</span></div>
          <div class="tl-sub">${fmtFechaCorta(a.applied_day_key)} · Se aplicó a su saldo este día (adelanto del ${fmtFechaCorta(a.day_key)})</div>
        </div>
      </div>`;
    }
    const d = ev.d;
    return `<div class="tl-item">
      <div class="tl-node desembolso">$</div>
      <div class="tl-card">
        <div class="tl-row"><b>Desembolsó de nuevo</b><span class="tl-monto navy">${fmtMoney(d.monto_cents)}</span></div>
        <div class="tl-sub">${fmtFechaCorta(d.fecha_desembolso)} · Nuevo saldo ${fmtMoney(d.saldo_cents)} · ${fmtCuotas(d.cuotas)} pagos de ${fmtMoney(d.cuota_cents)}</div>
      </div>
    </div>`;
  };
  res.send(layout(req, 'Estado de cuenta', `
    <p><a href="/cartera/${c.portfolio_id}">← Volver a la cartera</a></p>
    <h1>Estado de cuenta</h1>
    <div class="card venta-card">
      <div class="venta-top"><span class="venta-tag">CRÉDITO · ${esc(portfolio.name).toUpperCase()}</span><span class="venta-saldo-label">SALDO</span></div>
      <div class="venta-head"><div class="venta-nombre">${esc(c.name)}</div><div class="venta-saldo">${fmtMoney(c.saldo_cents)}</div></div>
      <div class="progress venta-progress"><div class="fill verde" style="width:${pctPagado.toFixed(1)}%"></div></div>
      <div class="venta-boxes">
        <div class="venta-box"><span>TOTAL</span><b>${fmtMoney(totalCredito)}</b></div>
        <div class="venta-box"><span>PAGADO</span><b class="verde-txt">${fmtMoney(totalPagado)}</b></div>
      </div>
      <div class="venta-row"><span>Valor neto (capital)</span><b>${fmtMoney(capital)}</b></div>
      <div class="venta-row"><span>Interés</span><b>${fmtMoney(interes)} · ${pctInteres.toFixed(1)}%</b></div>
      <div class="venta-row"><span>Cuota semanal</span><b>${fmtMoney(c.cuota_cents)}</b></div>
      <div class="venta-row"><span>Pagos que le restan</span><b>${fmtCuotas(c.cuotas_restantes)}</b></div>
      <div class="venta-row"><span>Fecha de desembolso</span><b>${fmtFechaCorta(c.fecha_desembolso)}</b></div>
      ${totalCondonado ? `<div class="venta-row"><span>Deuda condonada</span><b>${fmtMoney(totalCondonado)}</b></div>` : ''}
      ${c.termino_day_key ? `<div class="venta-row"><span>${c.termino_motivo === 'condonacion' ? 'Crédito condonado' : 'Crédito terminado'}</span><b>${fmtFechaCorta(c.termino_day_key)}</b></div>` : ''}
      <div class="sem-chip ${sem.cls}"><span class="sem-dot"></span>${sem.label} · ${sem.detalle}</div>
      <div class="venta-btns">
        <a class="btn primary" href="/cliente/${c.id}/estado.pdf">Descargar estado PDF</a>
        <button class="btn" type="button" data-share-pdf="/cliente/${c.id}/estado.pdf" data-share-title="Estado de cuenta — ${esc(c.name)}">Enviar PDF por WhatsApp</button>
        ${conUbicacion ? `<a class="btn" href="/cliente/${c.id}/mapa-pagos">Ver ubicaciones de pagos</a>` : ''}
        <a class="btn" target="_blank" rel="noopener" href="${waLink(c.phone, estadoTexto(c.id))}">Enviar en texto por WhatsApp</a>
      </div>
    </div>
    ${otrosCreditos.length ? `<div class="card">
      <h2>Créditos de este cliente</h2>
      <p class="muted">Esta persona tiene ${otrosCreditos.length + 1} créditos registrados en Red Valor; este es uno de ellos.</p>
      ${otrosCreditos.map(cr => `<div class="credito-row">
        <div><b>${esc(cr.cartera)}</b> · Desembolso ${fmtFechaCorta(cr.fecha)} · Total ${fmtMoney(cr.total)}<br>
        <span class="chip ${cr.activo ? 'warn' : cr.estado === 'Condonado' ? 'neutral' : 'ok'}">${cr.estado}</span></div>
        <a class="btn small" href="/cliente/${cr.id}/estado">Ver estado</a>
      </div>`).join('')}
    </div>` : ''}
    <div class="hist-head"><h2>Historial</h2><span class="hist-count">${eventos.length}</span></div>
    ${eventos.length ? `<div class="timeline">${eventos.map(itemHtml).join('')}</div>` : '<p class="muted">Sin movimientos registrados en la aplicación.</p>'}
  `));
});
app.get('/cliente/:id/estado.pdf', auth.requireLogin, async (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const datos = estadoDatos(c.id);
  const buf = await pdfs.estadoPDF({ ...datos, fechaEmision: todayKey() });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="estado-cuenta-${c.id}.pdf"`);
  res.send(buf);
});
// Ubicaciones de los pagos de un cliente: cada pago registrado en la app
// guarda el GPS del celular que lo cobró; aquí se ven en el mapa.
app.get('/cliente/:id/mapa-pagos', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const pagos = db.prepare('SELECT * FROM payments WHERE client_id = ? ORDER BY day_key DESC, id DESC').all(c.id);
  const conUbi = pagos.filter(p => p.lat && p.lng);
  const puntos = conUbi.map(p => ({ lat: p.lat, lng: p.lng, fecha: fmtFechaCorta(p.day_key), monto: fmtMoney(p.amount_cents), metodo: metodoPagoLabel(p.metodo) }));
  const mapaHtml = conUbi.length ? `
    <div id="mapa" class="mapa"></div>
    <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
    <script>
      (function () {
        var puntos = ${JSON.stringify(puntos).replace(/</g, '\\u003c')};
        var map = L.map('mapa');
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
        var grupo = [];
        puntos.forEach(function (p) {
          var m = L.marker([p.lat, p.lng]).addTo(map);
          m.bindPopup('<b>Pago ' + p.monto + '</b><br>' + p.fecha + ' · ' + p.metodo);
          grupo.push([p.lat, p.lng]);
        });
        map.fitBounds(grupo, { padding: [30, 30] });
      })();
    </script>` : '<div class="card"><p class="muted">Ningún pago de este cliente tiene ubicación guardada todavía. La ubicación se guarda sola cuando el asesor registra el pago con el GPS de su celular activado.</p></div>';
  res.send(layout(req, `Ubicaciones de pagos — ${c.name}`, `
    <p><a href="/cliente/${c.id}/estado">← Volver al estado de cuenta</a></p>
    <h1>Ubicaciones de pagos</h1>
    <p class="muted">${esc(c.name)} · ${conUbi.length} de ${pagos.length} pagos con ubicación guardada.</p>
    ${mapaHtml}
  `, '<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">'));
});

// ================= Recibo de pago =================
function reciboDatos(payment) {
  const c = db.prepare('SELECT * FROM clients WHERE id = ?').get(payment.client_id);
  const lleva = db.prepare('SELECT COUNT(*) AS n FROM payments WHERE client_id = ? AND id <= ?').get(c.id, payment.id).n;
  const saldoDespues = Math.max(0, c.saldo_cents - (payment.applied ? 0 : payment.amount_cents));
  let restan = c.cuotas_restantes;
  if (!payment.applied && payment.amount_cents >= c.cuota_cents) restan = Math.max(0, restan - 1);
  if (saldoDespues === 0) restan = 0;
  return { c, lleva, restan, saldoDespues };
}
function reciboTexto(payment) {
  const { c, saldoDespues } = reciboDatos(payment);
  return [
    'RECIBO DE PAGO — RED VALOR',
    `Cliente: ${c.name}`,
    `Fecha del pago: ${fmtFechaLarga(payment.day_key)}`,
    `Monto del pago: ${fmtMoney(payment.amount_cents)}`,
    `Forma de pago: ${metodoPagoLabel(payment.metodo)}`,
    `Nuevo saldo: ${fmtMoney(saldoDespues)}`,
    'Gracias por su pago.',
  ].join('\n');
}
app.get('/pago/:id/recibo', auth.requireLogin, (req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.status(404).send('Pago no encontrado');
  if (!auth.canAccessPortfolio(req.user, p.portfolio_id)) return res.status(403).send(auth.forbiddenPage());
  const { c, lleva, restan, saldoDespues } = reciboDatos(p);
  res.send(layout(req, 'Recibo de pago', `
    <p><a href="/cartera/${p.portfolio_id}">← Volver a la cartera</a></p>
    <div class="card">
      <h1>Recibo de pago</h1>
      ${req.query.msg ? `<div class="flash ok">${esc(req.query.msg)}</div>` : ''}
      <p><b>Cliente:</b> ${esc(c.name)}<br>
      <b>Fecha del pago:</b> ${esc(fmtFechaLarga(p.day_key))}<br>
      <b>Monto del pago:</b> ${fmtMoney(p.amount_cents)}<br>
      <b>Forma de pago:</b> ${metodoPagoLabel(p.metodo)}<br>
      <b>Nuevo saldo:</b> ${fmtMoney(saldoDespues)}<br>
      <b>Pagos que lleva:</b> ${lleva} · <b>Pagos que le restan:</b> ${fmtCuotas(restan)}</p>
      <div class="actions-row">
        <a class="btn primary" href="/pago/${p.id}/recibo.pdf">Descargar recibo PDF</a>
        <button class="btn" type="button" data-share-pdf="/pago/${p.id}/recibo.pdf" data-share-title="Recibo de pago — ${esc(c.name)}">Enviar recibo PDF por WhatsApp</button>
        <a class="btn" target="_blank" rel="noopener" href="${waLink(c.phone, reciboTexto(p))}">Enviar recibo en texto por WhatsApp</a>
      </div>
      ${c.phone ? '' : '<p class="muted">Este cliente no tiene teléfono guardado: al enviar por WhatsApp podrás elegir el contacto. El teléfono se guarda en Editar cliente.</p>'}
    </div>
  `));
});
app.get('/pago/:id/recibo.pdf', auth.requireLogin, async (req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.status(404).send('Pago no encontrado');
  if (!auth.canAccessPortfolio(req.user, p.portfolio_id)) return res.status(403).send(auth.forbiddenPage());
  const { c, lleva, restan } = reciboDatos(p);
  const buf = await pdfs.reciboPDF({ clientName: c.name, fechaPago: p.day_key, montoCents: p.amount_cents, pagosLleva: lleva, pagosRestan: restan, metodo: p.metodo });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="recibo-${p.id}.pdf"`);
  res.send(buf);
});

// ================= PDFs de cartera =================
app.get('/cartera/:id/corte.pdf', auth.requireLogin, async (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = diaVista(req, portfolio.id);
  const s = stats.statsCartera(portfolio, day);
  s.cuadre = cuadreCaja(portfolio.id, day, s);
  const buf = await pdfs.cortePDF({ portfolioName: portfolio.name, dayKey: day, stats: s });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="corte-${portfolio.id}-${day}.pdf"`);
  res.send(buf);
});
app.get('/cartera/:id/desembolsos.pdf', auth.requireLogin, async (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = diaVista(req, portfolio.id);
  const s = stats.statsCartera(portfolio, day);
  const buf = await pdfs.desembolsosPDF({ portfolioName: portfolio.name, dayKey: day, stats: s });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="desembolsos-${portfolio.id}-${day}.pdf"`);
  res.send(buf);
});
app.get('/cartera/:id/resumen.pdf', auth.requireLogin, async (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = diaVista(req, portfolio.id);
  const s = stats.statsCartera(portfolio, day);
  const buf = await pdfs.resumenPDF({ portfolioName: portfolio.name, dayKey: day, stats: s });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="resumen-${portfolio.id}-${day}.pdf"`);
  res.send(buf);
});

// ================= Resumen de carteras (panel de cajas, solo maestra) =================
// Panel de control de cajas de Víctor (2026-12-02, estilo la app de
// referencia): lista todas las carteras con el estado de su caja y su
// saldo de caja del momento, y el detalle de cada una con el resumen
// completo de su caja. ABRIR Y CERRAR SOLO SE HACE DESDE AQUÍ (las rutas
// /abrir-caja y /cerrar-dia siguen siendo solo-admin). Los asesores ni
// ven el enlace (solo va en la navegación de la cuenta maestra) ni
// pueden entrar: requireAdmin les devuelve 403.
function asesorDeCartera(portfolioId) {
  const rows = db.prepare(`SELECT u.display_name FROM user_portfolios up
    JOIN users u ON u.id = up.user_id
    WHERE up.portfolio_id = ? AND u.role != 'admin' ORDER BY u.display_name`).all(portfolioId);
  return rows.length ? rows.map(r => r.display_name).join(', ') : 'Sin asesor asignado';
}
// Día que resume el panel para una cartera: el de su caja abierta; si
// está cerrada, el de su última caja (para ver cómo quedó al cerrar);
// si nunca ha tenido caja, el día calendario.
function diaPanel(portfolio) {
  const ult = stats.ultimaCaja(portfolio.id);
  return { ult, day: stats.diaDeTrabajo(portfolio.id) || (ult ? ult.day_key : todayKey()) };
}

app.get('/resumen-carteras', auth.requireAdmin, (req, res) => {
  const portfolios = db.prepare('SELECT * FROM portfolios ORDER BY id').all();
  const tarjetas = portfolios.map(p => {
    const { day } = diaPanel(p);
    const s = stats.statsCartera(p, day);
    const cuadre = cuadreCaja(p.id, day, s);
    const abierta = !!s.caja;
    return `<div class="card rc-card">
      <div class="rc-head"><h2>${esc(p.name)}</h2><span class="rc-chip ${abierta ? 'abierta' : 'cerrada'}">${abierta ? '🟢 Abierta' : '⚪ Cerrada'}</span></div>
      <div class="rc-rows">
        <div class="drow"><span>Asesor</span><b>${esc(asesorDeCartera(p.id))}</b></div>
        <div class="drow"><span>Día de cobranza</span><b>${diaCobranzaNombre(p)}</b></div>
        <div class="drow"><span>Clientes activos</span><b>${s.conteos.activos}</b></div>
        ${abierta ? `<div class="drow"><span>🟢 Apertura</span><b>${esc(fmtFechaHora(s.caja.opened_at))} · por ${esc(stats.nombreUsuario(s.caja.opened_by) || '')}</b></div>` : ''}
        <div class="drow"><span>💰 Saldo de caja</span><b class="${cuadre.saldo < 0 ? 'rc-neg' : 'rc-pos'}">${fmtMoney(cuadre.saldo)}</b></div>
      </div>
      <div class="rc-actions">
        <a class="btn" href="/resumen-carteras/${p.id}">Ver resumen</a>
        ${abierta
          ? `<form method="post" action="/cartera/${p.id}/cerrar-dia" onsubmit="return confirm('¿Cerrar la caja de ${esc(p.name)}? Se genera el corte del día.')">${csrfField(req)}<input type="hidden" name="day" value="${s.caja.day_key}"><button class="btn danger" type="submit">🔴 Cerrar caja</button></form>`
          : `<form method="post" action="/cartera/${p.id}/abrir-caja" onsubmit="return confirm('¿Abrir la caja de ${esc(p.name)}?')">${csrfField(req)}<button class="btn primary" type="submit">🟢 Abrir caja</button></form>`}
      </div>
    </div>`;
  }).join('');
  // Totales globales: lo que antes mostraba el «Resumen general», sumado
  // de todas las carteras, cada una con el día de su caja abierta (la
  // función resumenGeneral ya resuelve el día de trabajo por cartera).
  const { global } = stats.resumenGeneral(todayKey());
  const totalesHtml = `
    <div class="grid stats-grid">
      <div class="card stat"><span>Saldo por recaudar (todas)</span><b>${fmtMoney(global.saldoPorRecaudar)}</b><small>Capital ${fmtMoney(global.capitalPorRecaudar)} · Interés ${fmtMoney(global.interesPorRecaudar)}</small></div>
      <div class="card stat"><span>Esperado (todas)</span><b>${fmtMoney(global.esperado)}</b><small>del día de trabajo de cada cartera</small></div>
      <div class="card stat"><span>Recaudo del día (todas)</span><b>${fmtMoney(global.recaudado)}</b><small>${global.pctCobrado.toFixed(1)}% de lo esperado</small></div>
      <div class="card stat"><span>Mora del día (todas)</span><b>${fmtMoney(global.moraCents)}</b><small>${global.pctMora.toFixed(1)}% · ${global.conteos.noDieronPago} no dieron pago</small></div>
    </div>`;
  const comoSeCalcula = `
    <details class="card">
      <summary><b>Cómo se calcula</b></summary>
      <ul class="plain-list">
        <li><b>Capital e interés por recaudar:</b> el interés de los créditos es fijo del 44%, así que el saldo por recaudar se reparte como capital = saldo ÷ 1.44 e interés = saldo − capital. En los créditos registrados como desembolso se conserva además el monto otorgado real.</li>
        <li><b>Porcentaje cobrado:</b> lo recaudado hoy entre lo esperado hoy.</li>
        <li><b>Visitas de hoy:</b> clientes ya registrados hoy (pagaron, no dieron pago o desembolsaron de nuevo) entre los clientes por visitar de la cartera. El círculo de recaudo usa el mismo porcentaje cobrado.</li>
        <li><b>Mora de hoy:</b> solo cuenta la cuota de los clientes marcados «No dio pago». Quienes desembolsaron de nuevo no son mora, porque su crédito anterior se liquidó con el nuevo desembolso; quienes quedaron sin registrar tampoco cuentan como mora.</li>
        <li><b>Conciliación del día:</b> se iba a recuperar la suma de las cuotas de todos los clientes activos al inicio del día; a eso se le restan las cuotas de quienes desembolsaron de nuevo (ya no se esperaban) y las de las ventas condonadas ese día (esa deuda ya no se debe), y queda lo esperado; de lo esperado se restan los no pagos y los sin registrar, y el resultado es lo recuperado. La cuenta cierra exacta.</li>
        <li><b>Adelantos:</b> el dinero que un cliente deja pagado por adelantado entra a la caja el día que se registra, pero ese día NO cuenta como recaudo ni en la conciliación (su saldo todavía no baja). Al abrir la siguiente caja de su cartera, el adelanto se aplica a su saldo y ese día cuenta como recuperado «con adelanto» en la conciliación, sin entrar otra vez a la caja.</li>
      </ul>
    </details>`;
  res.send(layout(req, 'Resumen de carteras', `
    <h1>🧾 Resumen de carteras</h1>
    <p class="muted">Panel de cajas de la cuenta maestra: desde aquí se abre y se cierra la caja de cada cartera. Toca «Ver resumen» para el detalle completo de una caja.</p>
    ${totalesHtml}
    ${tarjetas}
    ${comoSeCalcula}
  `));
});

app.get('/resumen-carteras/:id', auth.requireAdmin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const { ult, day } = diaPanel(portfolio);
  const s = stats.statsCartera(portfolio, day);
  req.drawerData = { portfolio, s };
  const cuadre = cuadreCaja(portfolio.id, day, s);
  const abierta = !!s.caja;
  const cajaRef = s.caja || ult; // la caja que se está resumiendo
  const aperturaTxt = cajaRef
    ? `${fmtFechaHora(cajaRef.opened_at)} · por ${esc(stats.nombreUsuario(cajaRef.opened_by) || '—')}`
    : 'sin registro';
  const cierreTxt = cajaRef && cajaRef.closed_at
    ? `${fmtFechaHora(cajaRef.closed_at)} · por ${esc(stats.nombreUsuario(cajaRef.closed_by) || '—')}`
    : (s.cierre ? `${fmtFechaHora(s.cierre.closed_at)}${s.cierre.usuario ? ` · por ${esc(s.cierre.usuario)}` : ''}` : null);
  const bandasTotales = `
      <div class="rc-dinero">
        <div class="dband entra"><span class="dband-ico">💵</span><span class="dband-txt">+ Recaudo del día</span><b>${fmtMoney(s.recaudado)}</b></div>
        <div class="dband det"><span class="dband-ico">💵</span><span class="dband-txt">En efectivo</span><b>${fmtMoney(s.recaudadoEfectivo)}</b></div>
        <div class="dband det"><span class="dband-ico">🏦</span><span class="dband-txt">Por transferencia</span><b>${fmtMoney(s.recaudadoTransferencia)}</b></div>
        <div class="dband sale"><span class="dband-ico">💸</span><span class="dband-txt">− Desembolsado</span><b>${fmtMoney(s.desembolsado)}</b></div>
        <span class="drawer-label drawer-sub">MOVIMIENTOS</span>
        <div class="dband entra"><span class="dband-ico">📈</span><span class="dband-txt">+ Ingresos</span><b>${fmtMoney(cuadre.ingMan)}</b></div>
        <div class="dband sale"><span class="dband-ico">📉</span><span class="dband-txt">− Egresos</span><b>${fmtMoney(cuadre.egrMan)}</b></div>
        <div class="dmov-list" data-mov-lista>${movManualesListaHtml(cuadre)}</div>
        ${s.condonaciones.length ? `<div class="dband det"><span class="dband-ico">💙</span><span class="dband-txt">Deudas condonadas</span><b>${s.condonaciones.length} · ${fmtMoney(s.condonadoCents)}</b></div>` : ''}
        ${s.adelantosCents ? `<div class="dband adel"><span class="dband-ico">🟠</span><span class="dband-txt">Adelantos (entran a caja)</span><b>${fmtMoney(s.adelantosCents)}</b></div>` : ''}
        <div class="dband total${cuadre.saldo < 0 ? ' neg' : ''}"><span class="dband-ico">💰</span><span class="dband-txt">Saldo de caja</span><b>${fmtMoney(cuadre.saldo)}</b></div>
      </div>`;
  // Lo que el «Resumen general» mostraba de esta cartera, calculado para
  // el mismo día del detalle (el día de la caja): saldo por recaudar con
  // su desglose, esperado, avance y la conciliación completa del día.
  const resumenGeneralCartera = `
    <div class="card">
      <h2>Resumen general de la cartera</h2>
      <div class="big-num">${fmtMoney(s.saldoPorRecaudar)}</div>
      <div class="muted">saldo por recaudar</div>
      <div class="rc-rows">
        <div class="drow"><span>Capital por recaudar</span><b>${fmtMoney(s.capitalPorRecaudar)}</b></div>
        <div class="drow"><span>Interés por recaudar</span><b>${fmtMoney(s.interesPorRecaudar)}</b></div>
        <div class="drow"><span>Esperado del día</span><b>${fmtMoney(s.esperado)}</b></div>
        <div class="drow"><span>Avance del día</span><b>${s.pctCobrado.toFixed(1)}%</b></div>
      </div>
      <h3>Conciliación del día</h3>
      <ul class="plain-list">
        <li>Se iba a recuperar: <b>${fmtMoney(s.seIbaARecuperar)}</b></li>
        <li>− Desembolsos (cuotas liquidadas): <b>${fmtMoney(s.ajusteDesembolsos)}</b></li>
        ${s.ajusteCondonaciones ? `<li>− Condonaciones (cuotas de ventas condonadas hoy): <b>${fmtMoney(s.ajusteCondonaciones)}</b></li>` : ''}
        <li>= Lo esperado: <b>${fmtMoney(s.esperado)}</b></li>
        <li>− No dieron pago: <b>${fmtMoney(s.moraCents)}</b></li>
        <li>− Sin registrar: <b>${fmtMoney(s.sinRegistrarCents)}</b></li>
        <li>= Se recuperó: <b>${fmtMoney(s.recuperado != null ? s.recuperado : s.recaudado)}</b>${s.adelantosAplicadosCents ? ` <span class="muted">(incluye ${fmtMoney(s.adelantosAplicadosCents)} con adelanto)</span>` : ''}</li>
      </ul>
    </div>`;
  res.send(layout(req, `Resumen de cartera — ${portfolio.name}`, `
    <p><a href="/resumen-carteras">← Resumen de carteras</a></p>
    <h1>Resumen de cartera — ${esc(portfolio.name)}</h1>
    <p class="rc-chips"><span class="rc-chip ${abierta ? 'abierta' : 'cerrada'}">${abierta ? '🟢 Abierta' : '⚪ Cerrada'}</span> <span class="rc-chip info">Día de cobranza: ${diaCobranzaNombre(portfolio)}</span> <span class="rc-chip info">Día de la caja: ${esc(fmtFechaCorta(day))}</span></p>
    ${abierta
      ? `<p class="muted">🟢 Apertura: <b>${aperturaTxt}</b></p>`
      : cierreTxt
        ? `<p class="muted">🔴 Último cierre: <b>${cierreTxt}</b></p>`
        : '<p class="muted">Esta cartera aún no tiene caja registrada.</p>'}
    <div class="rc-actions">
      <a class="btn" href="/cartera/${portfolio.id}/corte.pdf?day=${day}">⬇️ Exportar</a>
      <a class="btn" href="/cartera/${portfolio.id}/corte?day=${day}">✂️ Ver corte del día</a>
    </div>
    ${abierta
      ? `<form method="post" action="/cartera/${portfolio.id}/cerrar-dia" onsubmit="return confirm('¿Cerrar la caja de ${esc(portfolio.name)}? Se genera el corte del día y ya no se podrán registrar pagos hasta abrir otra caja.')">${csrfField(req)}<input type="hidden" name="day" value="${day}"><button class="btn danger big" type="submit">🔴 Cerrar</button></form>`
      : `<form method="post" action="/cartera/${portfolio.id}/abrir-caja" onsubmit="return confirm('¿Abrir la caja de ${esc(portfolio.name)}?')">${csrfField(req)}<button class="btn primary big" type="submit">🟢 Abrir caja</button></form>`}
    <div class="rc-bandas">
      <div class="rc-banda verde"><span>RECAUDO DEL DÍA</span><b>${fmtMoney(s.recaudado)}</b></div>
      <div class="rc-banda roja"><span>DESEMBOLSOS</span><b>${fmtMoney(s.desembolsado)}</b></div>
      <div class="rc-banda total${cuadre.saldo < 0 ? ' neg' : ''}"><span>TOTAL CAJA</span><b>${fmtMoney(cuadre.saldo)}</b></div>
    </div>
    <div class="card">
      <h2>Resumen de caja</h2>
      <h3>Información</h3>
      <div class="rc-rows">
        <div class="drow"><span>Fecha y hora de apertura</span><b>${aperturaTxt}</b></div>
        <div class="drow"><span>Abierta por</span><b>${cajaRef ? esc(stats.nombreUsuario(cajaRef.opened_by) || '—') : '—'}</b></div>
        ${cierreTxt ? `<div class="drow"><span>Fecha y hora de cierre</span><b>${cierreTxt}</b></div>` : ''}
        <div class="drow"><span>Asesor</span><b>${esc(asesorDeCartera(portfolio.id))}</b></div>
        <div class="drow"><span>Día de cobranza</span><b>${diaCobranzaNombre(portfolio)}</b></div>
        <div class="drow"><span>Estado</span><b>${abierta ? '🟢 Abierta' : '⚪ Cerrada'}</b></div>
      </div>
      <h3>Operativo</h3>
      <div class="rc-rows">
        <div class="drow"><span>Clientes activos</span><b>${s.conteos.activos}</b></div>
        <div class="drow"><span>Clientes nuevos de la caja</span><b>${s.conteos.desembolsaron}</b></div>
        <div class="drow"><span>Pagaron</span><b>${s.conteos.pagaron}</b></div>
        <div class="drow"><span>No pagos</span><b>${s.conteos.noDieronPago}</b></div>
        <div class="drow"><span>Sin registrar</span><b>${s.conteos.sinRegistrar}</b></div>
        <div class="drow"><span>Pagos en efectivo</span><b>${fmtMoney(s.recaudadoEfectivo)}</b></div>
        <div class="drow"><span>Pagos por transferencia</span><b>${fmtMoney(s.recaudadoTransferencia)}</b></div>
      </div>
      <h3>Totales de caja</h3>
      ${bandasTotales}
    </div>
    ${resumenGeneralCartera}
  `));
});

// ================= Resumen general → fusionado en Resumen de carteras =================
// El antiguo apartado «Resumen general» desapareció (Víctor, 2026-12-02):
// sus datos viven ahora en el panel «Resumen de carteras» (totales globales
// en la lista y, por cartera, saldo/capital/interés, esperado, avance y
// conciliación en el detalle). La ruta vieja redirige al panel para que
// ningún enlace guardado truene.
app.get('/resumen-general', auth.requireAdmin, (req, res) => res.redirect('/resumen-carteras'));

// ================= Administración (solo cuenta maestra) =================
app.get('/admin', auth.requireAdmin, (req, res) => {
  const users = db.prepare('SELECT * FROM users ORDER BY id').all();
  const portfolios = db.prepare('SELECT * FROM portfolios ORDER BY id').all();
  const userRows = users.map(u => {
    const asignadas = new Set(db.prepare('SELECT portfolio_id FROM user_portfolios WHERE user_id = ?').all(u.id).map(r => r.portfolio_id));
    const checks = portfolios.map(p => `<label class="check"><input type="checkbox" name="portfolio_${p.id}" ${asignadas.has(p.id) ? 'checked' : ''}> ${esc(p.name)}</label>`).join('');
    return `<div class="card">
      <h3>${esc(u.display_name)} <span class="muted">(${esc(u.username)})</span> ${u.role === 'admin' ? '<span class="chip warn">Maestra</span>' : '<span class="chip neutral">Asesor</span>'} ${u.active ? '' : '<span class="chip bad">Desactivado</span>'}</h3>
      ${u.role !== 'admin' ? `<form method="post" action="/admin/usuarios/${u.id}/carteras">${csrfField(req)}<div class="checks">${checks}</div><button class="btn small" type="submit">Guardar carteras</button></form>` : '<p class="muted">La cuenta maestra ve todas las carteras.</p>'}
      <div class="actions-row">
        <form method="post" action="/admin/usuarios/${u.id}/clave" class="inline">${csrfField(req)}<input type="text" name="password" placeholder="Nueva contraseña" required minlength="6"><button class="btn small" type="submit">Restablecer contraseña</button></form>
        <form method="post" action="/admin/usuarios/${u.id}/activar" class="inline">${csrfField(req)}<button class="btn small ${u.active ? 'danger' : 'primary'}" type="submit">${u.active ? 'Desactivar' : 'Activar'}</button></form>
      </div>
    </div>`;
  }).join('');
  res.send(layout(req, 'Administración', `
    <h1>Administración</h1>
    <h2>Usuarios</h2>
    ${userRows}
    <div class="card">
      <h3>Crear usuario asesor</h3>
      <form method="post" action="/admin/usuarios">
        ${csrfField(req)}
        <label>Usuario (para entrar)<input name="username" required pattern="[a-zA-Z0-9._-]+" placeholder="ej. adriel"></label>
        <label>Nombre<input name="display_name" required placeholder="ej. Adriel"></label>
        <label>Contraseña<input name="password" required minlength="6"></label>
        <div class="checks">${portfolios.map(p => `<label class="check"><input type="checkbox" name="portfolio_${p.id}"> ${esc(p.name)}</label>`).join('')}</div>
        <button class="btn primary" type="submit">Crear usuario</button>
      </form>
    </div>
    <div class="card">
      <h3>Carteras</h3>
      <ul class="plain-list">${portfolios.map(p => `<li>${esc(p.name)}</li>`).join('')}</ul>
      <form method="post" action="/admin/carteras">
        ${csrfField(req)}
        <label>Nombre de la cartera nueva<input name="name" required></label>
        <button class="btn" type="submit">Crear cartera</button>
      </form>
    </div>
  `));
});
app.post('/admin/usuarios', auth.requireAdmin, (req, res) => {
  const { username, display_name, password } = req.body;
  const uname = String(username || '').trim().toLowerCase();
  if (!uname || !display_name || !password || String(password).length < 6) {
    return res.redirect(back('/admin', { err: 'Revisa los datos del usuario (contraseña de al menos 6 caracteres).' }));
  }
  const exists = db.prepare('SELECT 1 AS ok FROM users WHERE username = ?').get(uname);
  if (exists) return res.redirect(back('/admin', { err: 'Ese usuario ya existe.' }));
  const info = db.prepare('INSERT INTO users (username, display_name, role, password_hash) VALUES (?, ?, ?, ?)')
    .run(uname, String(display_name).trim(), 'asesor', auth.hashPassword(password));
  const portfolios = db.prepare('SELECT id FROM portfolios').all();
  for (const p of portfolios) {
    if (req.body[`portfolio_${p.id}`]) {
      db.prepare('INSERT OR IGNORE INTO user_portfolios (user_id, portfolio_id) VALUES (?, ?)').run(info.lastInsertRowid, p.id);
    }
  }
  res.redirect(back('/admin', { msg: `Usuario ${uname} creado.` }));
});
app.post('/admin/usuarios/:id/carteras', auth.requireAdmin, (req, res) => {
  const uid = Number(req.params.id);
  db.prepare('DELETE FROM user_portfolios WHERE user_id = ?').run(uid);
  const portfolios = db.prepare('SELECT id FROM portfolios').all();
  for (const p of portfolios) {
    if (req.body[`portfolio_${p.id}`]) {
      db.prepare('INSERT OR IGNORE INTO user_portfolios (user_id, portfolio_id) VALUES (?, ?)').run(uid, p.id);
    }
  }
  res.redirect(back('/admin', { msg: 'Carteras actualizadas.' }));
});
app.post('/admin/usuarios/:id/clave', auth.requireAdmin, (req, res) => {
  const uid = Number(req.params.id);
  if (!req.body.password || String(req.body.password).length < 6) {
    return res.redirect(back('/admin', { err: 'La contraseña debe tener al menos 6 caracteres.' }));
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(req.body.password), uid);
  res.redirect(back('/admin', { msg: 'Contraseña restablecida.' }));
});
app.post('/admin/usuarios/:id/activar', auth.requireAdmin, (req, res) => {
  const uid = Number(req.params.id);
  if (uid === req.user.id) return res.redirect(back('/admin', { err: 'No puedes desactivar tu propia cuenta.' }));
  db.prepare('UPDATE users SET active = 1 - active WHERE id = ?').run(uid);
  res.redirect(back('/admin', { msg: 'Usuario actualizado.' }));
});
app.post('/admin/carteras', auth.requireAdmin, (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.redirect(back('/admin', { err: 'Escribe el nombre de la cartera.' }));
  db.prepare('INSERT INTO portfolios (name) VALUES (?)').run(name);
  res.redirect(back('/admin', { msg: `Cartera creada: ${name}` }));
});

app.use((req, res) => res.status(404).send('Página no encontrada'));

module.exports = app;
