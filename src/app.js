'use strict';
const express = require('express');
const path = require('path');
const crypto = require('node:crypto');
const db = require('./db');
const auth = require('./auth');
const stats = require('./stats');
const pdfs = require('./pdf');
const {
  fmtMoney, parsePesosToCents, fmtCuotas, todayKey,
  fmtFechaCorta, fmtFechaLarga, esc, waLink, creditoDesdeMonto,
} = require('./util');

const app = express();
app.use(express.urlencoded({ extended: true, limit: '3mb' }));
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
// prepara en req.drawerData) y los accesos principales. A los asesores NO
// se les muestra el saldo total por recaudar de la cartera; la mora sí.
function drawerHtml(req) {
  const user = req.user;
  if (!user) return '';
  const d = req.drawerData || null;
  const carteras = auth.accessiblePortfolios(user);
  const opciones = carteras.map(p => `<option value="${p.id}"${d && d.portfolio.id === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
  let seccion = '';
  if (d) {
    const s = d.s;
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
        <div class="drow ok"><span>+ Recaudado hoy</span><b>${fmtMoney(s.recaudado)}</b></div>
        <div class="drow out"><span>− Desembolsado hoy</span><b>${fmtMoney(s.desembolsado)}</b></div>
        <div class="drow mora"><span>Mora de la cartera</span><b>${s.pctMoraSaldo.toFixed(1)}% · ${fmtMoney(s.moraSaldoCents)}</b></div>
        <div class="drow total"><span>Total en mano</span><b>${fmtMoney(s.recaudado - s.desembolsado)}</b></div>
      </div>
      <div class="progress mini drawer-progress"><div class="fill" style="width:${s.esperado > 0 ? Math.min(100, (s.recaudado / s.esperado) * 100).toFixed(0) : 0}%"></div></div>
      <p class="muted">Avance del día: <b>${s.pctCobrado.toFixed(0)}%</b> · ${s.cerrado ? 'Día cerrado ✔' : 'Día abierto'}</p>
      <div class="drawer-btns">
        <a class="btn small" href="/cartera/${d.portfolio.id}/resumen">Ver resumen del día</a>
        <a class="btn small" href="/cartera/${d.portfolio.id}/corte">Corte del día</a>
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
      <a href="/">Carteras</a>
      ${d ? `<a href="/cartera/${d.portfolio.id}">Tablero de la cartera</a><a href="/cartera/${d.portfolio.id}/directorio">Directorio de clientes</a><a href="/cartera/${d.portfolio.id}/semana">Clientes por semana</a>` : ''}
      ${user.role === 'admin' ? '<a href="/resumen-general">Resumen general</a><a href="/admin">Administración</a>' : ''}
      <a href="/cambiar-clave">Mi contraseña</a>
      <form method="post" action="/logout">${csrfField(req)}<button class="drawer-linkbtn" type="submit">Salir</button></form>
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
        <a href="/">Carteras</a>
        ${user.role === 'admin' ? '<a href="/resumen-general">Resumen general</a><a href="/admin">Administración</a>' : ''}
        <a href="/cambiar-clave">Mi contraseña</a>
        <form method="post" action="/logout" class="inline">${csrfField(req)}<button class="linkbtn" type="submit">Salir (${esc(user.display_name)})</button></form>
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
function validDay(req) {
  const d = req.query.day || todayKey();
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : todayKey();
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
const PIN_SVG = '<svg class="pin" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 21s-7-5.6-7-11a7 7 0 1 1 14 0c0 5.4-7 11-7 11z"/><circle cx="12" cy="10" r="2.6"/></svg>';
function clienteCardHtml(req, c, s) {
  const day = todayKey();
  const pagosHoy = s.pagos.filter(p => p.client_id === c.id);
  const totalPagadoHoy = pagosHoy.reduce((a, p) => a + p.amount_cents, 0);
  const marca = s.marcas.find(m => m.client_id === c.id);
  const desembolsoHoy = s.desembolsos.find(d => d.client_id === c.id);
  // Estado de hoy para los filtros: pagó / no pagó / desembolsó / sin registrar.
  let status = 'sin-registrar';
  if (pagosHoy.length) status = 'pagado';
  else if (marca) status = marca.reason === 'sin_pago' ? 'nopago' : 'desembolso';
  // Progreso del crédito: todos los créditos de Red Valor son a 8 cuotas.
  const totalCredito = c.cuota_cents * 8;
  const pagadoTotal = Math.max(0, totalCredito - c.saldo_cents);
  const progreso = Math.min(8, Math.max(0, 8 - (Number(c.cuotas_restantes) || 0)));
  const pctProgreso = Math.round((progreso / 8) * 100);
  const progresoTxt = fmtCuotas(Math.round(progreso * 100) / 100);
  const cuotaBtn = c.saldo_cents < c.cuota_cents
    ? `<button class="btn small primary" type="submit" name="modo" value="cuota">Pagar todo el saldo (${fmtMoney(c.saldo_cents)})</button>`
    : `<button class="btn small primary" type="submit" name="modo" value="cuota">Cuota completa (${fmtMoney(c.cuota_cents)})</button>`;
  const reciboLinks = pagosHoy.map(p =>
    `<a class="btn small" href="/pago/${p.id}/recibo">Recibo</a>${!p.applied ? ` <form method="post" action="/pago/${p.id}/eliminar" class="inline" onsubmit="return confirm('¿Quitar este pago?')">${csrfField(req)}<button class="btn small danger" type="submit">Quitar pago</button></form>` : ''}`
  ).join(' ');
  let statusBar = '';
  if (pagosHoy.length) statusBar = `<div class="cc-status pagado">✓ Pago: ${fmtMoney(totalPagadoHoy)}</div>`;
  else if (marca && marca.reason === 'sin_pago') statusBar = '<div class="cc-status nopago">✕ No dio pago</div>';
  else if (marca && marca.reason === 'nuevo_desembolso') statusBar = `<div class="cc-status desembolso">Desembolsó de nuevo${desembolsoHoy ? ': ' + fmtMoney(desembolsoHoy.monto_cents) : ''}</div>`;
  return `<div class="card client-card cc" data-client-id="${c.id}" data-name="${esc(c.name.toLowerCase())}" data-status="${status}">
      <div class="cc-head">
        <div class="cc-main">
          <div class="cc-name">${esc(c.name)}</div>
          <div class="cc-addr">${PIN_SVG}<span>${c.direccion ? esc(c.direccion) : 'Sin registrar'}</span></div>
          <div class="cc-fecha">Desembolso: ${fmtFechaCorta(c.fecha_desembolso)}${c.phone ? ` · Tel: ${esc(c.phone)}` : ''}</div>
          ${marca && marca.reason === 'nuevo_desembolso' ? '<span class="cc-badge">Desembolsó de nuevo</span>' : ''}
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
      <form method="post" action="/cliente/${c.id}/pago" class="pay-form">
        ${csrfField(req)}
        <input type="number" name="monto" step="0.01" min="0" placeholder="Otra cantidad $" inputmode="decimal">
        <button class="btn small" type="submit" name="modo" value="monto">Registrar</button>
        ${cuotaBtn}
      </form>
      <div class="client-actions">
        ${reciboLinks}
        <a class="btn small" href="/cliente/${c.id}/estado">Estado de cuenta</a>
        <a class="btn small" href="/cliente/${c.id}/editar">Editar</a>
        ${c.phone ? `<a class="btn small" target="_blank" rel="noopener" href="${waMensajePagoLink(c)}">Enviar mensaje por WhatsApp</a>` : ''}
      </div>
      <div class="client-actions">
        ${marca ? `<form method="post" action="/cliente/${c.id}/quitar-nopago" class="inline">${csrfField(req)}<button class="btn small" type="submit">Quitar marca</button></form>`
          : `<form method="post" action="/cliente/${c.id}/nopago" class="inline">${csrfField(req)}<input type="hidden" name="reason" value="sin_pago"><button class="btn small danger" type="submit">No dio pago</button></form>`}
        ${req.user.role === 'admin' ? `<details class="inline-details">
          <summary class="btn small warn">Desembolsó de nuevo</summary>
          <form method="post" action="/cliente/${c.id}/desembolso" class="subform">
            ${csrfField(req)}
            <label>Monto otorgado $<input type="number" name="monto" step="0.01" min="0" required inputmode="decimal" class="monto-credito"></label>
            <label>Fecha de desembolso<input type="date" name="fecha" value="${day}" required></label>
            <p class="muted calc-preview">Interés fijo 44% a 8 cuotas: saldo = monto × 1.44, cuota = saldo ÷ 8.</p>
            <button class="btn warn" type="submit">Registrar nuevo crédito</button>
          </form>
        </details>` : ''}
      </div>
      ${statusBar}
    </div>`;
}

// ---------- Bloque de avance del día (barra animada + mensaje motivador) ----------
function bloqueAvanceHtml(s) {
  const pct = s.esperado > 0 ? Math.min(100, (s.recaudado / s.esperado) * 100) : 0;
  return `<div class="card day-progress" data-progress data-recaudado-cents="${s.recaudado}" data-esperado-cents="${s.esperado}" data-cerrado="${s.cerrado ? 1 : 0}">
      <div class="dp-top"><span class="dp-label">Avance del día</span><b class="dp-pct" data-pct>${pct.toFixed(0)}%</b></div>
      <div class="progress big"><div class="fill" data-fill style="width:0%"></div></div>
      <p class="motivador" data-motivador></p>
    </div>
    ${(!s.cerrado && s.esperado > 0 && s.recaudado >= s.esperado) ? '<div class="celebra" data-celebrar>🎉 <b>¡Meta del día cumplida!</b> Se cobró todo lo esperado de hoy.</div>' : ''}`;
}

// ---------- Mora por saldo (indicador por cartera, definición pedida por Víctor) ----------
// Clientes en mora: los marcados hoy «No dio pago» (sin_pago). Monto en mora:
// el SALDO TOTAL actual de esos clientes (capital + interés completo, no solo
// la cuota del día). Porcentaje: monto en mora ÷ saldo total por recaudar de
// la cartera. Es una definición distinta de la mora del Resumen general, que
// sigue contando solo la cuota del día de quienes no dieron pago.
function moraTexto(s) {
  if (!s.moraSaldoCents) return 'Mora: 0% · Sin mora hoy';
  const n = s.moraClientes;
  return `Mora: ${s.pctMoraSaldo.toFixed(1)}% · ${fmtMoney(s.moraSaldoCents)} en mora · ${n} cliente${n === 1 ? '' : 's'}`;
}
function moraDetalle(s) {
  if (!s.moraSaldoCents) return 'Sin mora hoy';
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
  res.redirect(back('/', { msg: 'Contraseña actualizada.' }));
});

// ================= Inicio: carteras =================
app.get('/', auth.requireLogin, (req, res) => {
  stats.ensureWeeklySnapshots();
  const day = todayKey();
  const portfolios = auth.accessiblePortfolios(req.user);
  const cards = portfolios.map(p => {
    const s = stats.statsCartera(p, day);
    const pct = s.esperado > 0 ? Math.min(100, (s.recaudado / s.esperado) * 100) : 0;
    return `<a class="card portfolio-card" href="/cartera/${p.id}">
      <h2>${esc(p.name)}</h2>
      <div class="big-num" data-count-cents="${s.recaudado}">${fmtMoney(s.recaudado)}</div>
      <div class="muted">recaudado hoy · ${s.conteos.activos} clientes${req.user.role === 'admin' ? ` · saldo por recaudar ${fmtMoney(s.saldoPorRecaudar)}` : ''}</div>
      <div data-progress data-recaudado-cents="${s.recaudado}" data-esperado-cents="${s.esperado}" data-cerrado="${s.cerrado ? 1 : 0}">
        <div class="progress mini"><div class="fill" data-fill style="width:0%"></div></div>
        <div class="muted"><b data-pct>${pct.toFixed(0)}%</b> del esperado de hoy · <span data-motivador></span></div>
      </div>
      ${moraLineaHtml(s)}
      <div class="muted">${s.cerrado ? 'Día cerrado ✔' : 'Día abierto'} · Desembolsado hoy: ${fmtMoney(s.desembolsado)}</div>
    </a>`;
  }).join('');
  res.send(layout(req, 'Carteras', `
    <h1>Carteras</h1>
    <p class="muted">${esc(fmtFechaLarga(day))}</p>
    <div class="grid">${cards || '<p>No tienes carteras asignadas.</p>'}</div>
    ${req.user.role === 'admin' ? '<p><a class="btn" href="/resumen-general">Ver Resumen general</a></p>' : ''}
  `));
});

// ================= Tablero de una cartera =================
app.get('/cartera/:id', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  stats.ensureWeeklySnapshots();
  const day = todayKey();
  const s = stats.statsCartera(portfolio, day);
  req.drawerData = { portfolio, s };
  // La lista se muestra completa: el buscador y los filtros de estado de hoy
  // trabajan en el navegador sobre las tarjetas (ver public/app.js).
  const activos = s.activosAhora;
  const idsPagaron = new Set(s.pagos.map(p => p.client_id));
  const nPagaron = activos.filter(c => idsPagaron.has(c.id)).length;
  const nNoPagaron = s.sinPago.length;
  const nSinRegistrar = s.sinRegistrar.length;
  // Dar de alta un cliente es otorgar un crédito: solo la cuenta maestra ve el formulario.
  const agregarClienteHtml = req.user.role !== 'admin' ? '' : `
    <details class="card">
      <summary><b>Agregar cliente</b></summary>
      <form method="post" action="/cartera/${portfolio.id}/clientes">
        ${csrfField(req)}
        <label>Nombre completo<input name="name" required></label>
        <label>Teléfono WhatsApp (opcional)<input name="phone" inputmode="tel"></label>
        <label>Tipo de registro
          <select name="modo" id="modo-cliente">
            <option value="credito">Crédito nuevo (solo monto otorgado)</option>
            <option value="lista">Datos de lista (saldo y cuota ya conocidos)</option>
          </select>
        </label>
        <div id="campos-credito">
          <label>Monto otorgado $<input type="number" name="monto" step="0.01" min="0" inputmode="decimal" class="monto-credito"></label>
          <label>Fecha de desembolso<input type="date" name="fecha" value="${day}"></label>
          <p class="muted calc-preview">Interés fijo 44% a 8 cuotas: saldo = monto × 1.44, cuota = saldo ÷ 8.</p>
        </div>
        <div id="campos-lista" hidden>
          <label>Fecha de desembolso<input type="date" name="fecha_lista" value="${day}"></label>
          <label>Pagos por cobrar<input type="number" name="cuotas" step="0.00001" min="0" inputmode="decimal"></label>
          <label>Saldo total $<input type="number" name="saldo" step="0.01" min="0" inputmode="decimal"></label>
          <label>Cuota semanal $<input type="number" name="cuota" step="0.01" min="0" inputmode="decimal"></label>
        </div>
        <button class="btn primary" type="submit">Agregar cliente</button>
      </form>
    </details>`;
  const terminadosHtml = s.terminados.length ? `
    <h2>Ya terminaron</h2>
    ${s.terminados.map(c => `<div class="card client-card done"><strong>${esc(c.name)}</strong> <span class="muted">— terminó el ${fmtFechaCorta(c.termino_day_key)}</span> <a class="btn small" href="/cliente/${c.id}/estado">Estado de cuenta</a></div>`).join('')}` : '';

  res.send(layout(req, portfolio.name, `
    <p><a href="/">← Carteras</a></p>
    <h1>${esc(portfolio.name)}</h1>
    <p class="muted">${esc(fmtFechaLarga(day))} · ${s.cerrado ? '<b>Día cerrado ✔</b>' : '<b>Día abierto</b>'}</p>
    <div class="grid stats-grid">
      <div class="card stat"><span>Recaudado hoy</span><b data-stat="recaudado" data-count-cents="${s.recaudado}">${fmtMoney(s.recaudado)}</b></div>
      <div class="card stat"><span>Esperado hoy</span><b data-stat="esperado" data-count-cents="${s.esperado}">${fmtMoney(s.esperado)}</b></div>
      <div class="card stat"><span>Desembolsado hoy</span><b data-stat="desembolsado" data-count-cents="${s.desembolsado}">${fmtMoney(s.desembolsado)}</b></div>
      ${req.user.role === 'admin' ? `<div class="card stat"><span>Saldo por recaudar</span><b data-stat="saldo" data-count-cents="${s.saldoPorRecaudar}">${fmtMoney(s.saldoPorRecaudar)}</b></div>` : ''}
      ${moraCardHtml(s)}
    </div>
    ${bloqueAvanceHtml(s)}
    <div class="actions-row">
      <a class="btn" href="/cartera/${portfolio.id}/resumen">Resumen del día</a>
      <a class="btn" href="/cartera/${portfolio.id}/corte">Corte del día</a>
      <a class="btn" href="/cartera/${portfolio.id}/semana">Clientes por semana</a>
      <a class="btn" href="/cartera/${portfolio.id}/directorio">Directorio de clientes</a>
      <form method="post" action="/cartera/${portfolio.id}/cerrar-dia" class="inline" onsubmit="return confirm('¿Cerrar el día de ${esc(portfolio.name)}? Se aplicarán los pagos registrados a los saldos.')">
        ${csrfField(req)}<button class="btn primary" type="submit">Cerrar el día</button>
      </form>
    </div>

${agregarClienteHtml}

    <h2>Clientes (${activos.length})</h2>
    <div class="sticky-tools">
      <div class="cc-search">
        <input type="search" id="buscar-cliente" placeholder="Buscar cliente..." value="${esc(req.query.q || '')}" autocomplete="off">
      </div>
      <div class="chips-row" id="chips-filtro">
        <button type="button" class="fchip active" data-filter="todos">Todos <b data-count="todos">${activos.length}</b></button>
        <button type="button" class="fchip" data-filter="pagado">Pagaron <b data-count="pagado">${nPagaron}</b></button>
        <button type="button" class="fchip" data-filter="nopago">No pagaron <b data-count="nopago">${nNoPagaron}</b></button>
        <button type="button" class="fchip" data-filter="sin-registrar">Sin registrar <b data-count="sin-registrar">${nSinRegistrar}</b></button>
      </div>
    </div>
    <div id="lista-clientes">
    ${activos.map(c => clienteCardHtml(req, c, s)).join('') || '<p class="muted">Sin clientes.</p>'}
    </div>
    <p class="muted" id="sin-resultados" hidden>Ningún cliente coincide con el filtro.</p>
    ${terminadosHtml}
  `));
});

// ================= Acciones de cliente =================
app.post('/cartera/:id/clientes', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  // Dar de alta un cliente es otorgar un crédito nuevo: solo la cuenta maestra.
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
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
    data = { fecha: req.body.fecha_lista || todayKey(), cuotas, saldo, cuota, monto: null };
  } else {
    const monto = parsePesosToCents(req.body.monto);
    if (!monto) return res.redirect(back(`/cartera/${portfolio.id}`, { err: 'Escribe el monto otorgado.' }));
    const c = creditoDesdeMonto(monto);
    data = { fecha: req.body.fecha || todayKey(), cuotas: c.cuotas, saldo: c.saldoCents, cuota: c.cuotaCents, monto };
  }
  db.prepare(`INSERT INTO clients (portfolio_id, name, phone, fecha_desembolso, cuotas_restantes, saldo_cents, cuota_cents, monto_otorgado_cents, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(portfolio.id, String(name).trim(), String(phone || '').trim() || null, data.fecha, data.cuotas, data.saldo, data.cuota, data.monto, todayKey());
  res.redirect(back(`/cartera/${portfolio.id}`, { msg: `Cliente agregado: ${String(name).trim()}` }));
});

app.get('/cliente/:id/editar', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  // Asesores: el formulario solo trae los datos de contacto del Directorio.
  // Los datos del crédito (nombre, saldo, cuota, pagos, fecha) no se muestran
  // como campos y el servidor tampoco acepta cambios a ellos de un asesor.
  if (req.user.role !== 'admin') {
    return res.send(layout(req, 'Datos de contacto', `
    <p><a href="/cartera/${c.portfolio_id}/directorio">← Volver al directorio</a></p>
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
    ${fotoClienteHtml(req, c, 'directorio')}`));
  }
  const desdeDirectorio = req.query.volver === 'directorio';
  const urlVolver = desdeDirectorio ? `/cartera/${c.portfolio_id}/directorio` : `/cartera/${c.portfolio_id}`;
  const campoVolver = desdeDirectorio ? '<input type="hidden" name="volver" value="directorio">' : '';
  res.send(layout(req, 'Editar cliente', `
    <p><a href="${urlVolver}">← Volver ${desdeDirectorio ? 'al directorio' : 'a la cartera'}</a></p>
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
    ${fotoClienteHtml(req, c, desdeDirectorio ? 'directorio' : '')}`));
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
    return res.redirect(back(destino, { msg: 'Foto eliminada.' }));
  }
  const data = String(req.body.foto_data || '');
  if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(data) || data.length > 900000) {
    return res.redirect(back(destino, { err: 'No se pudo guardar la foto. Elige una imagen válida.' }));
  }
  db.prepare('UPDATE clients SET foto = ? WHERE id = ?').run(data, c.id);
  res.redirect(back(destino, { msg: 'Foto guardada.' }));
});

app.post('/cliente/:id/eliminar', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  // Eliminar un cliente borra su crédito y su historial: solo la cuenta maestra.
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  db.prepare('DELETE FROM clients WHERE id = ?').run(c.id);
  const destino = req.body.volver === 'directorio' ? `/cartera/${c.portfolio_id}/directorio` : `/cartera/${c.portfolio_id}`;
  res.redirect(back(destino, { msg: 'Cliente eliminado.' }));
});

app.post('/cliente/:id/pago', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const wantsJson = String(req.body.ajax || '') === '1' || String(req.headers.accept || '').includes('application/json');
  const fail = (msg) => wantsJson
    ? res.status(400).json({ ok: false, error: msg })
    : res.redirect(back(`/cartera/${c.portfolio_id}`, { err: msg }));
  const day = todayKey();
  if (c.termino_day_key) return fail('Este cliente ya terminó de pagar.');
  let amount;
  if (req.body.modo === 'cuota') amount = Math.min(c.cuota_cents, c.saldo_cents);
  else amount = parsePesosToCents(req.body.monto);
  if (!amount || amount <= 0) return fail('Escribe el monto del pago o usa Cuota completa.');
  const info = db.prepare('INSERT INTO payments (client_id, portfolio_id, day_key, amount_cents, applied) VALUES (?, ?, ?, ?, 0)')
    .run(c.id, c.portfolio_id, day, amount);
  // Registrar un pago quita la marca de no pago de ese día
  db.prepare('DELETE FROM no_payments WHERE client_id = ? AND day_key = ?').run(c.id, day);
  if (wantsJson) {
    // Respuesta para la interfaz en vivo: totales del día y la tarjeta del
    // cliente ya actualizada, sin recargar la página.
    const portfolio = db.prepare('SELECT * FROM portfolios WHERE id = ?').get(c.portfolio_id);
    const s = stats.statsCartera(portfolio, day);
    const actualizado = db.prepare('SELECT * FROM clients WHERE id = ?').get(c.id);
    return res.json({
      ok: true,
      pagoId: Number(info.lastInsertRowid),
      msg: `¡Pago registrado! ${c.name}: ${fmtMoney(amount)}`,
      cardHtml: clienteCardHtml(req, actualizado, s),
      stats: {
        recaudado: s.recaudado, esperado: s.esperado, desembolsado: s.desembolsado,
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
  if (p.applied) return res.redirect(back(`/cartera/${p.portfolio_id}`, { err: 'Ese pago ya se aplicó al cerrar el día; no se puede quitar.' }));
  db.prepare('DELETE FROM payments WHERE id = ?').run(p.id);
  res.redirect(back(`/cartera/${p.portfolio_id}`, { msg: 'Pago eliminado.' }));
});

app.post('/cliente/:id/nopago', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const day = todayKey();
  // La marca «Desembolsó de nuevo» implica un crédito nuevo: solo la maestra.
  if (req.user.role !== 'admin' && req.body.reason === 'nuevo_desembolso') {
    return res.status(403).send(auth.forbiddenPage());
  }
  const reason = req.body.reason === 'nuevo_desembolso' ? 'nuevo_desembolso' : 'sin_pago';
  db.prepare(`INSERT INTO no_payments (client_id, portfolio_id, day_key, reason) VALUES (?, ?, ?, ?)
              ON CONFLICT(client_id, day_key) DO UPDATE SET reason = excluded.reason`)
    .run(c.id, c.portfolio_id, day, reason);
  res.redirect(back(`/cartera/${c.portfolio_id}`, { msg: `${c.name}: marcado como ${reason === 'sin_pago' ? 'No dio pago' : 'Desembolsó de nuevo'}.` }));
});
app.post('/cliente/:id/quitar-nopago', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  db.prepare('DELETE FROM no_payments WHERE client_id = ? AND day_key = ?').run(c.id, todayKey());
  res.redirect(back(`/cartera/${c.portfolio_id}`, { msg: 'Marca quitada.' }));
});

app.post('/cliente/:id/desembolso', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  // Registrar un nuevo crédito por redesembolso: solo la cuenta maestra.
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  const day = todayKey();
  const monto = parsePesosToCents(req.body.monto);
  if (!monto) return res.redirect(back(`/cartera/${c.portfolio_id}`, { err: 'Escribe el monto otorgado del nuevo crédito.' }));
  const pagoHoy = db.prepare('SELECT 1 AS ok FROM payments WHERE client_id = ? AND day_key = ?').get(c.id, day);
  if (pagoHoy) return res.redirect(back(`/cartera/${c.portfolio_id}`, { err: `${c.name} ya tiene un pago registrado hoy; no se le puede registrar un desembolso.` }));
  const nc = creditoDesdeMonto(monto);
  const fecha = req.body.fecha || day;
  db.tx(() => {
    db.prepare(`INSERT INTO disbursements (client_id, portfolio_id, day_key, monto_cents, saldo_cents, cuota_cents, cuotas, fecha_desembolso, prev_cuota_cents, prev_saldo_cents)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(c.id, c.portfolio_id, day, monto, nc.saldoCents, nc.cuotaCents, nc.cuotas, fecha, c.cuota_cents, c.saldo_cents);
    db.prepare(`UPDATE clients SET saldo_cents = ?, cuota_cents = ?, cuotas_restantes = ?, fecha_desembolso = ?, monto_otorgado_cents = ?, termino_day_key = NULL WHERE id = ?`)
      .run(nc.saldoCents, nc.cuotaCents, nc.cuotas, fecha, monto, c.id);
    db.prepare(`INSERT INTO no_payments (client_id, portfolio_id, day_key, reason) VALUES (?, ?, ?, 'nuevo_desembolso')
                ON CONFLICT(client_id, day_key) DO UPDATE SET reason = 'nuevo_desembolso'`)
      .run(c.id, c.portfolio_id, day);
  });
  res.redirect(back(`/cartera/${c.portfolio_id}`, { msg: `Nuevo crédito registrado para ${c.name}: saldo ${fmtMoney(nc.saldoCents)}, cuota ${fmtMoney(nc.cuotaCents)}.` }));
});

// ================= Cerrar el día =================
app.post('/cartera/:id/cerrar-dia', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = todayKey();
  const pendientes = db.prepare('SELECT * FROM payments WHERE portfolio_id = ? AND day_key = ? AND applied = 0 ORDER BY id ASC').all(portfolio.id, day);
  db.tx(() => {
    for (const p of pendientes) {
      const c = db.prepare('SELECT * FROM clients WHERE id = ?').get(p.client_id);
      if (!c) continue;
      let saldo = Math.max(0, c.saldo_cents - p.amount_cents);
      let cuotas = c.cuotas_restantes;
      if (p.amount_cents >= c.cuota_cents) cuotas = Math.max(0, cuotas - 1);
      let termino = c.termino_day_key;
      if (saldo === 0) { cuotas = 0; termino = day; }
      db.prepare('UPDATE clients SET saldo_cents = ?, cuotas_restantes = ?, termino_day_key = ? WHERE id = ?')
        .run(saldo, cuotas, termino, c.id);
      db.prepare('UPDATE payments SET applied = 1 WHERE id = ?').run(p.id);
    }
    db.prepare('INSERT OR IGNORE INTO day_closes (portfolio_id, day_key) VALUES (?, ?)').run(portfolio.id, day);
  });
  stats.ensureWeeklySnapshots(true);
  res.redirect(back(`/cartera/${portfolio.id}/corte`, { msg: `Día cerrado: se aplicaron ${pendientes.length} pagos.` }));
});

// ================= Corte del día (panel) =================
function listaNombres(items, render) {
  if (!items.length) return '<p class="muted">Ninguno.</p>';
  return '<ul class="plain-list">' + items.map(render).join('') + '</ul>';
}
app.get('/cartera/:id/corte', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = validDay(req);
  const s = stats.statsCartera(portfolio, day);
  req.drawerData = { portfolio, s };
  res.send(layout(req, 'Corte del día', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <h1>Corte del día — ${esc(portfolio.name)}</h1>
    <p class="muted">${esc(fmtFechaLarga(day))} (${day}) · ${s.cerrado ? '<b>Día cerrado ✔</b>' : '<b>Día abierto</b>'}</p>
    ${s.cerrado ? '<div class="celebra" data-celebrar>🎉 <b>¡Día cerrado!</b> Buen trabajo: los pagos de hoy ya se aplicaron a los saldos.</div>' : ''}
    <div class="card">
      <h2>Pagos recibidos (${s.pagos.length})</h2>
      ${listaNombres(s.pagos, p => `<li>${esc(p.client_name)} — <b>${fmtMoney(p.amount_cents)}</b></li>`)}
      <p><b>Total recaudado: ${fmtMoney(s.recaudado)}</b></p>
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
    <div class="card">
      <h2>Sin registrar (${s.sinRegistrar.length})</h2>
      ${listaNombres(s.sinRegistrar, c => `<li>${esc(c.name)}</li>`)}
      <h2>Terminaron de pagar hoy (${s.terminadosHoy.length})</h2>
      ${listaNombres(s.terminadosHoy, c => `<li>${esc(c.name)}</li>`)}
    </div>
    <div class="actions-row">
      <a class="btn primary" href="/cartera/${portfolio.id}/corte.pdf?day=${day}">Descargar PDF de corte</a>
      <button class="btn" type="button" data-share-pdf="/cartera/${portfolio.id}/corte.pdf?day=${day}" data-share-title="Corte del día — ${esc(portfolio.name)}">Enviar PDF de corte por WhatsApp</button>
      ${s.desembolsos.length ? `<a class="btn" href="/cartera/${portfolio.id}/desembolsos.pdf?day=${day}">Descargar PDF de desembolsos</a>
      <button class="btn" type="button" data-share-pdf="/cartera/${portfolio.id}/desembolsos.pdf?day=${day}" data-share-title="Desembolsos — ${esc(portfolio.name)}">Enviar PDF de desembolsos por WhatsApp</button>` : ''}
      ${!s.cerrado ? `<form method="post" action="/cartera/${portfolio.id}/cerrar-dia" class="inline" onsubmit="return confirm('¿Cerrar el día? Se aplicarán los pagos a los saldos.')">${csrfField(req)}<button class="btn warn" type="submit">Cerrar el día</button></form>` : ''}
    </div>
  `));
});

// ================= Clientes por semana =================
app.get('/cartera/:id/semana', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  stats.ensureWeeklySnapshots();
  req.drawerData = { portfolio, s: stats.statsCartera(portfolio, todayKey()) };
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

// ================= Directorio de clientes =================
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
  const q = String(req.query.q || '').trim().toLowerCase();
  const todos = db.prepare('SELECT * FROM clients WHERE portfolio_id = ? ORDER BY name COLLATE NOCASE ASC').all(portfolio.id);
  req.drawerData = { portfolio, s: stats.statsCartera(portfolio, todayKey()) };
  const clientes = todos.filter(c => !q || c.name.toLowerCase().includes(q));
  const sinDato = '<span class="muted">Sin registrar</span>';
  const filas = clientes.map(c => {
    const wa = waChatLink(c.phone);
    const waMsg = waMensajePagoLink(c);
    const referencia = (c.referencia_nombre || c.referencia_telefono)
      ? `${c.referencia_nombre ? esc(c.referencia_nombre) : ''}${c.referencia_nombre && c.referencia_telefono ? '<br>' : ''}${c.referencia_telefono ? esc(c.referencia_telefono) : ''}`
      : sinDato;
    return `<tr>
      <td>${c.foto ? `<img class="dir-foto" src="/cliente/${c.id}/foto" alt="" loading="lazy">` : ''}<b>${esc(c.name)}</b>${c.termino_day_key ? ' <span class="chip neutral">Ya terminó</span>' : ''}</td>
      <td>${c.direccion ? esc(c.direccion) : sinDato}</td>
      <td>${c.phone ? `${esc(c.phone)}<br><a class="btn small" target="_blank" rel="noopener" href="${wa}">Abrir WhatsApp</a><br><a class="btn small" target="_blank" rel="noopener" href="${waMsg}">Enviar mensaje por WhatsApp</a>` : sinDato}</td>
      <td>${referencia}</td>
      <td><a class="btn small" href="/cliente/${c.id}/editar?volver=directorio">Editar</a></td>
    </tr>`;
  }).join('');
  res.send(layout(req, 'Directorio de clientes', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <h1>Directorio de clientes — ${esc(portfolio.name)}</h1>
    <p class="muted">Dirección, WhatsApp y referencia de cada cliente. Los datos se capturan o corrigen en «Editar» de cada cliente; lo que aún no se captura se muestra como «Sin registrar».</p>
    <form method="get" class="search-form">
      <input type="search" name="q" value="${esc(req.query.q || '')}" placeholder="Buscar cliente por nombre…">
      <button class="btn" type="submit">Buscar</button>
    </form>
    <div class="card">
      <h2>Clientes (${clientes.length})</h2>
      ${clientes.length ? `<div class="tabla-wrap"><table class="tabla">
        <thead><tr><th>Cliente</th><th>Dirección</th><th>WhatsApp</th><th>Referencia</th><th></th></tr></thead>
        <tbody>${filas}</tbody>
      </table></div>` : '<p class="muted">Ningún cliente coincide con la búsqueda.</p>'}
    </div>
  `));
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
  return L.join('\n');
}
app.get('/cartera/:id/resumen', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = validDay(req);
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
      <div class="card stat"><span>Falta por cobrar</span><b>${fmtMoney(Math.max(0, s.esperado - s.recaudado))}</b></div>
      <div class="card stat"><span>Avance</span><b>${s.pctCobrado.toFixed(1)}%</b></div>
    </div>
    <div data-progress data-recaudado-cents="${s.recaudado}" data-esperado-cents="${s.esperado}" data-cerrado="${s.cerrado ? 1 : 0}">
      <div class="progress big"><div class="fill" data-fill style="width:0%"></div></div>
      <p class="motivador" data-motivador></p>
    </div>
    <div class="card"><h2>Ya pagaron (${s.pagos.length})</h2>
      ${listaNombres(s.pagos, p => `<li>${esc(p.client_name)} — <b>${fmtMoney(p.amount_cents)}</b></li>`)}</div>
    <div class="card"><h2>Faltan por pagar (${s.sinRegistrar.length})</h2>
      ${listaNombres(s.sinRegistrar, c => `<li>${esc(c.name)} — cuota ${fmtMoney(c.cuota_cents)}</li>`)}</div>
    <div class="card"><h2>No dieron pago (${s.marcas.length})</h2>
      ${listaNombres(s.marcas, m => `<li>${esc(m.client_name)} — ${m.reason === 'sin_pago' ? 'No dio pago' : 'Desembolsó de nuevo'}</li>`)}</div>
    <div class="card"><h2>Desembolsaron hoy (${s.desembolsos.length})</h2>
      ${listaNombres(s.desembolsos, d => `<li>${esc(d.client_name)} — <b>${fmtMoney(d.monto_cents)}</b></li>`)}</div>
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
  const desembolsos = db.prepare('SELECT * FROM disbursements WHERE client_id = ? ORDER BY day_key ASC, id ASC').all(clientId);
  const totalPagado = pagos.reduce((s, p) => s + p.amount_cents, 0);
  return { c, portfolio, pagos, desembolsos, totalPagado };
}
function estadoTexto(clientId) {
  const { c, portfolio, pagos, desembolsos, totalPagado } = estadoDatos(clientId);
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
  return L.join('\n');
}
app.get('/cliente/:id/estado', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const { portfolio, pagos, desembolsos, totalPagado } = estadoDatos(c.id);
  res.send(layout(req, 'Estado de cuenta', `
    <p><a href="/cartera/${c.portfolio_id}">← Volver a la cartera</a></p>
    <div class="card statement">
      <div class="statement-head">
        <img src="/logo.jpg" alt="RV" class="statement-logo">
        <div><h1>Estado de cuenta</h1><p class="muted">RED VALOR S.A. DE C.V. · Cartera: ${esc(portfolio.name)}</p></div>
      </div>
      <p><b>Cliente:</b> ${esc(c.name)}<br>
      <b>Fecha de desembolso:</b> ${fmtFechaCorta(c.fecha_desembolso)}<br>
      <b>Saldo restante:</b> ${fmtMoney(c.saldo_cents)}<br>
      <b>Pagos por cobrar:</b> ${fmtCuotas(c.cuotas_restantes)} · <b>Cuota semanal:</b> ${fmtMoney(c.cuota_cents)}
      ${c.termino_day_key ? `<br><b>Crédito terminado:</b> ${fmtFechaCorta(c.termino_day_key)}` : ''}</p>
      <h2>Historial de pagos</h2>
      ${pagos.length ? '<ul class="plain-list">' + pagos.map(p => `<li>${fmtFechaCorta(p.day_key)} — <b>${fmtMoney(p.amount_cents)}</b></li>`).join('') + '</ul>' : '<p class="muted">Sin pagos registrados en la aplicación.</p>'}
      <p><b>Total pagado: ${fmtMoney(totalPagado)}</b></p>
      ${desembolsos.length ? `<h2>Desembolsos</h2><ul class="plain-list">${desembolsos.map(d => `<li>${fmtFechaCorta(d.fecha_desembolso)} — monto entregado <b>${fmtMoney(d.monto_cents)}</b> · nuevo saldo ${fmtMoney(d.saldo_cents)} · ${fmtCuotas(d.cuotas)} pagos de ${fmtMoney(d.cuota_cents)}</li>`).join('')}</ul>` : ''}
      <div class="actions-row">
        <a class="btn primary" target="_blank" rel="noopener" href="${waLink(c.phone, estadoTexto(c.id))}">Enviar por WhatsApp</a>
      </div>
    </div>
  `));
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
  const buf = await pdfs.reciboPDF({ clientName: c.name, fechaPago: p.day_key, montoCents: p.amount_cents, pagosLleva: lleva, pagosRestan: restan });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="recibo-${p.id}.pdf"`);
  res.send(buf);
});

// ================= PDFs de cartera =================
app.get('/cartera/:id/corte.pdf', auth.requireLogin, async (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = validDay(req);
  const s = stats.statsCartera(portfolio, day);
  const buf = await pdfs.cortePDF({ portfolioName: portfolio.name, dayKey: day, stats: s });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="corte-${portfolio.id}-${day}.pdf"`);
  res.send(buf);
});
app.get('/cartera/:id/desembolsos.pdf', auth.requireLogin, async (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = validDay(req);
  const s = stats.statsCartera(portfolio, day);
  const buf = await pdfs.desembolsosPDF({ portfolioName: portfolio.name, dayKey: day, stats: s });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="desembolsos-${portfolio.id}-${day}.pdf"`);
  res.send(buf);
});
app.get('/cartera/:id/resumen.pdf', auth.requireLogin, async (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = validDay(req);
  const s = stats.statsCartera(portfolio, day);
  const buf = await pdfs.resumenPDF({ portfolioName: portfolio.name, dayKey: day, stats: s });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="resumen-${portfolio.id}-${day}.pdf"`);
  res.send(buf);
});

// ================= Resumen general (solo cuenta maestra) =================
function tarjetaResumen(titulo, s, esGlobal) {
  const conc = `
    <h3>Conciliación del día</h3>
    <ul class="plain-list">
      <li>Se iba a recuperar: <b>${fmtMoney(s.seIbaARecuperar)}</b></li>
      <li>− Desembolsos (cuotas liquidadas): <b>${fmtMoney(s.ajusteDesembolsos)}</b></li>
      <li>= Lo esperado: <b>${fmtMoney(s.esperado)}</b></li>
      <li>− No dieron pago: <b>${fmtMoney(s.moraCents)}</b></li>
      <li>− Sin registrar: <b>${fmtMoney(s.sinRegistrarCents)}</b></li>
      <li>= Se recuperó: <b>${fmtMoney(s.recaudado)}</b></li>
    </ul>`;
  return `<div class="card ${esGlobal ? 'global-card' : ''}">
    <h2>${esc(titulo)}</h2>
    <div class="big-num">${fmtMoney(s.saldoPorRecaudar)}</div>
    <div class="muted">saldo por recaudar</div>
    <ul class="plain-list">
      <li>Capital por recaudar: <b>${fmtMoney(s.capitalPorRecaudar)}</b></li>
      <li>Interés por recaudar: <b>${fmtMoney(s.interesPorRecaudar)}</b></li>
      <li>Porcentaje cobrado hoy: <b>${s.pctCobrado.toFixed(1)}%</b> (${fmtMoney(s.recaudado)} de ${fmtMoney(s.esperado)})</li>
      <li>Mora de hoy: <b>${s.pctMora.toFixed(1)}%</b> (${fmtMoney(s.moraCents)} no cobrado)</li>
      <li>Clientes: <b>${s.conteos.total}</b> en total · ${s.conteos.activos} por cobrar · ${s.conteos.terminados} ya terminaron</li>
      <li>Hoy: ${s.conteos.pagaron} pagaron · ${s.conteos.noDieronPago} no dieron pago · ${s.conteos.sinRegistrar} sin registrar · ${s.conteos.desembolsaron} desembolsaron de nuevo</li>
    </ul>
    ${conc}
  </div>`;
}
app.get('/resumen-general', auth.requireAdmin, (req, res) => {
  const day = validDay(req);
  const { global, porCartera } = stats.resumenGeneral(day);
  res.send(layout(req, 'Resumen general', `
    <h1>Resumen general</h1>
    <p class="muted">${esc(fmtFechaLarga(day))} · Solo visible para la cuenta maestra</p>
    ${tarjetaResumen('Todas las carteras', global, true)}
    <div class="grid">
      ${porCartera.map(s => tarjetaResumen(s.portfolio.name, s, false)).join('')}
    </div>
    <div class="card">
      <h2>Cómo se calcula</h2>
      <ul class="plain-list">
        <li><b>Capital e interés por recaudar:</b> el interés de los créditos es fijo del 44%, así que el saldo por recaudar se reparte como capital = saldo ÷ 1.44 e interés = saldo − capital. En los créditos registrados como desembolso se conserva además el monto otorgado real.</li>
        <li><b>Porcentaje cobrado:</b> lo recaudado hoy entre lo esperado hoy.</li>
        <li><b>Mora de hoy:</b> solo cuenta la cuota de los clientes marcados «No dio pago». Quienes desembolsaron de nuevo no son mora, porque su crédito anterior se liquidó con el nuevo desembolso; quienes quedaron sin registrar tampoco cuentan como mora.</li>
        <li><b>Conciliación del día:</b> se iba a recuperar la suma de las cuotas de todos los clientes activos al inicio del día; a eso se le restan las cuotas de quienes desembolsaron de nuevo (ya no se esperaban) y queda lo esperado; de lo esperado se restan los no pagos y los sin registrar, y el resultado es lo recuperado. La cuenta cierra exacta.</li>
      </ul>
    </div>
  `));
});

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
