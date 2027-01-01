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
  fmtFechaCorta, fmtFechaLarga, fmtHora, fmtFechaHora, addDaysKey, esc, waLink, creditoDesdeMonto, ajustarMontoCerrado, metodoPagoLabel, normalizarTexto, weekStartKey,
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
  const opcionesFinal = user.role === 'admin' ? opciones + '<option value="general">' + ico('carteras') + ' Cartera general</option>' : opciones;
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
        <select id="drawer-cartera">${opcionesFinal}</select>
      </label>
      <div class="drawer-rows">
        <div class="drow"><span>Clientes</span><b data-drow="clientes">${s.conteos.activos}</b></div>
        <div class="drow"><span>Pagos hoy</span><b data-drow="pagaron">${s.conteos.pagaron}</b></div>
        <div class="drow"><span>No pagos</span><b data-drow="nopagos">${s.conteos.noDieronPago}</b></div>
        <div class="drow"><span>Sin registrar</span><b data-drow="sinregistrar">${s.conteos.sinRegistrar}</b></div>
        <div class="drow"><span>Esperado hoy</span><b data-drow="esperado">${fmtMoney(s.esperado)}</b></div>
        <a class="drow drow-link${s.moraSaldoCents ? ' mora' : ''}" href="/cartera/${d.portfolio.id}/mora"><span>Mora de la cartera</span><b data-drow="mora">${s.moraSaldoCents ? `${s.pctMoraSaldo.toFixed(1)}%` : '0%'} ›</b></a>
      </div>
      <div class="drawer-dinero">
        <span class="drawer-label">DINERO DEL DÍA</span>
        <div class="dband entra"><span class="dband-ico">${ico('ventas')}</span><span class="dband-txt">+ Recaudo del día</span><b data-dinero="recaudado" data-current-cents="${s.recaudado}">${fmtMoney(s.recaudado)}</b></div>
        <div class="dband det"><span class="dband-ico">${ico('ventas')}</span><span class="dband-txt">En efectivo</span><b data-dinero="efectivo" data-current-cents="${s.recaudadoEfectivo}">${fmtMoney(s.recaudadoEfectivo)}</b></div>
        <div class="dband det"><span class="dband-ico">${ico('banco')}</span><span class="dband-txt">Por transferencia</span><b data-dinero="transferencia" data-current-cents="${s.recaudadoTransferencia}">${fmtMoney(s.recaudadoTransferencia)}</b></div>
        ${user.role === 'admin' ? `<div class="dband sale"><span class="dband-ico">${ico('flecha-abajo')}</span><span class="dband-txt">− Desembolsado hoy</span><b data-dinero="desembolsado" data-current-cents="${s.desembolsado}">${fmtMoney(s.desembolsado)}</b></div>
        <span class="drawer-label drawer-sub">MOVIMIENTOS</span>
        <div class="dband entra"><span class="dband-ico">${ico('grafica-subida')}</span><span class="dband-txt">+ Ingresos</span><b data-dinero="ingman" data-current-cents="${cuadre.ingMan}">${fmtMoney(cuadre.ingMan)}</b></div>
        <div class="dband sale"><span class="dband-ico">${ico('grafica-bajada')}</span><span class="dband-txt">− Egresos</span><b data-dinero="egrman" data-current-cents="${cuadre.egrMan}">${fmtMoney(cuadre.egrMan)}</b></div>
        <div class="dmov-list" data-mov-lista>${movManualesListaHtml(cuadre)}</div>
        ${s.condonaciones.length ? `<div class="dband det"><span class="dband-ico">${ico('corazon')}</span><span class="dband-txt">Deudas condonadas</span><b>${s.condonaciones.length} · ${fmtMoney(s.condonadoCents)}</b></div>` : ''}
        <div class="dband total${cuadre.saldo < 0 ? ' neg' : ''}"><span class="dband-ico">${ico('caja')}</span><span class="dband-txt">Saldo de caja</span><b data-dinero="saldo" data-current-cents="${cuadre.saldo}">${fmtMoney(cuadre.saldo)}</b></div>` : ''}
      </div>
      <div class="drawer-avance" data-progress data-recaudado-cents="${s.recaudado}" data-esperado-cents="${s.esperado}" data-cerrado="${s.cerrado ? 1 : 0}">
        <div class="progress mini drawer-progress"><div class="fill" data-fill style="width:${s.esperado > 0 ? Math.min(100, (s.recaudado / s.esperado) * 100).toFixed(0) : 0}%"></div></div>
        <p class="muted">Avance del día: <b data-pct>${s.pctCobrado.toFixed(0)}%</b> · ${estadoDrawer}</p>
      </div>
      <div class="drawer-rows drawer-horas">
        <div class="drow"><span><span class="dot dot-v"></span>Apertura</span><b>${aperturaTxt}</b></div>
        <div class="drow"><span><span class="dot dot-r"></span>Cierre</span><b>${cierreTxt}</b></div>
      </div>
    </div>`;
  } else if (carteras.length) {
    seccion = `
    <div class="drawer-sec">
      <label class="drawer-label">IR A UNA CARTERA
        <select id="drawer-cartera"><option value="">Elige una cartera…</option>${opcionesFinal}</select>
      </label>
    </div>`;
  }
  const nPorTerminar = d ? clientesPorTerminar(d.portfolio.id).length : 0;
  return `
  <div class="drawer-overlay" id="drawer-overlay" hidden></div>
  <aside class="drawer" id="drawer" aria-hidden="true">
    <div class="drawer-head">
      <img src="/logo-rv-nuevo-azul.png" alt="Red Valor" class="drawer-logo-h">
      <div class="drawer-title"><b>${esc(user.display_name)}</b><span>${user.role === 'admin' ? 'Cuenta maestra' : 'Asesor'}</span></div>
      <button type="button" class="drawer-close" id="drawer-close" aria-label="Cerrar menú">✕</button>
    </div>
    ${seccion}
    <nav class="drawer-nav">
      <a href="/carteras">Carteras</a>
      ${d ? `<span class="drawer-label drawer-sep">OPCIONES DE LA CARTERA</span>
      <a href="/cartera/${d.portfolio.id}">${ico('ventas')} Ventas</a>
      <a href="/cartera/${d.portfolio.id}/directorio">${ico('clientes')} Clientes</a>
      <a href="/cartera/${d.portfolio.id}/por-terminar">${ico('campana')} Por terminar${nPorTerminar ? ` (${nPorTerminar})` : ''}</a>
      <a href="/cartera/${d.portfolio.id}/terminados">${ico('check-circulo')} Terminados${d.s && d.s.terminados && d.s.terminados.length ? ` (${d.s.terminados.length})` : ''}</a>
      ${user.role !== 'admin' ? `<a href="/cartera/${d.portfolio.id}/corte">${ico('caja')} Corte del día</a>` : ''}
      ${user.role !== 'admin' ? `<a href="/cartera/${d.portfolio.id}/resumen-ayer">${ico('carteras')} Tu resumen de ayer</a>` : ''}
      <a href="/cartera/${d.portfolio.id}/movimientos">${ico('movs')} Movimientos</a>` : ''}
      ${user.role === 'admin' ? `<a href="/resumen-carteras">${ico('resumen')} Resumen de carteras</a><a href="/admin">${ico('admin')} Administración</a><a href="/bitacora">${ico('bitacora')} Bitácora</a>` : ''}
      <a href="/cambiar-clave">Mi contraseña</a>
      <button type="button" class="drawer-linkbtn instalar" id="btn-notificaciones" hidden>${ico('campana')} Activar notificaciones</button>
      <button type="button" class="drawer-linkbtn instalar" id="btn-instalar" hidden>Instalar la app en este celular</button>
      <form method="post" action="/logout">${csrfField(req)}<button class="drawer-linkbtn" type="submit">${ico('salir')} Salir</button></form>
    </nav>
  </aside>`;
}


// Iconos de linea de la propia app: un solo juego, trazo fino y el
// color del texto donde van (nada de emojis en la interfaz).
const ICO_PATHS = {
  inicio: '<path d="M4 11l8-7 8 7"/><path d="M6 9.5V20h12V9.5"/>',
  carteras: '<path d="M5 20v-6"/><path d="M11 20V6"/><path d="M17 20v-9"/><path d="M3 20h18"/>',
  cobros: '<rect x="3.5" y="5" width="17" height="16" rx="2.5"/><path d="M3.5 10h17"/><path d="M8 3v4"/><path d="M16 3v4"/>',
  mas: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c1.4-3.4 4.2-5 7.5-5s6.1 1.6 7.5 5"/>',
  ventas: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><circle cx="12" cy="12.5" r="3"/><path d="M6.5 9.8h.01M17.5 15.2h.01"/>',
  clientes: '<circle cx="9" cy="8.5" r="3.5"/><path d="M3.5 20c1-3.2 3-4.7 5.5-4.7s4.5 1.5 5.5 4.7"/><path d="M15.5 5.3a3.5 3.5 0 0 1 0 6.4"/><path d="M17.3 15.7c1.6.6 2.7 1.9 3.2 4.1"/>',
  resumen: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6"/><path d="M9 12h6"/>',
  admin: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.2 5.2l2.1 2.1M16.7 16.7l2.1 2.1M18.8 5.2l-2.1 2.1M7.3 16.7l-2.1 2.1"/>',
  bitacora: '<path d="M8.5 6h12M8.5 12h12M8.5 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>',
  'check-circulo': '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.2l2.4 2.4 4.6-5"/>',
  campana: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  banco: '<path d="M3.5 9.5L12 4l8.5 5.5"/><path d="M5 10v8M9.7 10v8M14.3 10v8M19 10v8"/><path d="M3.5 20.5h17"/><path d="M3.5 9.5h17"/>',
  interes: '<path d="M19 5L5 19"/><circle cx="7" cy="7" r="2.6"/><circle cx="17" cy="17" r="2.6"/>',
  'flecha-abajo': '<path d="M12 4v13"/><path d="M6 11.5l6 6 6-6"/>',
  'grafica-subida': '<path d="M3.5 17.5l5.5-5.5 3.5 3.5 6-6.5"/><path d="M15 9h4v4"/>',
  'grafica-bajada': '<path d="M3.5 6.5l5.5 5.5 3.5-3.5 6 6.5"/><path d="M15 15h4v-4"/>',
  corazon: '<path d="M12 20.5C7 16.5 3.5 13.3 3.5 9.6A4.6 4.6 0 0 1 8 5c1.7 0 3.2.9 4 2.2C12.8 5.9 14.3 5 16 5a4.6 4.6 0 0 1 4.5 4.6c0 3.7-3.5 6.9-8.5 10.9z"/>',
  caja: '<rect x="3" y="7.5" width="18" height="12" rx="2"/><path d="M3 12.5h18"/><path d="M16.5 15.8h.01"/>',
  alerta: '<path d="M12 4L22 20H2z"/><path d="M12 10v4.5"/><path d="M12 17.5h.01"/>',
  rayo: '<path d="M13 2.5L4.5 13.5H11l-1 8L18.5 10H12z"/>',
  pin: '<path d="M12 21.5S5 15.8 5 10a7 7 0 1 1 14 0c0 5.8-7 11.5-7 11.5z"/><circle cx="12" cy="10" r="2.8"/>',
  telefono: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.08 4.18 2 2 0 0 1 4.06 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/>',
  chat: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8z"/>',
  lapiz: '<path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/>',
  info: '<circle cx="12" cy="12" r="9.2"/><path d="M12 11v5.5"/><path d="M12 7.8h.01"/>',
  camara: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
  salir: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/>',
  candado: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  carpeta: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  check: '<path d="M4 12.5l5 5L20 6.5"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  lupa: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
  impresora: '<path d="M6 9V3h12v6"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
  tarjeta: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19"/>',
  reloj: '<circle cx="12" cy="12" r="9.2"/><path d="M12 7v5l3.5 2"/>',
  maleta: '<rect x="3" y="7.5" width="18" height="12" rx="2"/><path d="M9 7.5V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.5"/><path d="M3 13h18"/>',
  doc: '<path d="M6 2.5h8L19 7.5v14H6z"/><path d="M13.5 2.5v5.5H19"/>',
  basura: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6.5 7l1 13h9l1-13"/><path d="M10 11v6M14 11v6"/>',
  movs: '<path d="M7 4v13"/><path d="M3.5 13.5L7 17l3.5-3.5"/><path d="M17 20V7"/><path d="M13.5 10.5L17 7l3.5 3.5"/>'
};
function ico(nombre) {
  return `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO_PATHS[nombre] || ''}</svg>`;
}

// Encabezado azul marino de pantalla, como el de las maquetas que
// aprobó Víctor (2026-12-28): banda azul con el título en blanco y un
// subtítulo claro, pegada a la barra superior.
function pageHero(titulo, subtitulo) {
  return `<div class="page-hero"><h1>${titulo}</h1>${subtitulo ? `<p>${subtitulo}</p>` : ''}</div>`;
}

function layout(req, title, body, extra = '') {
  const user = req.user;
  // Barra de datos del asesor (Víctor, 2026-12-21): en el lugar de las
  // opciones de arriba, el asesor ve su mora y su número de clientes.
  // La cuenta maestra conserva sus píldoras. Carteras y Mi contraseña
  // siguen en el menú lateral.
  let topnavHtml = '';
  if (user) {
    const ps = db.prepare('SELECT * FROM portfolios ORDER BY id').all().filter(x => auth.canAccessPortfolio(user, x.id));
    const hoy = todayKey();
    if (user.role === 'admin') {
      // La maestra ve la barra igual que los asesores: dentro de una
      // cartera, los datos de ESA cartera; fuera, el total global
      // (Víctor, 2026-12-21).
      const mCartera = /^\/cartera\/(\d+)(\/|$)/.exec(req.path || '') || /^\/resumen-carteras\/(\d+)(\/|$)/.exec(req.path || '');
      const pVista = mCartera ? ps.find(x => x.id === Number(mCartera[1])) : null;
      if (pVista) {
        const st = stats.statsCartera(pVista, stats.diaDeTrabajo(pVista.id) || hoy);
        topnavHtml = `<a class="tdato mora" href="/cartera/${pVista.id}/mora">Mora <b>${st.pctMoraSaldo.toFixed(1)}%</b></a><a class="tdato" href="/cartera/${pVista.id}/semana">Clientes <b>${st.conteos.activos}</b></a>`;
      } else {
        let moraSaldo = 0, saldoTotal = 0, clientes = 0;
        for (const x of ps) {
          const st = stats.statsCartera(x, hoy);
          moraSaldo += st.moraSaldoCents; saldoTotal += st.saldoPorRecaudar; clientes += st.conteos.activos;
        }
        const pct = saldoTotal > 0 ? (moraSaldo / saldoTotal * 100) : 0;
        topnavHtml = `<a class="tdato mora" href="/resumen-carteras">Mora <b>${pct.toFixed(1)}%</b></a><a class="tdato" href="/resumen-carteras">Clientes <b>${clientes}</b></a>`;
      }
    } else {
      topnavHtml = ps.map(x => {
        const st = stats.statsCartera(x, hoy);
        const nom = ps.length > 1 ? `<span class="td-nom">${esc(x.name)}</span> ` : '';
        return `<a class="tdato mora" href="/cartera/${x.id}/mora">${nom}Mora <b>${st.pctMoraSaldo.toFixed(1)}%</b></a><a class="tdato" href="/cartera/${x.id}/semana">${nom}Clientes <b>${st.conteos.activos}</b></a>`;
      }).join('');
    }
  }
  const ICO_NAV = {
    inicio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11l8-7 8 7"/><path d="M6 9.5V20h12V9.5"/></svg>',
    carteras: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 20v-6"/><path d="M11 20V6"/><path d="M17 20v-9"/><path d="M3 20h18"/></svg>',
    cobros: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="16" rx="2.5"/><path d="M3.5 10h17"/><path d="M8 3v4"/><path d="M16 3v4"/></svg>',
    mas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c1.4-3.4 4.2-5 7.5-5s6.1 1.6 7.5 5"/></svg>',
    ventas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="13" rx="2.5"/><circle cx="12" cy="12.5" r="3"/><path d="M6.5 9.8h.01M17.5 15.2h.01"/></svg>',
    clientes: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8.5" r="3.5"/><path d="M3.5 20c1-3.2 3-4.7 5.5-4.7s4.5 1.5 5.5 4.7"/><path d="M15.5 5.3a3.5 3.5 0 0 1 0 6.4"/><path d="M17.3 15.7c1.6.6 2.7 1.9 3.2 4.1"/></svg>'
  };
  let bottomNav = '';
  if (user && user.role === 'admin') {
    const pathAdm = req.path || '';
    const mCarAdm = /^\/cartera\/(\d+)/.exec(pathAdm) || /^\/resumen-carteras\/(\d+)/.exec(pathAdm);
    const hrefInicioAdm = mCarAdm ? '/cartera/' + mCarAdm[1] : '/carteras';
    const actIni = (pathAdm === '/carteras' || pathAdm === '/' || !!mCarAdm) ? ' activo' : '';
    const actCar = pathAdm.startsWith('/resumen-carteras') ? ' activo' : '';
    const actCob = pathAdm.startsWith('/cartera-general') ? ' activo' : '';
    if (mCarAdm) {
      const idC = mCarAdm[1];
      const actI2 = pathAdm === '/cartera/' + idC + '/inicio' ? ' activo' : '';
      const actC2 = pathAdm.includes('/directorio') ? ' activo' : '';
      const actV2 = !actI2 && !actC2 ? ' activo' : '';
      bottomNav = `<nav class="bottom-nav"><a class="bn-item${actI2}" href="/cartera/${idC}/inicio">${ICO_NAV.inicio}Inicio</a><a class="bn-item${actV2}" href="/cartera/${idC}">${ICO_NAV.ventas}Ventas</a><a class="bn-item${actC2}" href="/cartera/${idC}/directorio">${ICO_NAV.clientes}Clientes</a><button type="button" class="bn-item" id="bn-mas">${ICO_NAV.mas}Más</button></nav>`;
    } else if (pathAdm.startsWith('/cartera-general')) {
      const actIG = pathAdm === '/cartera-general/inicio' ? ' activo' : '';
      const actVG = pathAdm === '/cartera-general' ? ' activo' : '';
      bottomNav = `<nav class="bottom-nav"><a class="bn-item${actIG}" href="/cartera-general/inicio">${ICO_NAV.inicio}Inicio</a><a class="bn-item${actVG}" href="/cartera-general">${ICO_NAV.ventas}Ventas</a><a class="bn-item" href="/resumen-carteras">${ICO_NAV.carteras}Carteras</a><button type="button" class="bn-item" id="bn-mas">${ICO_NAV.mas}Más</button></nav>`;
    } else {
      bottomNav = `<nav class="bottom-nav"><a class="bn-item${actIni}" href="/carteras">${ICO_NAV.inicio}Inicio</a><a class="bn-item${actCar}" href="/resumen-carteras">${ICO_NAV.carteras}Carteras</a><a class="bn-item${actCob}" href="/cartera-general">${ICO_NAV.cobros}Cobros</a><button type="button" class="bn-item" id="bn-mas">${ICO_NAV.mas}Más</button></nav>`;
    }
  }
  if (user && user.role === 'asesor') {
    const psNav = auth.accessiblePortfolios(user);
    const pNav = psNav.find(x => x.id === user.last_portfolio_id) || psNav[0];
    if (pNav) {
      const pathNav = req.path || '';
      const actI = pathNav === '/inicio' ? ' activo' : '';
      const actC = pathNav.includes('/directorio') ? ' activo' : '';
      const actV = pathNav.startsWith('/cartera/') && !actC ? ' activo' : '';
      bottomNav = `<nav class="bottom-nav"><a class="bn-item${actI}" href="/inicio">${ICO_NAV.inicio}Inicio</a><a class="bn-item${actV}" href="/cartera/${pNav.id}">${ICO_NAV.ventas}Ventas</a><a class="bn-item${actC}" href="/cartera/${pNav.id}/directorio">${ICO_NAV.clientes}Clientes</a></nav>`;
    }
  }
  const nav = user ? `
    <input type="hidden" id="csrf-global" value="${csrfToken(req)}">
    <header class="topbar">
      <button class="brand brand-btn" id="btn-menu" type="button" aria-label="Abrir menú"><img src="/logo-rv-nuevo-blanco.png" alt="Red Valor" class="brand-logo-h"></button>
      <nav class="topnav">${topnavHtml}</nav>
    </header>
    ${drawerHtml(req)}${bottomNav}` : '';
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
<body${user && (user.role === 'asesor' || user.role === 'admin') ? ' class="con-bottomnav"' : ''}>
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
// ¿Este usuario puede condonar deuda? La cuenta maestra siempre; los
// asesores también (Víctor lo abrió a todos el 2026-12-04, empezando por
// Junior), salvo que la maestra le quite el permiso individual en
// Administración (users.puede_condonar). Cada condonación guarda quién
// la hizo y así se muestra: «por {nombre}».
function puedeCondonar(user) {
  return !!user && (user.role === 'admin' || !!user.puede_condonar);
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
  const desc = p.descripcion ? `<div class="pago-desc">${ico('bitacora')} ${esc(p.descripcion)}</div>` : '';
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
function waMensajePagoTexto(c) {
  return `Buen día, ${c.name}. Me comunico de la financiera Red Valor. Le escribo para recordarle amablemente su pago: su cuota semanal es de ${fmtMoney(c.cuota_cents)}. Quedamos al pendiente. ¡Que tenga un excelente día!`;
}
function waMensajePagoLink(c) {
  if (!c.phone) return null;
  return waLink(c.phone, waMensajePagoTexto(c));
}
// Botón de WhatsApp para clientes SIN número registrado (Víctor,
// 2026-12-28): el botón aparece igual; al tocarlo, la app pide el
// número, lo guarda en la ficha del cliente y abre el chat con el
// mensaje listo (el envío lo hace la persona, como siempre).
function waCaptureAttrs(c) {
  return `href="#" data-wa-capture="${c.id}" data-wa-nombre="${esc(c.name)}" data-wa-texto="${encodeURIComponent(waMensajePagoTexto(c))}"`;
}
// ---------- Por terminar (renovaciones) ----------
// Clientes cuyo crédito está por terminar: les quedan 2 pagos o menos
// (dos semanas). Alimenta el apartado «Por terminar», su acceso en el
// menú lateral con conteo y el aviso en Ventas, para que el asesor no
// olvide preguntarle al cliente si desea renovar (Víctor, 2026-12-04).
function clientesPorTerminar(portfolioId) {
  return db.prepare(
    `SELECT * FROM clients WHERE portfolio_id = ? AND termino_day_key IS NULL AND saldo_cents > 0 AND cuotas_restantes > 0 AND cuotas_restantes <= 2 ORDER BY cuotas_restantes ASC, name COLLATE NOCASE ASC`
  ).all(portfolioId);
}
// Mensaje de WhatsApp para avisar que el crédito está por terminar y
// preguntar si desea renovar. Como el recordatorio de pago, no menciona
// el saldo: solo los pagos que le quedan. Null sin teléfono registrado.
function waMensajeRenovacionLink(c) {
  if (!c.phone) return null;
  const quedan = Number(c.cuotas_restantes) === 1 ? 'le queda 1 pago' : `le quedan ${fmtCuotas(c.cuotas_restantes)} pagos`;
  const texto = `Buen día, ${c.name}. Me comunico de la financiera Red Valor. Su crédito está por terminar: ${quedan}. ¿Desea renovarlo al terminar? Con gusto le damos la información. ¡Que tenga un excelente día!`;
  return waLink(c.phone, texto);
}
// Suma días a una clave YYYY-MM-DD (matemática en UTC para no mover la fecha).
function sumarDiasKey(key, dias) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + dias)).toISOString().slice(0, 10);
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
    ${campo(ico('mas'), 'Nombre *', inp('nombre', 'required'))}
    ${campo(ico('clientes'), 'Apellido *', inp('apellido', ambosRequeridos ? 'required' : ''))}
    ${campo(ico('telefono'), 'Número de teléfono (WhatsApp)', inp('phone', 'inputmode="tel"'))}
    ${campo(ico('pin'), 'Calle', inp('calle'))}
    ${campo(ico('pin'), 'Colonia', inp('colonia'))}
    ${campo(ico('pin'), 'Municipio', inp('municipio'))}
    ${campo(ico('bitacora'), 'Referencia', inp('referencia'))}
    ${campo(ico('mas'), 'Nombre de referencia', inp('referencia_nombre'))}
    ${campo(ico('telefono'), 'Número de referencia', inp('referencia_telefono', 'inputmode="tel"'))}`;
}
const PIN_SVG = '<svg class="pin" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 21s-7-5.6-7-11a7 7 0 1 1 14 0c0 5.4-7 11-7 11z"/><circle cx="12" cy="10" r="2.6"/></svg>';
// Ícono de WhatsApp para la tarjeta del cliente (Víctor, 2026-12-21):
// mismo dibujo y comportamiento que en Crecimiento Futuro.
const WA_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/></svg>';
function clienteCardHtml(req, c, s, soloLectura = false, etiquetaCartera = '') {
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
  // Crédito que terminó HOY por pago (liquidado): mismo caso que el
  // condonado — su tarjeta se queda en la lista mientras la caja sigue
  // abierta, para poder corregir lo que sea (Víctor, 2026-12-04).
  const saldadaHoy = c.termino_day_key === day && c.termino_motivo !== 'condonacion';
  const condonacionesHoyCliente = (s.condonaciones || []).filter(cd => cd.client_id === c.id);
  // Adelantos del cliente (marca de control, sin dinero): la marca
  // cubre EL MISMO DÍA en que se registra, así que si tiene una marca
  // del día en pantalla, hoy está cubierto («Pagado con adelanto»): no
  // le toca pagar este día, y su tarjeta lleva la nota naranja.
  const pagadoConAdelanto = (s.pagadosConAdelanto || []).includes(c.id);
  const adelantosHoyCliente = (s.adelantos || []).filter(a => a.client_id === c.id);
  // Estado de hoy para los filtros: pagó / no pagó / desembolsó / sin registrar.
  let status = 'sin-registrar';
  if (pagosHoy.length) status = 'pagado';
  else if (pagadoConAdelanto) status = 'pagado';
  else if (marca) status = marca.reason === 'sin_pago' ? 'nopago' : 'desembolso';
  // Si pagó hoy una parte y el resto se condonó, su estado sigue siendo
  // «pagado» (también aparece en «Pagaron», no solo en «Condonaciones»):
  // es el caso de Lázaro, de la cartera de Junior (Víctor, 2026-12-04).
  if (condonadaHoy && !pagosHoy.length && !pagadoConAdelanto) status = 'condonado';
  // Progreso del crédito: todos los créditos de Red Valor son a 8 cuotas.
  const totalCredito = c.cuota_cents * 8;
  // En la tarjeta solo aparece el MONTO del crédito (lo otorgado), nunca
  // el total con intereses (Víctor, 2026-12-04, como en Crecimiento
  // Futuro). El total solo se usa por dentro para el progreso.
  const montoCredito = c.monto_otorgado_cents != null ? c.monto_otorgado_cents : Math.round(totalCredito / 1.44);
  const pagadoTotal = Math.max(0, totalCredito - c.saldo_cents);
  const progreso = Math.min(8, Math.max(0, 8 - (Number(c.cuotas_restantes) || 0)));
  const pctProgreso = Math.round((progreso / 8) * 100);
  const progresoTxt = fmtCuotas(Math.round(progreso * 100) / 100);
  const cuotaBtn = c.saldo_cents < c.cuota_cents
    ? `<button class="btn small primary" type="submit" name="modo" value="cuota">Pagar todo el saldo (${fmtMoney(c.saldo_cents)})</button>`
    : `<button class="btn small primary" type="submit" name="modo" value="cuota">Cuota completa (${fmtMoney(c.cuota_cents)})</button>`;
  const faltas = s.faltasPorCliente ? (s.faltasPorCliente[c.id] || 0) : 0;
  const totalCreditoCc = (Number(c.cuota_cents) || 0) * 8;
  const atrasoCc = Math.min(faltas * (Number(c.cuota_cents) || 0), totalCreditoCc);
  const pctMoraCc = totalCreditoCc > 0 && atrasoCc > 0 ? ((atrasoCc / totalCreditoCc) * 100).toFixed(1) : '0.0';
  const semaforo = faltas >= 2
    ? `<span class="cc-badge critico">Crítico · ${faltas} faltas · Mora ${pctMoraCc}%</span>`
    : faltas === 1 ? `<span class="cc-badge atrasado">Atrasado · 1 falta · Mora ${pctMoraCc}%</span>` : '';
  // El recibo del pago del día va promovido a botón mediano con emoji
  // en la hoja (fila .sheet-btnrow, junto a «Estado de cuenta»), igual
  // que en Crecimiento Futuro: apunta al pago más reciente del día
  // (pagosHoy viene por id ASC). Sin pago hoy no hay botón: no existe
  // recibo que mandar, como siempre.
  const pagoReciboDia = pagosHoy.length ? pagosHoy[pagosHoy.length - 1] : null;
  // «Quitar pago» se queda en su grupo «Pago de hoy:», junto al pago al
  // que corrige. En la tarjeta del condonado de hoy y en modo consulta
  // no se ofrece: quitar un pago de un crédito ya condonado
  // desacomodaría el saldo que la condonación dejó en $0.
  const quitarPagoHtml = (condonadaHoy || soloLectura) ? '' : pagosHoy.map(p =>
    (p.saldo_antes_cents != null || !p.applied) && !s.cerrado ? `<form method="post" action="/pago/${p.id}/eliminar" class="inline" onsubmit="return confirm('¿Quitar este pago? El saldo del cliente se regresa a como estaba.')">${csrfField(req)}<button class="btn small danger" type="submit">Quitar pago</button></form>` : ''
  ).join(' ');
  // «Editar pago»: corregir un pago ya registrado SIN borrarlo ni
  // volver a capturarlo. Desde el 2026-12-16 (Víctor, igual que en
  // Crecimiento Futuro) ya no existe el formulario aparte (monto +
  // medio) que se desplegaba en el lugar: el botón abre UNA SOLA
  // pantalla con el MISMO menú de «Registrar pago» (la vista
  // sheet-view-editarpago de abajo, precargada con ese pago) y lo que
  // se capture ahí REEMPLAZA el pago — el servidor ajusta el saldo por
  // la diferencia (POST /pago/:id/editar) — en vez de sumarse como
  // pasaba cuando, tras corregir en el formulario, se capturaba otro
  // monto en el menú normal de pago (eso creaba un pago nuevo). El
  // botón va en el mismo grupo «Pago de hoy:» y se ofrece en las
  // mismas condiciones en que se puede quitar (caja del día abierta)
  // y solo a quien lo registró o a la cuenta maestra; los pagos
  // capturados antes de que el registro guardara a su autor solo los
  // edita la maestra.
  const pagosEditables = (condonadaHoy || soloLectura) ? [] : pagosHoy.filter(p => {
    if (!((p.saldo_antes_cents != null || !p.applied) && !s.cerrado)) return false;
    return req.user.role === 'admin' || (p.user_id != null && p.user_id === req.user.id);
  });
  const editarPagoHtml = pagosEditables.map(p =>
    `<button type="button" class="btn small abrir-editar-pago" data-editar-pago="${p.id}">✏️ Editar pago</button>`
  ).join(' ');
  // La pantalla de edición de cada pago editable: el mismo menú de
  // «Registrar pago» (resumen, tipo de pago, pago total, adelantar
  // cuotas, valor, fecha, descripción) con los datos de ese pago. El
  // formulario NO lleva la clase pay-form a propósito: su envío va a
  // la ruta de edición (reemplaza) y jamás a la cola sin conexión de
  // pagos nuevos (que sumaría el monto como un pago más). Su «saldo»
  // para el stepper es el saldo de ANTES del pago (el actual más este
  // pago): es el tope que la ruta acepta, así «Pago total» y las
  // cuotas calculan sobre la deuda completa que este pago corrige.
  const editarPagoViewsHtml = pagosEditables.map(p => {
    const saldoBase = p.saldo_antes_cents != null ? p.saldo_antes_cents : c.saldo_cents + p.amount_cents;
    const nCuotasIni = c.cuota_cents ? Math.max(1, Math.round(p.amount_cents / c.cuota_cents)) : 1;
    return `<div class="sheet-view sheet-view-editarpago" data-editar-vista="${p.id}" hidden>
        <form method="post" action="/pago/${p.id}/editar" class="editarpago-form sheet-pay" data-cliente="${c.id}" data-editar-form="${p.id}" data-cuota-cents="${c.cuota_cents}" data-saldo-cents="${saldoBase}" data-n-cuotas="${nCuotasIni}">
          ${csrfField(req)}
          <div class="pago-resumen">
            <div><span>Cuotas</span><b>${progresoTxt}/8</b></div>
            <div><span>Cuota</span><b>${fmtMoney(c.cuota_cents)}</b></div>
            <div><span>Saldo</span><b>${fmtMoney(c.saldo_cents)}</b></div>
            <div><span>Progreso</span><b>${pctProgreso}%</b></div>
            <div><span>Pagado</span><b>${fmtMoney(pagadoTotal)}</b></div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('tarjeta')}</div>
            <div class="campo-main">
              <div class="campo-label">Tipo de pago *</div>
              <div class="sheet-metodo" role="radiogroup" aria-label="Forma de pago">
                <label><input type="radio" name="metodo" value="efectivo"${p.metodo === 'transferencia' ? '' : ' checked'}> ${ico('ventas')} Efectivo</label>
                <label><input type="radio" name="metodo" value="transferencia"${p.metodo === 'transferencia' ? ' checked' : ''}> ${ico('banco')} Transferencia</label>
              </div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('check')}</div>
            <div class="campo-main campo-row">
              <div><div class="campo-titulo">Pago total de la deuda</div>
              <div class="campo-ayuda">Carga el saldo completo en el valor. Al guardar, la deuda queda en 0.</div></div>
              <label class="switch"><input type="checkbox" class="pago-total-toggle"><span></span></label>
            </div>
          </div>
          <div class="campo-card adelantar">
            <div class="campo-ico">${ico('resumen')}</div>
            <div class="campo-main">
              <div class="campo-titulo">Adelantar cuotas</div>
              <div class="campo-ayuda">Sube o baja cuántas cuotas cargar en el valor. También puedes escribir el monto a mano.</div>
              <div class="stepper">
                <button type="button" class="step-btn" data-step="-1" aria-label="Quitar una cuota">−</button>
                <div class="step-centro"><div class="step-n" data-step-n>${nCuotasIni}</div><div class="step-u">${nCuotasIni === 1 ? 'CUOTA' : 'CUOTAS'}</div></div>
                <button type="button" class="step-btn mas" data-step="1" aria-label="Agregar una cuota">+</button>
              </div>
              <div class="step-total" data-step-total></div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('ventas')}</div>
            <div class="campo-main">
              <div class="campo-label">Valor *</div>
              <input class="campo-input pago-monto" type="number" name="monto" step="0.01" min="0" inputmode="decimal" value="${(p.amount_cents / 100).toFixed(2)}">
              <div class="campo-ayuda">Este valor <b>reemplaza</b> este pago (${fmtMoney(p.amount_cents)}): el saldo se ajusta por la diferencia, sin borrar el pago y sin sumar otro.</div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('cobros')}</div>
            <div class="campo-main">
              <div class="campo-label">Fecha del pago</div>
              <div class="campo-valor">${fmtFechaLarga(day)}</div>
              <div class="campo-ayuda">La corrección se aplica a este pago; conserva su hora y su autor.</div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('bitacora')}</div>
            <div class="campo-main">
              <div class="campo-label">Descripción</div>
              <input class="campo-input" type="text" name="descripcion" maxlength="200" placeholder="Descripción del pago (opcional)" autocomplete="off" value="${esc(p.descripcion || '')}">
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('pin')}</div>
            <div class="campo-main">
              <div class="campo-label">Ubicación GPS</div>
              <div class="campo-valor">Se conserva la ubicación con la que se registró el pago.</div>
            </div>
          </div>
          <button class="btn primary big pago-guardar" type="submit">Guardar pago</button>
        </form>
        </div>`;
  }).join('');
  const pagoHoyGrupoHtml = (quitarPagoHtml || editarPagoHtml) ? `<div class="sheet-group"><span class="sheet-group-title">Pago de hoy:</span> ${editarPagoHtml} ${quitarPagoHtml}</div>` : '';
  let statusBar = '';
  if (pagosHoy.length) statusBar = `<div class="cc-status pagado">✓ Pago: ${fmtMoney(totalPagadoHoy)}</div>`;
  else if (pagadoConAdelanto) statusBar = `<div class="cc-status adelanto"><span class="dot dot-n"></span>Pagado con adelanto</div>`;
  else if (marca && marca.reason === 'sin_pago') statusBar = '<div class="cc-status nopago">✕ No dio pago</div>';
  else if (marca && marca.reason === 'nuevo_desembolso') statusBar = `<div class="cc-status desembolso">Desembolsó de nuevo${desembolsoHoy ? ': ' + fmtMoney(desembolsoHoy.monto_cents) : ''}</div>`;
  // Barra de la venta condonada (manda sobre las demás) y nota discreta de
  // condonación parcial de hoy, bajo la barra de estado del día.
  let condNota = '';
  if (condonadaHoy) {
    statusBar = pagosHoy.length
      ? `<div class="cc-status condonada">${ico('corazon')} Venta condonada · Pagó hoy ${fmtMoney(totalPagadoHoy)} · Condonación: ${fmtMoney(condonadoHoyCents)}</div><p class="cc-leyenda">Después del corte del día ya no aparecerá en esta lista.</p>`
      : `<div class="cc-status condonada">${ico('corazon')} Venta condonada · Condonación: ${fmtMoney(condonadoHoyCents)}</div><p class="cc-leyenda">Después del corte del día ya no aparecerá en esta lista.</p>`;
  } else if (saldadaHoy) {
    statusBar = `<div class="cc-status saldada">✅ Terminó de pagar hoy · Pagó ${fmtMoney(totalPagadoHoy)}</div><p class="cc-leyenda">Seguirá visible hasta el cierre de la caja, por si hay que corregir algo.</p>`;
  } else if (condonadoHoyCents > 0) {
    condNota = `<div class="cc-cond-nota">${ico('corazon')} Condonación hoy: ${fmtMoney(condonadoHoyCents)}</div>`;
  }
  // Nota naranja del adelanto, bajo la barra de estado: si su marca es
  // de hoy, hoy no paga (la cobertura es del mismo día del registro).
  let adelantoNota = '';
  if (adelantosHoyCliente.length) {
    adelantoNota = `<div class="cc-adelanto-nota"><span class="dot dot-n"></span>Adelanto: no paga hoy</div>`;
  }
  // Grupos extra de la hoja del cliente: los adelantos de hoy (la marca
  // registrada hoy ya lo cubre hoy) con su «Quitar adelanto», y las
  // condonaciones de hoy con su «Quitar condonación» (solo la cuenta
  // maestra). Quitar sigue la regla de siempre: solo con la caja de ese
  // día abierta y sin cerrar.
  const puedeQuitar = !soloLectura && !s.cerrado;
  const adelantoGrupoFilas = [
    ...adelantosHoyCliente.map(a => `<span class="sheet-group-title">Adelanto de hoy:</span> cubierto, hoy no paga${puedeQuitar ? ` <form method="post" action="/adelanto/${a.id}/quitar" class="inline" onsubmit="return confirm('¿Quitar el adelanto de hoy? El cliente vuelve a contar como sin registrar hoy.')">${csrfField(req)}<button class="btn small danger" type="submit">Quitar adelanto</button></form>` : ''}`),
  ];
  const adelantoSheetHtml = adelantoGrupoFilas.length ? `<div class="sheet-group">${adelantoGrupoFilas.join('<br>')}</div>` : '';
  const condSheetHtml = condonacionesHoyCliente.length ? `<div class="sheet-group"><span class="sheet-group-title">Condonación de hoy:</span> ${condonacionesHoyCliente.map(cd => `${fmtMoney(cd.amount_cents)}${cd.user_name ? ` <span class="muted">(por ${esc(cd.user_name)})</span>` : ''}${puedeCondonar(req.user) && puedeQuitar ? ` <form method="post" action="/condonacion/${cd.id}/cancelar" class="inline" onsubmit="return confirm('¿Quitar esta condonación? El saldo del cliente sube de vuelta a como estaba.')">${csrfField(req)}<button class="btn small danger" type="submit">Quitar condonación</button></form>` : ''}`).join(' · ')}</div>` : '';
  // «Editar venta» (solo la cuenta maestra, Víctor, 2026-12-08):
  // formulario compacto estilo «Nueva Venta» dentro de la misma hoja,
  // sin pasar por la ficha completa del cliente: solo el monto
  // otorgado y la fecha de desembolso, con su resumen en vivo (saldo
  // total = monto × 1.44, cuota = total ÷ 8). Al guardar, el crédito se
  // recalcula conservando los pagos ya registrados: el saldo nuevo es
  // el total nuevo menos lo ya pagado y condonado (ver POST
  // /cliente/:id/editar-venta). Reemplaza en la hoja al enlace que
  // llevaba a la página aparte de «Editar venta».
  let editarVentaHtml = '';
  if (req.user.role === 'admin') {
    const pagadoReal = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS t FROM payments WHERE client_id = ?').get(c.id).t;
    const condonadoReal = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS t FROM condonaciones WHERE client_id = ?').get(c.id).t;
    const disbVenta = db.prepare('SELECT * FROM disbursements WHERE client_id = ? ORDER BY id DESC LIMIT 1').get(c.id);
    const totalReal = pagadoReal + condonadoReal + c.saldo_cents;
    const montoActual = c.monto_otorgado_cents != null ? c.monto_otorgado_cents : Math.round(totalReal / 1.44);
    const totalCalc = Math.round(montoActual * 1.44);
    const cuotaCalc = Math.round(totalCalc / 8);
    const fechaTopeEv = todayKey();
    editarVentaHtml = `<div class="sheet-view sheet-view-editarventa" hidden>
        <form method="post" action="/cliente/${c.id}/editar-venta" class="venta-editar-form sheet-pay" data-cliente="${c.id}" data-pagado-cents="${pagadoReal}" data-condonado-cents="${condonadoReal}">
          ${csrfField(req)}
          <div class="pago-resumen">
            <div><span>Monto</span><b>${fmtMoney(montoActual)}</b></div>
            <div><span>Total</span><b>${fmtMoney(totalReal)}</b></div>
            <div><span>Cuota</span><b>${fmtMoney(c.cuota_cents)}</b></div>
            <div><span>Saldo</span><b>${fmtMoney(c.saldo_cents)}</b></div>
            <div><span>Pagado</span><b>${fmtMoney(pagadoReal)}</b></div>
          </div>
          <div class="campo-card"><div class="campo-ico">${ico('ventas')}</div><div class="campo-main"><div class="campo-label">Monto otorgado $ *</div><input class="campo-input ev-monto" type="number" name="monto" step="0.01" min="0" inputmode="decimal" value="${(montoActual / 100).toFixed(2)}"></div></div>
          <div class="campo-card"><div class="campo-ico">${ico('cobros')}</div><div class="campo-main"><div class="campo-label">Fecha de registro</div><input class="campo-input ev-fecha" type="date" name="fecha" value="${esc(c.fecha_desembolso)}" max="${esc(fechaTopeEv)}"></div></div>
          <div class="campo-card"><div class="campo-ico">${ico('cobros')}</div><div class="campo-main"><div class="campo-label">Cobro</div><div class="campo-fijo">Semanal — 8 pagos · interés 44%</div></div></div>
          <div class="venta-pie ev-pie">
            <div class="venta-pie-row"><span>Valor neto</span><b class="ev-neto">${fmtMoney(montoActual)}</b></div>
            <div class="venta-pie-row"><span>Interés (44%)</span><b class="ev-interes">${fmtMoney(totalCalc - montoActual)}</b></div>
            <div class="venta-pie-row total"><span>Total a pagar</span><b class="ev-total">${fmtMoney(totalCalc)}</b></div>
            <div class="venta-pie-row"><span>Cuotas</span><b class="ev-cuotas">8 cuotas de ${fmtMoney(cuotaCalc)}</b></div>
            <div class="venta-pie-row"><span>Primera cuota</span><b class="ev-primera">${esc(fmtFechaCorta(addDaysKey(c.fecha_desembolso, 7)))}</b></div>
            <div class="venta-pie-row"><span>Saldo tras la edición</span><b class="ev-saldo">${fmtMoney(Math.max(0, totalCalc - pagadoReal - condonadoReal))}</b></div>
          </div>
          <p class="campo-ayuda">Los pagos ya registrados se conservan aplicados: el saldo nuevo es el total nuevo menos lo ya pagado${condonadoReal ? ' y lo condonado' : ''}.</p>
          <button class="btn primary big venta-editar-guardar" type="submit">Guardar venta</button>
        </form>
        </div>`;
  }
  // «Nuevo» para el filtro de la lista: dado de alta hoy O con un desembolso
  // de hoy (un redesembolso es de un cliente ya registrado: su created_at no
  // es de hoy, pero su desembolso sí, y ahí se consulta ahora que la tarjeta
  // de «Desembolsos de hoy» salió de la página).
  const esNuevo = c.created_at === day || !!desembolsoHoy;
  return `<div class="card client-card cc" data-client-id="${c.id}" data-name="${esc(c.name.toLowerCase())}" data-status="${status}" data-faltas="${faltas}" data-nuevo="${esNuevo ? '1' : '0'}" data-cond="${condonadoHoyCents > 0 ? '1' : '0'}" data-adelanto="${pagadoConAdelanto ? '1' : '0'}" data-restan="${Number(c.cuotas_restantes) || 0}" data-pagohora="${pagosHoy.length ? (pagosHoy[0].created_at || '') : ''}" data-resumen="Cuota ${fmtMoney(c.cuota_cents)} · Saldo ${fmtMoney(c.saldo_cents)}">
      ${etiquetaCartera ? `<div class="cg-tag">${etiquetaCartera}</div>` : ''}
      <div class="cc-head">
        <div class="cc-main">
          <div class="cc-name">${esc(c.name)}${esNuevo ? ' <span class="cc-nuevo">nuevo</span>' : ''}</div>
          <div class="cc-addr">${PIN_SVG}<span>${c.direccion ? esc(c.direccion) : 'Sin registrar'}</span></div>
          <div class="cc-fecha">Desembolso: ${fmtFechaCorta(c.fecha_desembolso)}${c.phone ? ` · Tel: ${esc(c.phone)}` : ''}</div>
          ${marca && marca.reason === 'nuevo_desembolso' ? '<span class="cc-badge">Desembolsó de nuevo</span>' : ''}
          ${semaforo}
        </div>
        ${c.phone ? `<a class="cc-wa" target="_blank" rel="noopener" href="${waMensajePagoLink(c)}" title="Enviar mensaje por WhatsApp" aria-label="Enviar mensaje por WhatsApp a ${esc(c.name)}">${WA_SVG}</a>` : `<a class="cc-wa sin-num" ${waCaptureAttrs(c)} title="Sin número registrado: toca para escribirlo y enviarle WhatsApp" aria-label="Enviar WhatsApp a ${esc(c.name)} (sin número registrado)">${WA_SVG}</a>`}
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
          <div class="cc-sub">Monto del crédito: ${fmtMoney(montoCredito)}</div>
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
            <div class="campo-ico">${ico('tarjeta')}</div>
            <div class="campo-main">
              <div class="campo-label">Tipo de pago *</div>
              <div class="sheet-metodo" role="radiogroup" aria-label="Forma de pago">
                <label><input type="radio" name="metodo" value="efectivo" checked> ${ico('ventas')} Efectivo</label>
                <label><input type="radio" name="metodo" value="transferencia"> ${ico('banco')} Transferencia</label>
              </div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('check')}</div>
            <div class="campo-main campo-row">
              <div><div class="campo-titulo">Pago total de la deuda</div>
              <div class="campo-ayuda">Carga el saldo completo en el valor. Al guardar, la deuda queda en 0.</div></div>
              <label class="switch"><input type="checkbox" class="pago-total-toggle"><span></span></label>
            </div>
          </div>
          <div class="campo-card adelantar">
            <div class="campo-ico">${ico('resumen')}</div>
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
            <div class="campo-ico">${ico('ventas')}</div>
            <div class="campo-main">
              <div class="campo-label">Valor *</div>
              <input class="campo-input pago-monto" type="number" name="monto" step="0.01" min="0" inputmode="decimal" value="${(Math.min(c.cuota_cents, c.saldo_cents) / 100).toFixed(2)}">
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('cobros')}</div>
            <div class="campo-main">
              <div class="campo-label">Fecha del pago</div>
              <div class="campo-valor">${fmtFechaLarga(day)}</div>
              <div class="campo-ayuda">El pago se registra en el día de la caja abierta.</div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('bitacora')}</div>
            <div class="campo-main">
              <div class="campo-label">Descripción</div>
              <input class="campo-input" type="text" name="descripcion" maxlength="200" placeholder="Descripción del pago (opcional)" autocomplete="off">
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('pin')}</div>
            <div class="campo-main">
              <div class="campo-label">Ubicación GPS</div>
              <div class="campo-valor gps-estado">Se guardará con el pago si el celular la comparte.</div>
            </div>
          </div>
          <button class="btn primary big pago-guardar" type="submit" name="modo" value="monto">Guardar pago</button>
        </form>
        </div>
        <div class="sheet-view sheet-view-adelanto" hidden>
        <form method="post" action="/cliente/${c.id}/adelanto" class="adelanto-form sheet-pay" data-cliente="${c.id}">
          ${csrfField(req)}
          <div class="pago-resumen">
            <div><span>Cuotas</span><b>${progresoTxt}/8</b></div>
            <div><span>Cuota</span><b>${fmtMoney(c.cuota_cents)}</b></div>
            <div><span>Saldo</span><b>${fmtMoney(c.saldo_cents)}</b></div>
            <div><span>Progreso</span><b>${pctProgreso}%</b></div>
            <div><span>Pagado</span><b>${fmtMoney(pagadoTotal)}</b></div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('reloj')}</div>
            <div class="campo-main">
              <div class="campo-ayuda">Este cliente <b>NO pagará en este día de cobro</b> (el de la caja abierta). El dinero ya se registró antes; esto es solo el control.</div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('cobros')}</div>
            <div class="campo-main">
              <div class="campo-label">Fecha del adelanto</div>
              <div class="campo-valor">${fmtFechaLarga(day)}</div>
              <div class="campo-ayuda">Se registra en el día de la caja abierta y cubre al cliente ese mismo día: hoy no paga.</div>
            </div>
          </div>
          <div class="campo-card">
            <div class="campo-ico">${ico('bitacora')}</div>
            <div class="campo-main">
              <div class="campo-label">Descripción</div>
              <input class="campo-input" type="text" name="descripcion" maxlength="200" placeholder="Descripción del adelanto (opcional)" autocomplete="off">
            </div>
          </div>
          <button class="btn adelanto big adelanto-guardar" type="submit">Guardar adelanto</button>
        </form>
        </div>
        <div class="sheet-view sheet-view-opciones">
        ${soloLectura ? `<p class="muted">${ico('candado')} Caja cerrada: esta cartera está en modo de consulta. Víctor debe abrir la caja para registrar pagos o marcas.</p>`
        : condonadaHoy ? `<p class="muted">${ico('corazon')} Venta condonada hoy por ${fmtMoney(condonadoHoyCents)}. Después del corte del día ya no aparecerá en la lista.</p>` : saldadaHoy ? `<p class="muted">${ico('check-circulo')} <b>Venta saldada</b>: liquidó hoy con ${fmtMoney(totalPagadoHoy)} y su saldo quedó en $0. Si fue un error, quita el pago de hoy aquí abajo y el cliente vuelve a estar activo con su saldo. Al cerrar la caja ya no aparecerá en esta lista.</p>` : `<button type="button" class="btn primary big abrir-pago">${ico('ventas')} Registrar pago</button>
        <button type="button" class="btn adelanto big abrir-adelanto">${ico('reloj')} Adelanto</button>
        ${marca ? `<form method="post" action="/cliente/${c.id}/quitar-nopago">${csrfField(req)}<button class="btn big danger" type="submit">Quitar marca</button></form>`
          : `<form method="post" action="/cliente/${c.id}/nopago">${csrfField(req)}<input type="hidden" name="reason" value="sin_pago"><button class="btn big nopago" type="submit">No dio pago</button></form>`}`}
        <a class="btn big estado" href="/cliente/${c.id}/estado">${ico('doc')} Estado de cuenta</a>
        ${pagoReciboDia ? `<div class="sheet-btnrow">
          <a class="btn sheet-mid" href="/pago/${pagoReciboDia.id}/recibo">${ico('resumen')} Recibo del pago del día</a>
        </div>` : ''}
        ${pagoHoyGrupoHtml}
        ${adelantoSheetHtml}
        ${condSheetHtml}
        ${req.user.role === 'admin' ? `<button type="button" class="sheet-opt-btn abrir-editar-venta">${ico('lapiz')} Editar venta</button>` : ''}
        ${c.phone ? `<a class="sheet-opt" target="_blank" rel="noopener" href="${waMensajePagoLink(c)}">${ico('chat')} Enviar mensaje por WhatsApp</a>` : `<a class="sheet-opt" ${waCaptureAttrs(c)}>${ico('chat')} Enviar mensaje por WhatsApp (sin número registrado)</a>`}
        <button type="button" class="sheet-opt-btn abrir-mas">⋮ Más opciones</button>
        </div>
        <div class="sheet-view sheet-view-mas" hidden>
          <button type="button" class="sheet-opt-btn volver-opciones">‹ Atrás</button>
          <button type="button" class="sheet-opt-btn abrir-info">${ico('info')} Información de la venta</button>
          ${c.phone ? `<a class="sheet-opt" target="_blank" rel="noopener" href="${waMensajePagoLink(c)}">${ico('chat')} Enviar mensaje por WhatsApp</a>` : `<a class="sheet-opt" ${waCaptureAttrs(c)}>${ico('chat')} Enviar mensaje por WhatsApp (sin número registrado)</a>`}
          ${puedeCondonar(req.user) && !c.termino_day_key && !soloLectura ? `<button type="button" class="sheet-opt-btn abrir-condonar">${ico('corazon')} Condonar deuda</button>` : ''}
          ${req.user.role === 'admin' ? `<button type="button" class="sheet-opt-btn abrir-editar-venta">${ico('lapiz')} Editar venta</button>` : ''}
          ${req.user.role === 'admin' ? `<form method="post" action="/cliente/${c.id}/eliminar" onsubmit="return confirm('¿Eliminar la venta de ${esc(c.name)}? Se borrará el crédito con su desembolso, pagos y registros. Es solo para corregir una venta capturada por error.')">${csrfField(req)}<input type="hidden" name="origen" value="venta"><button class="sheet-opt-btn danger" type="submit">${ico('basura')} Eliminar venta</button></form>` : ''}
        </div>
        <div class="sheet-view sheet-view-info" hidden>
          <button type="button" class="sheet-opt-btn volver-mas">‹ Atrás</button>
          ${infoVentaHtml(c, s)}
        </div>
        ${puedeCondonar(req.user) && !c.termino_day_key && !soloLectura ? `<div class="sheet-view sheet-view-condonar" hidden>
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
            <div class="campo-ico">${ico('corazon')}</div>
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
            <div class="campo-ico">${ico('bitacora')}</div>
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
        ${editarVentaHtml}
        ${editarPagoViewsHtml}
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
      saldo: c.saldo_cents,
      cuota: c.cuota_cents,
      restan: c.cuotas_restantes,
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
  const ICONOS_INFO = { 'Cliente': 'mas', 'Cartera': 'maleta', 'Fecha de desembolso': 'cobros', 'Monto otorgado (capital)': 'tarjeta', 'Cuota semanal': 'ventas', 'Pagos realizados': 'check-circulo', 'Pagos por cobrar': 'reloj', 'Total pagado': 'caja', 'Deuda condonada': 'corazon', 'Saldo actual': 'tarjeta', 'Estado': 'info', 'Dirección': 'pin', 'WhatsApp': 'chat', 'Referencia': 'inicio', 'Referencia (nota)': 'inicio' };
  const fila = (k, v) => `<div class="info-row"><span class="info-ico">${ico(ICONOS_INFO[k] || 'info')}</span><span class="info-k">${k}</span><b>${v}</b></div>`;
  const faltasInfo = (s.faltasPorCliente && s.faltasPorCliente[c.id]) || 0;
  const semInfo = faltasInfo <= 0 ? { cls: 'bueno', label: 'Buen cliente' } : faltasInfo === 1 ? { cls: 'obs', label: 'En observación' } : { cls: 'atencion', label: 'Requiere atención' };
  const headInfo = `<div class="info-head"><div class="info-avatar">${esc(inicialesNombre(c.name))}</div><div class="info-head-txt"><div class="info-nombre">${esc(c.name)}</div><span class="sem-chip ${semInfo.cls}"><span class="sem-dot"></span>${semInfo.label}</span></div></div>`;
  const waBtnInfo = c.phone
    ? `<a class="btn wa-big" target="_blank" rel="noopener" href="${waMensajePagoLink(c)}">${ico('chat')} Enviar recordatorio</a>`
    : `<a class="btn wa-big" ${waCaptureAttrs(c)}>${ico('chat')} Enviar recordatorio (sin número registrado)</a>`;
  // Si la persona tiene más créditos enlazados (renovaciones), se listan
  // aquí para que se vea su historial completo en Red Valor.
  const otrosCreditos = creditosDePersona(c.persona_id, c.id);
  const seccionCreditos = otrosCreditos.length ? `
    <div class="info-sub">Créditos de este cliente</div>
    ${otrosCreditos.map(cr => `<a class="info-credito" href="/cliente/${cr.id}/estado"><span>${esc(cr.cartera)} · ${fmtFechaCorta(cr.fecha)} · Total ${fmtMoney(cr.total)}</span><b>${cr.estado}</b></a>`).join('')}` : '';
  return `<div class="info-venta">
    ${headInfo}
    ${fila('Cartera', esc(s.portfolio.name))}
    ${fila('Fecha de desembolso', fmtFechaCorta(c.fecha_desembolso))}
    ${fila('Monto otorgado (capital)', fmtMoney(capital))}
    ${fila('Cuota semanal', fmtMoney(c.cuota_cents))}
    ${fila('Pagos realizados', `${fmtCuotas(Math.round(progreso * 100) / 100)} de 8`)}
    ${fila('Pagos por cobrar', fmtCuotas(c.cuotas_restantes))}
    ${fila('Total pagado', fmtMoney(pagadoTotal))}
    ${condonadoTotal ? fila('Deuda condonada', fmtMoney(condonadoTotal)) : ''}
    ${fila('Saldo actual', `<span class="info-saldo">${fmtMoney(c.saldo_cents)}</span>`)}
    ${fila('Estado', estado)}
    ${c.direccion ? fila('Dirección', esc(c.direccion)) : ''}
    ${c.phone ? fila('WhatsApp', esc(c.phone)) : ''}
    ${(c.referencia_nombre || c.referencia_telefono) ? fila('Referencia', [c.referencia_nombre, c.referencia_telefono].filter(Boolean).map(esc).join(' · ')) : ''}
    ${c.referencia ? fila('Referencia (nota)', esc(c.referencia)) : ''}
    ${waBtnInfo}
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
    <img src="/logo-rv-nuevo-azul.png" alt="Red Valor" class="login-logo-h">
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
  if (req.user.role === 'asesor') return res.redirect('/inicio');
  const portfolios = auth.accessiblePortfolios(req.user);
  if (!portfolios.length) return res.redirect('/carteras');
  const ultima = req.user.last_portfolio_id
    ? portfolios.find(p => p.id === req.user.last_portfolio_id)
    : null;
  res.redirect(`/cartera/${(ultima || portfolios[0]).id}`);
});

// Inicio del asesor (Víctor, 2026-12-28): su resumen propio con los
// datos que le sirven — pagos de hoy, recaudado, efectivo y
// transferencia, pendientes y por terminar de SU cartera. Nada de
// capital, interés ni datos de otras carteras.
app.get('/inicio', auth.requireLogin, (req, res) => {
  if (req.user.role !== 'asesor') return res.redirect('/carteras');
  const portfolios = auth.accessiblePortfolios(req.user);
  const cards = portfolios.map(p => {
    const dia = stats.diaDeTrabajo(p.id) || todayKey();
    const s = stats.statsCartera(p, dia);
    const porTerminar = clientesPorTerminar(p.id).length;
    const semI = stats.semanaActual(p.id);
    const pendientes = Math.max(0, s.conteos.esperados - s.conteos.pagaronClientes);
    const pct = s.conteos.esperados > 0 ? Math.min(100, (s.conteos.pagaronClientes / s.conteos.esperados) * 100) : 0;
    return `<div class="card inicio-card">
      <div class="inicio-head"><h2>${esc(p.name)}</h2><span class="muted">${esc(fmtFechaLarga(dia))}</span></div>
      <div class="inicio-pagos"><span>Pagos hoy</span><b>${s.conteos.pagaronClientes} de ${s.conteos.esperados}</b></div>
      <div class="progress"><div class="fill" style="width:${pct.toFixed(0)}%"></div></div>
      <div class="drow"><span>${ico('alerta')} Mora</span><b class="mora-txt">${s.pctMoraSaldo.toFixed(1)}% · ${s.moraClientes} clientes</b></div>
      <div class="drow"><span>${ico('clientes')} Clientes activos</span><b>${s.conteos.activos}</b></div>
      <div class="drow"><span>${ico('carteras')} Esta semana</span><b>${semI.nuevos || 0} nuevos · ${semI.terminados || 0} terminados</b></div>
      <div class="drow"><span>Recaudado hoy</span><b>${fmtMoney(s.recaudado)}</b></div>
      <div class="drow"><span>En efectivo</span><b>${fmtMoney(s.recaudadoEfectivo)}</b></div>
      <div class="drow"><span>Por transferencia</span><b>${fmtMoney(s.recaudadoTransferencia)}</b></div>
      <div class="drow"><span>Pendientes por cobrar</span><b>${pendientes} cliente${pendientes === 1 ? '' : 's'}</b></div>
      <a class="drow drow-link" href="/cartera/${p.id}/por-terminar"><span>${ico('campana')} Por terminar</span><b>${porTerminar} ›</b></a>
      <p class="inicio-btn"><a class="btn primary big" href="/cartera/${p.id}">Ir a Ventas</a></p>
      <div class="inicio-accesos">
        <a href="/cartera/${p.id}/resumen">${ico('bitacora')} Resumen del día</a>
        <a href="/cartera/${p.id}/semana">${ico('cobros')} Clientes por semana</a>
        <a href="/cartera/${p.id}/lista">${ico('impresora')} Lista imprimible</a>
        <a href="/cartera/${p.id}/corte">${ico('caja')} Corte del día</a>
      </div>
    </div>`;
  }).join('');
  res.send(layout(req, 'Inicio', `
    <h1>Inicio</h1>
    <p class="muted">Hola, <b>${esc(req.user.display_name || req.user.username)}</b>. Esto es lo de tu cartera hoy.</p>
    ${cards}`));
});

app.get('/carteras', auth.requireLogin, (req, res) => {
  stats.ensureWeeklySnapshots();
  const day = todayKey();
  const portfolios = auth.accessiblePortfolios(req.user);
  const statsPor = {};
  const cards = portfolios.map(p => {
    // El «hoy» de cada tarjeta es el día de su caja abierta (la caja no
    // rueda a medianoche); sin caja abierta se usa el día calendario y la
    // tarjeta se marca «Caja cerrada».
    const s = stats.statsCartera(p, stats.diaDeTrabajo(p.id) || day);
    statsPor[p.id] = s;
    const pct = s.esperado > 0 ? Math.min(100, (s.recaudado / s.esperado) * 100) : 0;
    const estadoCard = s.caja ? 'Día abierto' : (s.cerrado ? 'Día cerrado ✔' : 'Caja cerrada');
    return `<a class="card portfolio-card" href="/cartera/${p.id}">
      <div class="rc-head"><span class="rc-avatar">${esc(inicialesNombre(p.name))}</span><h2>${esc(p.name)}</h2><span class="rc-mora">Mora ${s.pctMoraSaldo.toFixed(1)}%</span><span class="rc-chip ${s.caja ? 'abierta' : s.cerrado ? 'info' : 'cerrada'}">${s.caja ? '<span class="dot dot-v"></span>Abierta' : estadoCard}</span></div>
      <div class="big-num" data-count-cents="${s.recaudado}">${fmtMoney(s.recaudado)}</div>
      <div class="muted">recaudado hoy · ${s.conteos.activos} clientes${req.user.role === 'admin' ? ` · saldo por recaudar ${fmtMoney(s.saldoPorRecaudar)}` : ''}</div>
      <div class="rc-pagos"><span>Pagos hoy: <b>${s.conteos.pagaronClientes} de ${s.conteos.esperados}</b></span><span class="muted">Desembolsado hoy: ${fmtMoney(s.desembolsado)}</span></div>
      <div data-progress data-recaudado-cents="${s.recaudado}" data-esperado-cents="${s.esperado}" data-cerrado="${s.cerrado ? 1 : 0}">
        <div class="progress mini"><div class="fill" data-fill style="width:0%"></div></div>
        <div class="muted"><b data-pct>${pct.toFixed(0)}%</b> del esperado de hoy · <span data-motivador></span></div>
      </div>
    </a>`;
  }).join('');
  // La Cartera general va EN la selección de carteras, como una tarjeta
  // más (Víctor, 2026-12-28), no como apartado aparte: agrega las cifras
  // de todas las carteras (cada una en su día de trabajo).
  let generalCard = '';
  if (req.user.role === 'admin' && portfolios.length) {
    const tot = { recaudado: 0, esperado: 0, activos: 0, saldo: 0, desembolsado: 0, moraSaldo: 0, moraClientes: 0, aVisitar: 0, visitados: 0, pagaron: 0, esperados: 0 };
    for (const p of portfolios) {
      const s = statsPor[p.id];
      tot.recaudado += s.recaudado; tot.esperado += s.esperado; tot.activos += s.conteos.activos;
      tot.saldo += s.saldoPorRecaudar; tot.desembolsado += s.desembolsado; tot.moraSaldo += s.moraSaldoCents; tot.moraClientes += s.moraClientes;
      tot.aVisitar += s.conteos.aVisitar; tot.visitados += s.conteos.visitados; tot.pagaron += s.conteos.pagaronClientes || 0; tot.esperados += s.conteos.esperados || 0;
    }
    const pctT = tot.esperado > 0 ? Math.min(100, (tot.recaudado / tot.esperado) * 100) : 0;
    const sGen = { moraSaldoCents: tot.moraSaldo, moraClientes: tot.moraClientes, pctMoraSaldo: tot.saldo > 0 ? (tot.moraSaldo / tot.saldo) * 100 : 0 };
    generalCard = `<a class="card portfolio-card" href="/cartera-general">
      <div class="rc-head"><span class="rc-avatar">${esc(inicialesNombre('Cartera general'))}</span><h2>Cartera general</h2><span class="rc-mora">Mora ${sGen.pctMoraSaldo.toFixed(1)}%</span><span class="rc-chip info">Todas</span></div>
      <div class="big-num">${fmtMoney(tot.recaudado)}</div>
      <div class="muted">recaudado hoy · ${tot.activos} clientes · saldo por recaudar ${fmtMoney(tot.saldo)}</div>
      <div class="rc-pagos"><span>Pagos hoy: <b>${tot.pagaron} de ${tot.esperados}</b></span><span class="muted">Desembolsado hoy: ${fmtMoney(tot.desembolsado)}</span></div>
      <div>
        <div class="progress mini"><div class="fill" style="width:${pctT.toFixed(0)}%"></div></div>
        <div class="muted"><b>${pctT.toFixed(0)}%</b> del esperado de hoy</div>
      </div>
    </a>`;
  }
  res.send(layout(req, 'Carteras', `
    <h1>Carteras</h1>
    <p class="muted">${esc(fmtFechaLarga(day))}</p>
    <div class="grid">${cards}${generalCard || (cards ? '' : '<p>No tienes carteras asignadas.</p>')}</div>
    ${req.user.role === 'admin' ? `<p><a class="btn" href="/resumen-carteras">${ico('resumen')} Ver Resumen de carteras</a></p>` : ''}
  `));
});

// ================= Ventas (página de la cartera) =================
// ---------- Vista de la cartera (Ventas): datos compartidos ----------
// El día de trabajo de la cartera es el de su caja abierta: la caja NO
// rueda a medianoche, así que con la caja abierta desde ayer la página
// sigue mostrando y trabajando ese día. Sin caja abierta, la cartera
// queda en modo de consulta (solo lectura) con las cifras del día
// calendario. Estos datos los comparten la página de la cartera y el
// endpoint de actualización en vivo (/cartera/:id/estado), para que el
// refresco sin recargar pinte EXACTAMENTE lo mismo que una recarga.

// Panel de pagos por forma (Víctor, 2026-12-28): al tocar «Efectivo» o
// «Transferencia» en el recuadro de Ventas se despliega la lista de los
// pagos del día que entraron por esa forma, con su hora y monto.
function formaPanelHtml(s, pagosDia) {
  const pagos = pagosDia || [];
  const deForma = (esTransf) => pagos.filter(p => esTransf ? p.metodo === 'transferencia' : p.metodo !== 'transferencia');
  const bloque = (esTransf) => {
    const ps = deForma(esTransf);
    const tot = ps.reduce((a, p) => a + p.amount_cents, 0);
    const filas = ps.length
      ? ps.map(p => '<div class="fp-row"><span class="fp-nom">' + esc(p.client_name) + '</span><span class="fp-hora">' + esc(String(p.created_at || '').slice(11, 16)) + '</span><b>' + fmtMoney(p.amount_cents) + '</b></div>').join('')
      : '<p class="fp-vacio">Sin pagos ' + (esTransf ? 'por transferencia' : 'en efectivo') + ' hoy.</p>';
    return '<div class="fp-lista" data-lista-forma="' + (esTransf ? 'transferencia' : 'efectivo') + '" hidden><div class="fp-head">' + (esTransf ? 'Pagos por transferencia' : 'Pagos en efectivo') + ' · ' + ps.length + ' · ' + fmtMoney(tot) + '</div>' + filas + '</div>';
  };
  return bloque(false) + bloque(true);
}
function vistaCartera(portfolio) {
  const caja = stats.cajaAbierta(portfolio.id);
  const day = caja ? caja.day_key : todayKey();
  const s = stats.statsCartera(portfolio, day);
  const sem = stats.semanaActual(portfolio.id);
  const soloLectura = !caja;
  const activos = s.activosAhora;
  // Los condonados de hoy (saldo $0 por una condonación total de hoy) se
  // quedan visibles en la lista mientras el día está abierto, con su
  // leyenda de «Venta condonada» (Víctor, 2026-12-01). Al cerrar el día
  // salen de la lista y quedan solo en «Ya terminaron», como cualquier
  // terminado; su estado de cuenta sigue accesible desde ahí.
  const condonadosHoy = s.cerrado ? [] : s.terminadosHoy.filter(c => c.termino_motivo === 'condonacion');
  const idsCondonadosHoy = new Set(condonadosHoy.map(c => c.id));
  // Mismo caso con los créditos que terminaron HOY por pago (liquidados):
  // también se quedan en la lista mientras la caja sigue abierta, con su
  // tarjeta y su hoja completas, para poder editar o corregir lo que sea
  // — quitar el pago de hoy lo revive tal cual (Víctor, 2026-12-04). Al
  // cerrar la caja salen de la lista y quedan solo en «Ya terminaron».
  const liquidadosHoy = s.cerrado ? [] : s.terminadosHoy.filter(c => c.termino_motivo !== 'condonacion');
  const idsTerminadosVisibles = new Set([...idsCondonadosHoy, ...liquidadosHoy.map(c => c.id)]);
  const listaClientes = activos.concat(condonadosHoy, liquidadosHoy);
  const idsPagaron = new Set(s.pagos.map(p => p.client_id));
  const idsPagaronAdelanto = new Set(s.pagadosConAdelanto || []);
  // «Pagaron» se cuenta sobre la lista visible con el mismo criterio que
  // el data-status de las tarjetas y el reconteo del navegador: cuenta
  // quien pagó hoy o quedó cubierto con adelanto — incluido quien pagó
  // una parte y el resto se le condonó (su estado es «pagado»).
  const nPagaron = listaClientes.filter(c => idsPagaron.has(c.id) || idsPagaronAdelanto.has(c.id)).length;
  const nNoPagaron = s.sinPago.length;
  const nSinRegistrar = s.sinRegistrar.length;
  const nCriticos = listaClientes.filter(c => (s.faltasPorCliente[c.id] || 0) >= 2).length;
  // «Nuevos» cuenta igual que el data-nuevo de las tarjetas: altas de hoy y
  // clientes con desembolso de hoy (incluye redesembolsos).
  const idsDesembolsoHoy = new Set(s.desembolsos.map(d => d.client_id));
  const nNuevos = listaClientes.filter(c => c.created_at === day || idsDesembolsoHoy.has(c.id)).length;
  // Conteo del filtro «Condonaciones»: clientes de la lista con alguna
  // condonación registrada hoy (parcial o total). Se cuenta solo sobre la
  // lista visible, igual que el reconteo del navegador (data-cond).
  const idsLista = new Set(listaClientes.map(c => c.id));
  const idsCondonacionesHoy = new Set(s.condonaciones.filter(cd => idsLista.has(cd.client_id)).map(cd => cd.client_id));
  const nCondonaciones = idsCondonacionesHoy.size;
  // Conteo del filtro «Adelantos»: clientes de la lista cubiertos por
  // adelanto hoy (su marca se registró hoy y hoy no pagan). Mismo
  // criterio que el data-adelanto de las tarjetas y su reconteo.
  const nAdelantos = listaClientes.filter(c => idsPagaronAdelanto.has(c.id)).length;
  // Conteo del chip «Todos»: desde 2026-12-03 «Todos» ya no es la lista
  // completa, sino solo los clientes SIN registro hoy (los pendientes):
  // sin pago, sin marca, sin adelanto y sin condonación de hoy. Desde
  // 2026-12-30 los clientes «nuevos» tampoco aparecen en «Todos» (Víctor:
  // se confunden con los de la ruta; se consultan solo en «Nuevos»).
  // Mismo criterio que el predicado del navegador sobre los data-* de
  // las tarjetas (data-status «sin-registrar», data-cond, data-adelanto
  // y data-nuevo en 0), para que el conteo del servidor y el reconteo
  // coincidan.
  const idsMarcasHoy = new Set(s.marcas.map(m => m.client_id));
  const nPendientes = listaClientes.filter(c => !idsPagaron.has(c.id) && !idsPagaronAdelanto.has(c.id) && !idsMarcasHoy.has(c.id) && !idsCondonacionesHoy.has(c.id) && !idsCondonadosHoy.has(c.id) && !(c.created_at === day || idsDesembolsoHoy.has(c.id))).length;
  return {
    caja, day, s, sem, soloLectura, activos, condonadosHoy, idsCondonadosHoy, idsTerminadosVisibles, listaClientes,
    conteos: { nPagaron, nNoPagaron, nSinRegistrar, nCriticos, nNuevos, nCondonaciones, nAdelantos, nPendientes },
  };
}

// Sección «Ya terminaron» de la página de la cartera (sin los terminados
// de hoy que mientras la caja está abierta van en la lista principal:
// condonados y liquidados).
function terminadosHtmlDe(s, idsCondonadosHoy) {
  const terminadosLista = s.terminados.filter(c => !idsCondonadosHoy.has(c.id));
  return terminadosLista.length ? `
    <h2>Ya terminaron</h2>
    ${terminadosLista.map(c => `<div class="card client-card done"><div class="done-main"><strong>${esc(c.name)}</strong> <span class="muted">— ${c.termino_motivo === 'condonacion' ? 'crédito condonado el' : 'terminó el'} ${fmtFechaCorta(c.termino_day_key)}</span></div> <a class="btn small" href="/cliente/${c.id}/estado">Estado de cuenta</a></div>`).join('')}` : '';
}

// Sello de versión de la vista de la cartera: cambia cuando cambia
// cualquier dato que la página muestra (pagos, marcas, desembolsos,
// condonaciones, adelantos, movimientos manuales, saldos/estados/fotos
// de los clientes visibles y terminados, semáforo, cierre del día o
// estado de la caja). El endpoint de actualización en vivo lo compara
// con el sello de la página abierta: si es el mismo, responde mínimo y
// el navegador no toca nada; si cambió, manda la vista nueva completa.
function selloVistaCartera(v, cuadre) {
  const s = v.s;
  const fotoFp = (c) => (c.foto ? `${String(c.foto).length}:${String(c.foto).slice(-16)}` : '');
  const fp = {
    day: v.day,
    cerrado: s.cerrado ? 1 : 0,
    caja: v.caja ? [v.caja.id, v.caja.day_key, v.caja.opened_at] : null,
    pagos: s.pagos.map(p => [p.id, p.client_id, p.amount_cents, p.metodo || '', p.applied, p.saldo_antes_cents == null ? 0 : 1]),
    marcas: s.marcas.map(m => [m.id, m.client_id, m.reason]),
    desembolsos: s.desembolsos.map(d => [d.id, d.client_id, d.monto_cents, d.cuota_cents]),
    condonaciones: s.condonaciones.map(cd => [cd.id, cd.client_id, cd.amount_cents]),
    adelantos: s.adelantos.map(a => [a.id, a.client_id]),
    manuales: (cuadre && cuadre.manuales ? cuadre.manuales : []).map(m => [m.id, m.tipo, m.monto_cents, m.descripcion, m.created_at]),
    clientes: v.listaClientes.map(c => [c.id, c.name, c.direccion || '', c.phone || '', c.fecha_desembolso, c.created_at || '', c.saldo_cents, c.cuota_cents, c.cuotas_restantes, c.termino_day_key || '', c.termino_motivo || '', fotoFp(c)]),
    terminados: s.terminados.map(c => [c.id, c.name, c.termino_day_key || '', c.termino_motivo || '']),
    faltas: s.faltasPorCliente,
    esperado: s.esperado,
    recaudado: s.recaudado,
  };
  return crypto.createHash('sha256').update(JSON.stringify(fp)).digest('hex').slice(0, 32);
}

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
  const v = vistaCartera(portfolio);
  const { caja, day, s, sem, soloLectura, idsCondonadosHoy, idsTerminadosVisibles, listaClientes } = v;
  const { nPagaron, nNoPagaron, nSinRegistrar, nCriticos, nNuevos, nCondonaciones, nAdelantos, nPendientes } = v.conteos;
  req.drawerData = { portfolio, s };
  // La lista se muestra completa: el buscador y los filtros de estado de hoy
  // trabajan en el navegador sobre las tarjetas (ver public/app.js).
  // Sello de la vista tal como se sirve: la actualización en vivo lo
  // compara para saber si lo que la página muestra ya cambió en el
  // servidor (ver el endpoint /cartera/:id/estado).
  const selloPagina = selloVistaCartera(v, cuadreCaja(portfolio.id, day, s));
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
  // Fecha única de la venta (Víctor, 2026-12-10): un solo campo,
  // «Fecha de registro», que la maestra edita libremente: es la fecha
  // de la venta (el crédito nace ese día y su calendario —primera
  // cuota a +7 días— se calcula desde ahí). Viene preseleccionado con
  // el día de la caja abierta y su único tope es hoy: NO se topa con
  // el día de la caja, porque una venta puede ser de un día posterior
  // al de la caja abierta en que se captura (caso Gladys, 2026-12-10:
  // caja del 07/12 y venta del 08/12, la app la rechazaba). El egreso
  // del desembolso se queda en la caja abierta actual (el day_key de
  // disbursements es el de la caja, no el de la fecha elegida): en ese
  // corte aparece. El resumen en vivo recalcula la primera cuota
  // desde la fecha elegida (ver public/app.js).
  const agregarClienteHtml = (req.user.role !== 'admin' || soloLectura) ? '' : `
    <button type="button" class="fab" id="venta-add" aria-label="Nueva venta">+</button>
    <div class="mov-overlay" id="venta-overlay" hidden>
      <div class="mov-form-head">
        <button type="button" class="sheet-head-btn" id="venta-cancel">‹ Volver</button>
        <div class="mov-form-title">Nueva Venta</div>
        <button type="submit" form="form-venta" class="sheet-save">✓ Guardar</button>
      </div>
      <form method="post" action="/cartera/${portfolio.id}/clientes" id="form-venta">
        <div class="venta-hero"><img src="/logo-rv-nuevo-blanco.png" alt="Red Valor" class="venta-hero-logo"><div class="venta-hero-txt"><div class="venta-hero-title">Nueva venta</div><div class="venta-hero-sub">Registra una nueva venta a crédito</div></div></div>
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
          <span class="venta-cliente-txt" id="venta-cliente-txt">${ico('mas')} Seleccionar cliente</span>
          <span class="venta-cliente-flecha">›</span>
        </button>
        <div id="venta-cliente-detalle" class="venta-cliente-detalle" hidden></div>
        <p class="venta-aviso" id="venta-aviso" hidden></p>
        <div class="venta-sec">Condiciones</div>
        <div class="campo-card"><div class="campo-ico">${ico('cobros')}</div><div class="campo-main"><div class="campo-label">Tipo de cobro</div><div class="campo-fijo">Semanal</div></div></div>
        <div class="campo-card"><div class="campo-ico">${ico('cobros')}</div><div class="campo-main"><div class="campo-label">Fecha de registro</div><input class="campo-input" type="date" name="fecha" id="venta-fecha" value="${day}" max="${todayKey()}"></div></div>
        <div class="campo-card"><div class="campo-ico">${ico('campana')}</div><div class="campo-main"><div class="campo-label">Primer cobro</div><div class="campo-fijo" id="venta-primer-cobro">${esc(fmtFechaCorta(addDaysKey(day, 7)))}</div></div></div>
        <div class="campo-card"><div class="campo-ico">${ico('ventas')}</div><div class="campo-main"><div class="campo-label">Monto otorgado $</div><input class="campo-input" type="number" name="monto" id="venta-monto" step="0.01" min="0" inputmode="decimal" placeholder="0.00"></div></div>
        <div class="venta-pie" id="venta-pie">
          <div class="vp-titulo">${ico('resumen')} Resumen de la venta</div>
          <div class="vp-cols">
            <div class="vp-col"><span>Interés</span><b>44%</b></div>
            <div class="vp-col"><span>Total a pagar</span><b id="vp-total">$0.00</b></div>
            <div class="vp-col"><span>Cuota semanal</span><b id="vp-cuota">$0.00</b></div>
          </div>
          <div class="vp-pill"><span id="vp-cuotas">8 pagos</span><span class="vp-pill-der">Semanal · Primera cuota <b id="vp-primera">${esc(fmtFechaCorta(addDaysKey(day, 7)))}</b></span></div>
          <div class="venta-pie-row"><span>Valor neto</span><b id="vp-neto">$0.00</b></div>
          <div class="venta-pie-row"><span>Interés (44%)</span><b id="vp-interes">$0.00</b></div>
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
  // Los clientes que ya terminaron ya NO se listan al final de Ventas
  // (Víctor, 2026-12-20, igual que en Crecimiento Futuro): viven en el
  // apartado «${ico('check-circulo')} Terminados» de las opciones de la cartera. Los que
  // terminan hoy siguen en la lista principal mientras la caja está
  // abierta, como siempre.

  res.send(layout(req, portfolio.name, `
    <p><a href="/carteras">← Carteras</a></p>
    <div class="card cartera-estado hero-head">
    <div class="cartera-switch" id="cartera-switch">
      <button type="button" class="cartera-switch-btn" id="cartera-switch-btn" aria-haspopup="true" aria-expanded="false" aria-label="Cambiar de cartera"><span class="rc-avatar">${esc(inicialesNombre(portfolio.name))}</span><span class="cartera-switch-nombre">${esc(portfolio.name)}</span><span class="cartera-switch-flecha">▾</span></button>
      <div class="cartera-switch-lista" id="cartera-switch-lista" hidden>
        ${auth.accessiblePortfolios(req.user).map(p => p.id === portfolio.id
          ? `<span class="cartera-switch-item actual"><span class="cs-check">✓</span>${esc(p.name)}</span>`
          : `<a class="cartera-switch-item" href="/cartera/${p.id}"><span class="cs-check"></span>${esc(p.name)}</a>`).join('')}${req.user.role === 'admin' ? `<a class="cartera-switch-item" href="/cartera-general"><span class="cs-check"></span>${ico('carteras')} Cartera general</a>` : ''}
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
      <div class="hero-sub">${esc(fmtFechaLarga(day))} · Cobranza ${diaCobranzaNombre(portfolio)}</div>
    </div>
    ${soloLectura ? `<div class="card caja-cerrada-aviso"><b>${ico('candado')} Caja cerrada.</b> <span>Esta cartera está en modo de consulta: no se pueden registrar pagos, marcas ni movimientos hasta que se abra la caja. ${req.user.role === 'admin' ? 'Ábrela desde <b>Resumen de carteras</b>.' : 'Víctor la abre desde su panel de carteras.'}</span></div>` : ''}
    <div class="hero-cartera"><img class="marca-agua" src="/logo-rv-marca-agua.png" alt=""><div class="rh-label">${ico('ventas')} Recaudado hoy</div><div class="rh-monto" data-forma="recaudado">${fmtMoney(s.recaudado)}</div><div class="fila3"><div class="pill"><span>Pagos hoy</span><b>${s.conteos.pagaronClientes} de ${s.conteos.esperados}</b></div><div class="pill" data-ver-forma="efectivo"><span>Efectivo</span><b data-forma="efectivo">${fmtMoney(s.recaudadoEfectivo)}</b></div><div class="pill" data-ver-forma="transferencia"><span>Transferencia</span><b data-forma="transferencia">${fmtMoney(s.recaudadoTransferencia)}</b></div></div><div class="hc-bar"><div style="width:${s.conteos.esperados > 0 ? Math.min(100, (s.conteos.pagaronClientes / s.conteos.esperados) * 100) : 0}%"></div></div><div class="hero-pie">${s.conteos.esperados > 0 ? Math.round((s.conteos.pagaronClientes / s.conteos.esperados) * 100) : 0}% del día · ${caja ? `Caja abierta desde ${esc(fmtFechaHora(caja.opened_at))}` : s.cerrado ? 'Día cerrado' : 'Caja cerrada'}</div></div>
    <div class="forma-panel" id="forma-panel" hidden>${formaPanelHtml(s, stats.pagosDelDia(portfolio.id, day))}</div>

${agregarClienteHtml}

    <div class="sticky-tools">
      <h2 id="clientes-titulo" class="sticky-titulo">Clientes (${listaClientes.length})</h2>
      <div class="cc-search">
        <input type="search" id="buscar-cliente" placeholder="Buscar cliente..." value="${esc(req.query.q || '')}" autocomplete="off">
      </div>
      <div class="chips-row" id="chips-filtro">
        <button type="button" class="fchip active" data-filter="todos">Todos <b data-count="todos">${nPendientes}</b></button>
        <button type="button" class="fchip" data-filter="pagado">Pagaron <b data-count="pagado">${nPagaron}</b></button>
        <button type="button" class="fchip" data-filter="nopago">No pagaron <b data-count="nopago">${nNoPagaron}</b></button>
        <button type="button" class="fchip" data-filter="sin-registrar">Sin registrar <b data-count="sin-registrar">${nSinRegistrar}</b></button>
        <button type="button" class="fchip nuevo" data-filter="nuevos">Nuevos <b data-count="nuevos">${nNuevos}</b></button>
        <button type="button" class="fchip cond" data-filter="condonaciones">Condonaciones <b data-count="condonaciones">${nCondonaciones}</b></button>
        <button type="button" class="fchip adelanto" data-filter="adelantos">Adelantos <b data-count="adelantos">${nAdelantos}</b></button>
        <button type="button" class="fchip crit" data-filter="criticos">Críticos <b data-count="criticos">${nCriticos}</b></button>
      </div>
      <div class="orden-row" id="orden-row">
        <select id="orden-select" class="orden-select" aria-label="Ordenar por">
          <option value="">Ordenar por: Normal</option>
          <option value="mas-restan">Más pagos restantes</option>
          <option value="menos-restan">Menos pagos restantes</option>
          <option value="hora-pago">Hora de pago</option>
        </select>
      </div>
    </div>
${(() => { const n = clientesPorTerminar(portfolio.id).length; return n ? `    <a class="pt-aviso" href="/cartera/${portfolio.id}/por-terminar">${ico('campana')} <span><b>${n} ${n === 1 ? 'cliente está' : 'clientes están'} por terminar su crédito</b> (2 pagos o menos). Toca para ver quiénes y preguntarles si desean renovar.</span></a>` : ''; })()}
    <div id="lista-clientes" data-sello="${selloPagina}" data-day="${day}" data-cerrado="${s.cerrado ? 1 : 0}" data-caja="${caja ? 1 : 0}">
    ${listaClientes.map(c => clienteCardHtml(req, c, s, soloLectura)).join('') || '<p class="muted">Sin clientes.</p>'}
    </div>
    <p class="muted" id="sin-resultados" hidden>Ningún cliente coincide con el filtro.</p>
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

// ============ Actualización en vivo de la vista de la cartera ============
// La página de la cartera abierta consulta este endpoint cada ~20 s con
// el sello de lo que está mostrando (Víctor, 2026-12-03: «cuando estoy
// dentro de una cartera y el asesor está agregando pagos no se me
// actualizan automáticamente»). Si nada cambió, la respuesta es mínima
// ({ cambiado: false }) y el navegador no toca la página. Si algo cambió
// (un pago, una marca, un adelanto, un movimiento, un alta registrados
// por OTRA persona), manda las tarjetas ya renderizadas con la misma
// función de la página y los mismos totales que usa el registro de pago
// en vivo, para repintar SIN recargar: la conciliación y los totales del
// refresco son los de una recarga normal porque salen del mismo cálculo

// (vistaCartera + statsCartera + cuadreCaja).
app.get('/cartera/:id/estado', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  res.set('Cache-Control', 'no-store');
  const v = vistaCartera(portfolio);
  const s = v.s;
  const cuadre = cuadreCaja(portfolio.id, v.day, s);
  const sello = selloVistaCartera(v, cuadre);
  if (String(req.query.sello || '') === sello) {
    return res.json({ ok: true, sello, cambiado: false });
  }
  res.json({
    ok: true,
    cambiado: true,
    sello,
    dayKey: v.day,
    cerrado: s.cerrado,
    cajaAbierta: !!v.caja,
    totalClientes: v.listaClientes.length,
    cardsHtml: v.listaClientes.map(c => clienteCardHtml(req, c, s, v.soloLectura)).join('') || '<p class="muted">Sin clientes.</p>',
    // Ventas ya no trae el bloque de terminados al final (Víctor,
    // 2026-12-20): el campo viaja vacío para las versiones en caché.
    terminadosHtml: '',
    formasHtml: formaPanelHtml(s, stats.pagosDelDia(portfolio.id, v.day)),
    // Mismos totales que la respuesta en vivo del registro de pago: la
    // tira de efectivo/transferencia, las bandas «DINERO DEL DÍA» del
    // menú lateral y la barra de avance se repintan con actualizarTotales.
    stats: {
      recaudado: s.recaudado, esperado: s.esperado, desembolsado: s.desembolsado,
      recaudadoEfectivo: s.recaudadoEfectivo, recaudadoTransferencia: s.recaudadoTransferencia,
      saldoCaja: cuadre.saldo, ingMan: cuadre.ingMan, egrMan: cuadre.egrMan,
      movimientosHtml: movManualesListaHtml(cuadre),
      // El saldo total por recaudar de la cartera solo viaja a la cuenta maestra.
      ...(req.user.role === 'admin' ? { saldoPorRecaudar: s.saldoPorRecaudar } : {}),
      pctCobrado: s.pctCobrado, cerrado: s.cerrado,
      moraSaldoCents: s.moraSaldoCents, pctMoraSaldo: s.pctMoraSaldo, moraClientes: s.moraClientes,
    },
    // Conteos del menú lateral (renglones con data-drow) y su mora.
    drawer: {
      clientes: s.conteos.activos, pagaron: s.conteos.pagaron,
      noDieronPago: s.conteos.noDieronPago, sinRegistrar: s.conteos.sinRegistrar,
      esperado: s.esperado,
      moraPct: s.moraSaldoCents ? `${s.pctMoraSaldo.toFixed(1)}%` : '0%',
      moraHay: s.moraSaldoCents > 0,
    },
  });
});

// ================= Cartera general (solo cuenta maestra) =================
// TODAS las carteras juntas en una sola lista de Ventas (Víctor,
// 2026-12-28): los mismos datos de cada tarjeta, con su etiqueta de
// cartera y asesor, los mismos chips de estado, el buscador y el
// «Ordenar por». Se actualiza sola cada ~20 s con lo que los asesores
// van registrando (endpoint /cartera-general/estado), igual que la
// vista en vivo de cada cartera.
function datosGenerales(req) {
  const portfolios = db.prepare('SELECT * FROM portfolios ORDER BY id').all();
  let cardsHtml = '';
  let total = 0;
  const conteos = { nPagaron: 0, nNoPagaron: 0, nSinRegistrar: 0, nCriticos: 0, nNuevos: 0, nCondonaciones: 0, nAdelantos: 0, nPendientes: 0, nPorTerminar: 0 };
  const selloParts = [];
  const modoParts = [];
  for (const p of portfolios) {
    const v = vistaCartera(p);
    const etiqueta = `${esc(p.name)} · ${esc(asesorDeCartera(p.id))}`;
    cardsHtml += v.listaClientes.map(c => clienteCardHtml(req, c, v.s, v.soloLectura, etiqueta)).join('');
    total += v.listaClientes.length;
    for (const k of Object.keys(v.conteos)) conteos[k] += v.conteos[k];
    conteos.nPorTerminar += v.listaClientes.filter(c => c.cuotas_restantes > 0 && c.cuotas_restantes <= 2 && !(v.s.faltasPorCliente[c.id] || 0)).length;
    selloParts.push([p.id, v.day, v.s.pagos.map(x => x.id).join(','), v.s.marcas.map(x => x.id).join(','), v.s.desembolsos.length, v.s.condonaciones.length, v.listaClientes.reduce((a, c) => a + c.saldo_cents, 0)].join('|'));
    modoParts.push([p.id, v.day, v.caja ? v.caja.id : 0, v.s.cerrado ? 1 : 0].join('|'));
  }
  const hash = (str) => { let h = 0; for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0; return 'h' + (h >>> 0).toString(36); };
  return { cardsHtml, total, conteos, sello: hash(selloParts.join('~')), modo: hash(modoParts.join('~')) };
}

app.get('/cartera-general', auth.requireAdmin, (req, res) => {
  const g = datosGenerales(req);
  const { nPagaron, nNoPagaron, nSinRegistrar, nCriticos, nNuevos, nCondonaciones, nAdelantos, nPendientes, nPorTerminar } = g.conteos;
  res.send(layout(req, 'Cartera general', `
    ${pageHero('Cartera general', `${esc(fmtFechaLarga(todayKey()))} · Todas las carteras juntas, en vivo`)}
    <p class="muted">Aquí ves los pagos y no pagos conforme los asesores los van registrando. La lista se actualiza sola.</p>
    <h2 id="clientes-titulo">Clientes (${g.total})</h2>
    <div class="sticky-tools">
      <div class="cc-search">
        <input type="search" id="buscar-cliente" placeholder="Buscar cliente..." value="" autocomplete="off">
      </div>
      <div class="chips-row" id="chips-filtro">
        <button type="button" class="fchip active" data-filter="todos">Todos <b data-count="todos">${nPendientes}</b></button>
        <button type="button" class="fchip" data-filter="pagado">Pagaron <b data-count="pagado">${nPagaron}</b></button>
        <button type="button" class="fchip" data-filter="nopago">No pagaron <b data-count="nopago">${nNoPagaron}</b></button>
        <button type="button" class="fchip" data-filter="sin-registrar">Sin registrar <b data-count="sin-registrar">${nSinRegistrar}</b></button>
        <button type="button" class="fchip nuevo" data-filter="nuevos">Nuevos <b data-count="nuevos">${nNuevos}</b></button>
        <button type="button" class="fchip cond" data-filter="condonaciones">Condonaciones <b data-count="condonaciones">${nCondonaciones}</b></button>
        <button type="button" class="fchip adelanto" data-filter="adelantos">Adelantos <b data-count="adelantos">${nAdelantos}</b></button>
        <button type="button" class="fchip crit" data-filter="criticos">Críticos <b data-count="criticos">${nCriticos}</b></button>
        <button type="button" class="fchip" data-filter="por-terminar">${ico('campana')} Por terminar <b data-count="por-terminar">${nPorTerminar}</b></button>
      </div>
      <div class="orden-row" id="orden-row">
        <select id="orden-select" class="orden-select" aria-label="Ordenar por">
          <option value="">Ordenar por: Normal</option>
          <option value="mas-restan">Más pagos restantes</option>
          <option value="menos-restan">Menos pagos restantes</option>
          <option value="hora-pago">Hora de pago</option>
        </select>
      </div>
    </div>
    <div id="lista-clientes" data-general="1" data-sello="${g.sello}" data-modo="${g.modo}">
    ${g.cardsHtml || '<p class="muted">Sin clientes.</p>'}
    </div>
    <p class="muted" id="sin-resultados" hidden>Ningún cliente coincide con el filtro.</p>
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

app.get('/cartera-general/estado', auth.requireAdmin, (req, res) => {
  const g = datosGenerales(req);
  const cambiado = g.sello !== String(req.query.sello || '');
  if (!cambiado) return res.json({ ok: true, cambiado: false, sello: g.sello, modo: g.modo });
  res.json({ ok: true, cambiado: true, sello: g.sello, modo: g.modo, recargar: g.modo !== String(req.query.modo || ''), cardsHtml: g.cardsHtml, totalClientes: g.total });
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
  const activos = creditos.filter(cr => cr.activo);
  const activo = activos[0] || null;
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
    // Detalle del crédito activo (Víctor, 2026-12-20): el aviso de la
    // venta nueva muestra saldo y pagos restantes del crédito anterior,
    // para que se vea que está por terminar y se cierre antes de dar la
    // venta nueva (si no, la persona queda con dos créditos activos).
    activoDetalle: activo ? { cartera: activo.cartera, portfolio_id: activo.portfolio_id, saldo: activo.saldo, cuota: activo.cuota, restan: activo.restan, fecha: activo.fecha } : null,
    numActivos: activos.length,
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
    const montoCrudo = parsePesosToCents(req.body.monto);
    if (!montoCrudo) return res.redirect(back(`/cartera/${portfolio.id}`, { err: 'Escribe el monto otorgado.' }));
    // Fecha única de la venta (Víctor, 2026-12-10): un solo campo,
    // «Fecha de registro», editable sin tope de caja: es la fecha de
    // la venta (el crédito nace ese día y su primera cuota es a +7
    // días). Puede ser anterior o posterior al día de la caja abierta
    // en que se captura; su único tope es hoy. El egreso del
    // desembolso se asienta en la caja abierta (day_key = diaCaja).
    const fechaElegida = String(req.body.fecha || '').trim();
    if (fechaElegida && (!/^\d{4}-\d{2}-\d{2}$/.test(fechaElegida) || addDaysKey(fechaElegida, 0) !== fechaElegida)) {
      return res.redirect(back(`/cartera/${portfolio.id}`, { err: 'La fecha de registro no es válida.' }));
    }
    if (fechaElegida && fechaElegida > todayKey()) {
      return res.redirect(back(`/cartera/${portfolio.id}`, { err: 'La fecha de registro no puede ser posterior a hoy.' }));
    }
    const monto = ajustarMontoCerrado(montoCrudo);
    const c = creditoDesdeMonto(monto);
    data = { fecha: fechaElegida || diaCaja, cuotas: c.cuotas, saldo: c.saldoCents, cuota: c.cuotaCents, monto };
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
  let condonacionInfo = null;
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
    // Condonar el crédito activo anterior dentro del mismo proceso
    // (Víctor, 2026-12-20): si en la venta nueva marcó «Condonar este
    // crédito al guardar la venta nueva» y la persona tiene otro
    // crédito activo en ESTA cartera, se condona completo (todo su
    // saldo) antes de crear el nuevo, en la misma transacción y con el
    // día de la caja, igual que la condonación normal.
    if (String(req.body.condonar_activo || '') === '1' && personaId) {
      const otro = creditosDePersona(personaId, 0)
        .find(cr => cr.activo && cr.portfolio_id === portfolio.id);
      if (otro) {
        const viejo = db.prepare('SELECT * FROM clients WHERE id = ?').get(otro.id);
        if (viejo && viejo.saldo_cents > 0) {
          const antes = aplicarCondonacionAlCliente(viejo, viejo.saldo_cents, diaCaja);
          db.prepare('INSERT INTO condonaciones (client_id, portfolio_id, day_key, amount_cents, descripcion, user_id, saldo_antes_cents, cuotas_antes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(viejo.id, portfolio.id, diaCaja, antes.saldoAntes, 'Condonada al dar la venta nueva', req.user.id, antes.saldoAntes, antes.cuotasAntes);
          db.prepare('DELETE FROM no_payments WHERE client_id = ? AND day_key = ?').run(viejo.id, diaCaja);
          condonacionInfo = { clientId: viejo.id, nombre: viejo.name, monto: antes.saldoAntes };
        }
      }
    }
    const infoAlta = db.prepare(`INSERT INTO clients (portfolio_id, name, phone, direccion, referencia_nombre, referencia_telefono, foto, persona_id, fecha_desembolso, cuotas_restantes, saldo_cents, cuota_cents, monto_otorgado_cents, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(portfolio.id, nombreAlta, telAlta, dirAlta, refNomAlta, refTelAlta, fotoAlta, personaId, data.fecha, data.cuotas, data.saldo, data.cuota, data.monto, diaCaja);
    nuevoClienteId = Number(infoAlta.lastInsertRowid);
    // Un crédito nuevo otorgado también es un desembolso: se registra en
    // disbursements para que cuente en «Desembolsado hoy», en el filtro
    // «Nuevos» de la lista y en el corte del día. Su day_key es la fecha
    // de registro elegida (la fecha de desembolso del crédito es
    // data.fecha). El modo «lista» no trae monto otorgado (es una carga
    // de datos, no un desembolso) y no genera registro.
    if (data.monto) {
      db.prepare(`INSERT INTO disbursements (client_id, portfolio_id, day_key, monto_cents, saldo_cents, cuota_cents, cuotas, fecha_desembolso, prev_cuota_cents, prev_saldo_cents, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, datetime('now'))`)
        .run(nuevoClienteId, portfolio.id, diaCaja, data.monto, data.saldo, data.cuota, data.cuotas, data.fecha);
    }
  });
  logActividad(req.user, esRenovacion ? 'Agregó un cliente (renovación)' : 'Agregó un cliente',
    `${nombreAlta} (${portfolio.name})${esRenovacion ? ' — enlazado a su registro anterior' : ''}${data.monto && data.fecha !== diaCaja ? ` — fecha de registro: ${fmtFechaCorta(data.fecha)} (asentada en la caja del ${fmtFechaCorta(diaCaja)})` : ''}`, { portfolioId: portfolio.id });
  // Aviso de dos créditos activos (Víctor, 2026-12-20): si la persona
  // quedó con OTRO crédito activo en la MISMA cartera, el mensaje de
  // éxito lo avisa corto; si marcó condonarlo en la misma venta, ya
  // quedó condonado y el mensaje lo confirma.
  let avisoDosCreditos = '';
  if (personaElegida && !condonacionInfo) {
    const otroActivo = creditosDePersona(personaElegida, nuevoClienteId)
      .find(cr => cr.activo && cr.portfolio_id === portfolio.id);
    if (otroActivo) {
      avisoDosCreditos = ` ⚠️ Ojo: ${nombreAlta} quedó con DOS créditos activos en ${portfolio.name}: el anterior aún debe ${fmtMoney(otroActivo.saldo)} (le restan ${otroActivo.restan} ${otroActivo.restan === 1 ? 'pago' : 'pagos'}).`;
    }
  }
  if (condonacionInfo) {
    logActividad(req.user, 'Condonó deuda', `${condonacionInfo.nombre}: ${fmtMoney(condonacionInfo.monto)} — al dar la venta nueva`, { portfolioId: portfolio.id, clientId: condonacionInfo.clientId });
  }
  res.redirect(back(`/cartera/${portfolio.id}`, { msg: (esRenovacion ? `Cliente agregado (renovación): ${nombreAlta}` : `Cliente agregado: ${nombreAlta}`) + (condonacionInfo ? ` Se condonó su crédito anterior (${fmtMoney(condonacionInfo.monto)}).` : '') + avisoDosCreditos }));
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
  // «Editar venta» desde Ventas (solo la cuenta maestra): únicamente los
  // datos de la venta — cuota, saldo, pagos y fecha de desembolso — sin
  // mostrar ni tocar la información del cliente (Víctor, 2026-12-04).
  if (req.query.modo === 'venta') {
    return res.send(layout(req, 'Editar venta', `
    <p><a href="/cartera/${c.portfolio_id}">← Volver a la cartera</a></p>
    <h1>Editar venta</h1>
    <p class="muted">Cliente: <b>${esc(c.name)}</b>. Aquí solo se corrigen los datos de la venta; la información del cliente no se toca.</p>
    <div class="card">
      <form method="post" action="/cliente/${c.id}/editar">
        ${csrfField(req)}
        <input type="hidden" name="modo" value="venta">
        <label>Cuota semanal $<input type="number" name="cuota" step="0.01" min="0" value="${(c.cuota_cents / 100).toFixed(2)}" required></label>
        <label>Saldo restante $<input type="number" name="saldo" step="0.01" min="0" value="${(c.saldo_cents / 100).toFixed(2)}" required></label>
        <label>Pagos por cobrar<input type="number" name="cuotas" step="0.00001" min="0" value="${c.cuotas_restantes}" required></label>
        <label>Fecha de desembolso<input type="date" name="fecha" value="${esc(c.fecha_desembolso)}" required></label>
        <button class="btn primary" type="submit">Guardar venta</button>
      </form>
    </div>`));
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
  // «Editar venta» (solo la cuenta maestra): actualiza únicamente la
  // cuota, el saldo, los pagos y la fecha de desembolso; la información
  // del cliente queda intacta (Víctor, 2026-12-04).
  if (req.body.modo === 'venta') {
    // El saldo SÍ puede ser $0 (corregir una venta ya liquidada), así que
    // aquí se acepta el cero; el parser general es solo para montos de
    // pago, que siempre son positivos.
    const parseMonto = (v) => {
      if (v === null || v === undefined) return null;
      const s = String(v).replace(/[$,\s]/g, '');
      if (s === '') return null;
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
    };
    const saldoV = parseMonto(req.body.saldo);
    const cuotaV = parseMonto(req.body.cuota);
    const cuotasV = Number(req.body.cuotas);
    if (saldoV === null || cuotaV === null || !Number.isFinite(cuotasV) || cuotasV < 0 || !req.body.fecha) {
      return res.redirect(`/cliente/${c.id}/editar?modo=venta&err=${encodeURIComponent('Revisa los datos de la venta.')}`);
    }
    db.prepare('UPDATE clients SET fecha_desembolso = ?, cuotas_restantes = ?, saldo_cents = ?, cuota_cents = ? WHERE id = ?')
      .run(req.body.fecha, cuotasV, saldoV, cuotaV, c.id);
    logActividad(req.user, 'Editó la venta', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
    return res.redirect(back(`/cartera/${c.portfolio_id}`, { msg: 'Venta actualizada.' }));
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
  const esVenta = req.body.origen === 'venta';
  logActividad(req.user, esVenta ? 'Eliminó una venta' : 'Eliminó un cliente', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
  const destino = req.body.volver === 'directorio' ? `/cartera/${c.portfolio_id}/directorio` : `/cartera/${c.portfolio_id}`;
  res.redirect(back(destino, { msg: esVenta ? 'Venta eliminada.' : 'Cliente eliminado.' }));
});

// ================= Editar venta (solo la cuenta maestra) =================
// Corrección directa de la VENTA desde la hoja del cliente en Ventas
// (Víctor, 2026-12-08): un formulario compacto como el de «Nueva
// Venta» — monto otorgado y fecha de desembolso, con su resumen en
// vivo — sin pasar por la ficha completa del cliente ni por la página
// aparte que antes corregía cuota y saldo a mano. El crédito se
// recalcula desde el monto (saldo = monto × 1.44, cuota = saldo ÷ 8)
// y los pagos y condonaciones ya registrados SE CONSERVAN aplicados:
// el saldo nuevo es el total nuevo menos lo ya pagado y condonado, y
// se valida que no quede negativo. El desembolso más reciente del
// crédito se actualiza con los mismos términos (su day_key no se
// toca: el egreso se queda en la caja donde se registró). Queda en
// bitácora como «Editó una venta», con el monto anterior y el nuevo.
app.post('/cliente/:id/editar-venta', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  const wantsJson = String(req.body.ajax || '') === '1' || String(req.headers.accept || '').includes('application/json');
  const fail = (msg) => wantsJson
    ? res.status(400).json({ ok: false, error: msg })
    : res.redirect(back(`/cartera/${c.portfolio_id}`, { err: msg }));
  const monto = ajustarMontoCerrado(parsePesosToCents(req.body.monto));
  if (!monto) return fail('Escribe el monto otorgado de la venta.');
  const disb = db.prepare('SELECT * FROM disbursements WHERE client_id = ? ORDER BY id DESC LIMIT 1').get(c.id);
  // Fecha única de la venta (Víctor, 2026-12-10): un solo campo,
  // «Fecha de registro», editable sin tope de caja (su único tope es
  // hoy): es la fecha de la venta y mueve el nacimiento del crédito.
  // El desembolso se queda asentado en la caja en que se registró
  // (su day_key no se toca).
  const fecha = String(req.body.fecha || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || addDaysKey(fecha, 0) !== fecha) return fail('La fecha de registro no es válida.');
  if (fecha > todayKey()) return fail('La fecha de registro no puede ser posterior a hoy.');
  const nc = creditoDesdeMonto(monto);
  const pagado = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS t FROM payments WHERE client_id = ?').get(c.id).t;
  const condonado = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS t FROM condonaciones WHERE client_id = ?').get(c.id).t;
  const nuevoSaldo = nc.saldoCents - pagado - condonado;
  if (nuevoSaldo < 0) {
    return fail(`El monto nuevo no alcanza: el total del crédito quedaría en ${fmtMoney(nc.saldoCents)}, pero ya se pagaron ${fmtMoney(pagado)}${condonado ? ` y se condonaron ${fmtMoney(condonado)}` : ''} de esta venta. Sube el monto o revisa la venta.`);
  }
  const nuevasCuotas = nuevoSaldo === 0 ? 0 : Math.round((nuevoSaldo / nc.cuotaCents) * 100) / 100;
  const totalAnterior = pagado + condonado + c.saldo_cents;
  const montoAnterior = c.monto_otorgado_cents != null ? c.monto_otorgado_cents : Math.round(totalAnterior / 1.44);
  db.tx(() => {
    // Si el saldo nuevo es $0, la venta queda terminada (con el día de
    // la caja abierta o el de hoy si no hay caja); si vuelve a tener
    // saldo, la venta revive (se le quita el término).
    let terminoDay = c.termino_day_key;
    let terminoMotivo = c.termino_motivo;
    if (nuevoSaldo > 0) { terminoDay = null; terminoMotivo = null; }
    else if (!terminoDay) { terminoDay = stats.diaDeTrabajo(c.portfolio_id) || todayKey(); }
    db.prepare('UPDATE clients SET monto_otorgado_cents = ?, fecha_desembolso = ?, saldo_cents = ?, cuota_cents = ?, cuotas_restantes = ?, termino_day_key = ?, termino_motivo = ? WHERE id = ?')
      .run(monto, fecha, nuevoSaldo, nc.cuotaCents, nuevasCuotas, terminoDay, terminoMotivo, c.id);
    if (disb) {
      db.prepare('UPDATE disbursements SET monto_cents = ?, saldo_cents = ?, cuota_cents = ?, cuotas = ?, fecha_desembolso = ? WHERE id = ?')
        .run(monto, nc.saldoCents, nc.cuotaCents, nc.cuotas, fecha, disb.id);
    }
  });
  logActividad(req.user, 'Editó una venta', `${c.name}: monto ${fmtMoney(montoAnterior)} → ${fmtMoney(monto)} (total ${fmtMoney(totalAnterior)} → ${fmtMoney(nc.saldoCents)}, cuota ${fmtMoney(nc.cuotaCents)})`, { portfolioId: c.portfolio_id, clientId: c.id });
  const msg = `Venta actualizada: ${c.name} — monto ${fmtMoney(monto)}, total ${fmtMoney(nc.saldoCents)}, cuota ${fmtMoney(nc.cuotaCents)}, saldo ${fmtMoney(nuevoSaldo)}.`;
  if (wantsJson) return respuestaTarjeta(req, res, c.id, c.portfolio_id, stats.diaDeTrabajo(c.portfolio_id) || todayKey(), msg);
  res.redirect(back(`/cartera/${c.portfolio_id}`, { msg }));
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
// Respuesta JSON para las acciones de la hoja del cliente hechas sin
// recargar la página (Víctor, 2026-12-06): al registrar o quitar un
// pago, una marca «No dio pago», un adelanto o una condonación desde
// Ventas, la página NO se recarga y el asesor se queda en el mismo
// lugar de la lista donde estaba trabajando (antes varias de estas
// acciones recargaban y lo devolvían hasta arriba). El cuerpo trae la
// tarjeta del cliente ya actualizada y los totales del día, igual que
// la respuesta del registro de pago.
function respuestaTarjeta(req, res, clientId, portfolioId, day, msg) {
  const portfolio = db.prepare('SELECT * FROM portfolios WHERE id = ?').get(portfolioId);
  const s = stats.statsCartera(portfolio, day);
  const cuadre = cuadreCaja(portfolio.id, day, s);
  const actualizado = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  return res.json({
    ok: true,
    msg,
    cardHtml: clienteCardHtml(req, actualizado, s),
    stats: {
      recaudado: s.recaudado, esperado: s.esperado, desembolsado: s.desembolsado,
      recaudadoEfectivo: s.recaudadoEfectivo, recaudadoTransferencia: s.recaudadoTransferencia,
      saldoCaja: cuadre.saldo, ingMan: cuadre.ingMan, egrMan: cuadre.egrMan,
      movimientosHtml: movManualesListaHtml(cuadre),
      ...(req.user.role === 'admin' ? { saldoPorRecaudar: s.saldoPorRecaudar } : {}),
      pctCobrado: s.pctCobrado, cerrado: s.cerrado,
      moraSaldoCents: s.moraSaldoCents, pctMoraSaldo: s.pctMoraSaldo, moraClientes: s.moraClientes,
    },
  });
}

app.post('/cliente/:id/condonar', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const wantsJson = String(req.body.ajax || '') === '1' || String(req.headers.accept || '').includes('application/json');
  // Condonar deuda: la cuenta maestra y los asesores con el permiso
  // individual (puedeCondonar; Junior lo tiene desde el 2026-12-04 para
  // cuadrar su caja). Sin el permiso, ni se ve la opción en la hoja ni
  // se puede usar la ruta directamente.
  if (!puedeCondonar(req.user)) return res.status(403).send(auth.forbiddenPage());
  // La condonación es un registro del día de trabajo: exige caja abierta
  // y queda con el day_key de la caja.
  const day = stats.diaDeTrabajo(c.portfolio_id);
  const destino = `/cartera/${c.portfolio_id}`;
  const fail = (msg) => wantsJson
    ? res.status(400).json({ ok: false, error: msg })
    : res.redirect(back(destino, { err: msg }));
  if (!day) return fail(MSJ_SIN_CAJA);
  if (c.termino_day_key) return fail('Este cliente ya terminó; no tiene deuda que condonar.');
  let amount = parsePesosToCents(req.body.monto);
  if (!amount || amount <= 0) return fail('Escribe el monto a condonar.');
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
  if (wantsJson) return respuestaTarjeta(req, res, c.id, c.portfolio_id, day, `Deuda condonada a ${c.name}: ${fmtMoney(amount)}.`);
  res.redirect(back(destino, { msg: `Deuda condonada a ${c.name}: ${fmtMoney(amount)}. Su saldo quedó en ${fmtMoney(saldoDespues)} (ese dinero no entró a la caja).` }));
});

// ================= Adelanto (Víctor, 2026-12-02) =================
// SOLO UNA MARCA DE CONTROL, sin dinero (corrección de Víctor del mismo
// día: «el adelanto es 0, no hay que poner ningún saldo porque el dinero
// ya está; solo es para llevar el control de que la persona no le toca
// pagar ese día»). Se usa cuando al desembolsar se le descuenta el
// primer pago (ese pago se registra normal) o cuando un día el cliente
// paga doble. Corrección final de Víctor (2026-12-02 13:59): «el que no
// paga es el del día que está abierto la caja, no el siguiente» — la
// marca cubre al cliente EL MISMO DÍA de la caja en que se registra:
// al guardarla, el cliente queda cubierto de inmediato para ese día
// («Pagado con adelanto»), su cuota sale de lo esperado del día y no
// cuenta como sin registrar ni como no pago. Al registrarla: no se
// captura monto ni forma de pago, el saldo y las cuotas NO se mueven,
// no entra a la caja ni a ningún total. La marca no se arrastra a días
// posteriores. Lo registran asesor y cuenta maestra, como los pagos, y
// viaja en la cola del modo sin conexión con sus reglas.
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
  const descripcion = String(req.body.descripcion || '').trim().slice(0, 200) || null;
  // Solo nace la marca del día: amount_cents queda en 0 y las columnas
  // estado/applied_day_key quedan con su valor por omisión (son de los
  // modelos anteriores y ya no se usan para nada). La cobertura es del
  // mismo day_key del registro: no hay aplicación posterior.
  const info = db.prepare('INSERT INTO adelantos (client_id, portfolio_id, day_key, amount_cents, metodo, descripcion, user_id, lat, lng) VALUES (?, ?, ?, 0, NULL, ?, ?, NULL, NULL)')
    .run(c.id, c.portfolio_id, day, descripcion, req.user.id);
  logActividad(req.user, 'Adelanto registrado', `${c.name}: no paga hoy`, { portfolioId: c.portfolio_id, clientId: c.id });
  const carteraAdelanto = db.prepare('SELECT name FROM portfolios WHERE id = ?').get(c.portfolio_id);
  push.avisarAdelanto({ portfolioId: c.portfolio_id, portfolioNombre: carteraAdelanto ? carteraAdelanto.name : 'Cartera', clienteNombre: c.name, usuarioQueRegistro: req.user }).catch(() => {});
  if (wantsJson) {
    const portfolio = db.prepare('SELECT * FROM portfolios WHERE id = ?').get(c.portfolio_id);
    const s = stats.statsCartera(portfolio, day);
    const cuadreAdelanto = cuadreCaja(portfolio.id, day, s);
    const actualizado = db.prepare('SELECT * FROM clients WHERE id = ?').get(c.id);
    return res.json({
      ok: true,
      adelantoId: Number(info.lastInsertRowid),
      msg: `¡Adelanto registrado! ${c.name}: no paga hoy`,
      cardHtml: clienteCardHtml(req, actualizado, s),
      stats: {
        recaudado: s.recaudado, esperado: s.esperado, desembolsado: s.desembolsado,
        recaudadoEfectivo: s.recaudadoEfectivo, recaudadoTransferencia: s.recaudadoTransferencia,
        saldoCaja: cuadreAdelanto.saldo, ingMan: cuadreAdelanto.ingMan, egrMan: cuadreAdelanto.egrMan,
        movimientosHtml: movManualesListaHtml(cuadreAdelanto),
        ...(req.user.role === 'admin' ? { saldoPorRecaudar: s.saldoPorRecaudar } : {}),
        pctCobrado: s.pctCobrado, cerrado: s.cerrado,
        moraSaldoCents: s.moraSaldoCents, pctMoraSaldo: s.pctMoraSaldo, moraClientes: s.moraClientes,
      },
    });
  }
  res.redirect(back(`/cartera/${c.portfolio_id}`, { msg: `Adelanto registrado: ${c.name} no paga hoy.` }));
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
    info = db.prepare('INSERT INTO payments (client_id, portfolio_id, day_key, amount_cents, applied, lat, lng, metodo, saldo_antes_cents, cuotas_antes, descripcion, user_id) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)')
      .run(c.id, c.portfolio_id, day, amount, coords.lat, coords.lng, metodo, antes.saldoAntes, antes.cuotasAntes, descripcion, req.user.id);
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
  const wantsJson = String(req.body.ajax || '') === '1' || String(req.headers.accept || '').includes('application/json');
  const fail = (msg) => wantsJson
    ? res.status(400).json({ ok: false, error: msg })
    : res.redirect(back(`/cartera/${p.portfolio_id}`, { err: msg }));
  if (p.saldo_antes_cents == null) {
    // Pago de antes de la aplicación inmediata (o del historial importado):
    // si ya se aplicó al cerrar su día no se puede quitar; si quedó
    // pendiente de su cierre, se quita sin tocar el saldo (nunca se aplicó).
    if (p.applied) return fail('Ese pago ya se aplicó al cerrar el día; no se puede quitar.');
    db.prepare('DELETE FROM payments WHERE id = ?').run(p.id);
    logActividad(req.user, 'Pago eliminado', `${nombreCli}: ${fmtMoney(p.amount_cents)}`, { portfolioId: p.portfolio_id, clientId: p.client_id, lat: p.lat, lng: p.lng });
    if (wantsJson) return respuestaTarjeta(req, res, p.client_id, p.portfolio_id, stats.diaDeTrabajo(p.portfolio_id) || p.day_key, 'Pago eliminado.');
    return res.redirect(back(`/cartera/${p.portfolio_id}`, { msg: 'Pago eliminado.' }));
  }
  // Pago nuevo: ya se aplicó al saldo en el momento del registro. Solo se
  // puede quitar mientras la caja de su día sigue abierta (el día de
  // trabajo de la cartera), revirtiendo su efecto.
  const day = stats.diaDeTrabajo(p.portfolio_id);
  if (!day || p.day_key !== day || stats.diaCerrado(p.portfolio_id, day)) {
    return fail('Ese pago ya quedó en una caja cerrada; no se puede quitar.');
  }
  // Los pagos se quitan del más reciente al más antiguo: si este cliente
  // tiene un pago posterior, primero hay que quitar ese.
  const posterior = db.prepare('SELECT 1 AS ok FROM payments WHERE client_id = ? AND id > ?').get(p.client_id, p.id);
  if (posterior) return fail('Este cliente tiene un pago más reciente; quita primero ese.');
  db.tx(() => {
    db.prepare('UPDATE clients SET saldo_cents = ?, cuotas_restantes = ?, termino_day_key = NULL, termino_motivo = NULL WHERE id = ?')
      .run(p.saldo_antes_cents, p.cuotas_antes, p.client_id);
    db.prepare('DELETE FROM payments WHERE id = ?').run(p.id);
  });
  logActividad(req.user, 'Pago eliminado', `${nombreCli}: ${fmtMoney(p.amount_cents)} (saldo revertido)`, { portfolioId: p.portfolio_id, clientId: p.client_id, lat: p.lat, lng: p.lng });
  if (wantsJson) return respuestaTarjeta(req, res, p.client_id, p.portfolio_id, day, 'Pago eliminado y saldo actualizado.');
  res.redirect(back(`/cartera/${p.portfolio_id}`, { msg: 'Pago eliminado y saldo actualizado.' }));
});

// Editar un pago ya registrado (Víctor, 2026-12-08): corregir el monto
// y el medio (efectivo/transferencia) SIN borrar el registro ni
// volverlo a capturar (quitarlo y re-capturarlo devolvía al asesor
// hasta arriba de la lista de la cartera). El registro conserva su
// hora, su GPS y a su autor; el saldo y las cuotas del cliente se
// recalculan exactos desde el saldo de ANTES del pago
// (saldo_antes_cents), así la corrección cuadra aunque el pago hubiera
// liquidado el crédito. Reglas: solo con la caja del día del pago
// abierta (la misma que para quitarlo); solo si es el último pago del
// cliente (con uno posterior o una condonación posterior, primero se
// corrige eso); el monto nuevo es mayor a $0 y no pasa del saldo actual
// más el monto del pago; y solo lo edita quien lo registró o la cuenta
// maestra (los pagos sin autor asentado, solo la maestra). Queda en
// bitácora como «Editó un pago», con el monto anterior y el nuevo. En
// Red Valor se edita el registro individual del pago. Desde el
// 2026-12-16 la pantalla que llega aquí es el MISMO menú de
// «Registrar pago» (sin la clase pay-form, para que jamás entre a la
// cola sin conexión de pagos nuevos): trae monto, metodo y
// descripcion, y lo capturado REEMPLAZA este pago.
app.post('/pago/:id/editar', auth.requireLogin, (req, res) => {
  const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.status(404).send('Pago no encontrado');
  if (!auth.canAccessPortfolio(req.user, p.portfolio_id)) return res.status(403).send(auth.forbiddenPage());
  const cli = db.prepare('SELECT * FROM clients WHERE id = ?').get(p.client_id);
  if (!cli) return res.status(404).send('Cliente no encontrado');
  const wantsJson = String(req.body.ajax || '') === '1' || String(req.headers.accept || '').includes('application/json');
  const fail = (msg) => wantsJson
    ? res.status(400).json({ ok: false, error: msg })
    : res.redirect(back(`/cartera/${p.portfolio_id}`, { err: msg }));
  const esAutor = p.user_id != null && p.user_id === req.user.id;
  if (req.user.role !== 'admin' && !esAutor) return fail('Solo quien registró este pago (o la cuenta maestra) puede editarlo.');
  const nuevoTotal = parsePesosToCents(req.body.monto);
  if (!nuevoTotal || nuevoTotal <= 0) return fail('Escribe el monto del pago (debe ser mayor a $0).');
  const nuevoMetodo = req.body.metodo === 'transferencia' ? 'transferencia' : 'efectivo';
  // La descripción también se puede corregir desde el mismo menú
  // (desde el 2026-12-16 la pantalla de edición es el menú normal de
  // pago); si el campo no llega (formulario anterior), se conserva la
  // del pago. Vacía a propósito la deja en NULL, como al registrar.
  const traeDesc = typeof req.body.descripcion === 'string';
  const nuevaDesc = traeDesc ? (req.body.descripcion.trim().slice(0, 200) || null) : null;
  const actualizarPago = () => {
    if (traeDesc) {
      db.prepare('UPDATE payments SET amount_cents = ?, metodo = ?, descripcion = ? WHERE id = ?')
        .run(nuevoTotal, nuevoMetodo, nuevaDesc, p.id);
    } else {
      db.prepare('UPDATE payments SET amount_cents = ?, metodo = ? WHERE id = ?')
        .run(nuevoTotal, nuevoMetodo, p.id);
    }
  };
  if (p.saldo_antes_cents == null) {
    // Pago del historial (su saldo nunca se aplicó desde la app): si ya
    // se aplicó al cerrar su día no se puede tocar; si sigue pendiente,
    // se corrige el renglón sin mover el saldo, igual que al quitarlo.
    if (p.applied) return fail('Ese pago ya se aplicó al cerrar el día; no se puede editar.');
    actualizarPago();
    logActividad(req.user, 'Editó un pago', `${cli.name}: ${fmtMoney(p.amount_cents)} → ${fmtMoney(nuevoTotal)}`, { portfolioId: p.portfolio_id, clientId: p.client_id, lat: p.lat, lng: p.lng });
    if (wantsJson) return respuestaTarjeta(req, res, p.client_id, p.portfolio_id, stats.diaDeTrabajo(p.portfolio_id) || p.day_key, `Pago editado: ${cli.name} ahora es de ${fmtMoney(nuevoTotal)}.`);
    return res.redirect(back(`/cartera/${p.portfolio_id}`, { msg: 'Pago editado.' }));
  }
  // Pago aplicado en el momento del registro: solo con la caja de su
  // día abierta (el día de trabajo de la cartera), como al quitarlo.
  const day = stats.diaDeTrabajo(p.portfolio_id);
  if (!day || p.day_key !== day || stats.diaCerrado(p.portfolio_id, day)) {
    return fail('Ese pago ya quedó en una caja cerrada; no se puede editar.');
  }
  const posterior = db.prepare('SELECT 1 AS ok FROM payments WHERE client_id = ? AND id > ?').get(p.client_id, p.id);
  if (posterior) return fail('Este cliente tiene un pago más reciente; edita primero ese.');
  const condPosterior = db.prepare('SELECT 1 AS ok FROM condonaciones WHERE client_id = ? AND day_key = ? AND created_at >= ?').get(p.client_id, p.day_key, p.created_at);
  if (condPosterior) return fail('Este cliente tiene una condonación registrada después de este pago; primero cancela esa condonación.');
  const tope = cli.saldo_cents + p.amount_cents;
  if (nuevoTotal > tope) return fail(`El monto no puede pasar de ${fmtMoney(tope)} (el saldo actual más este pago).`);
  const nuevoSaldo = Math.max(0, p.saldo_antes_cents - nuevoTotal);
  const nuevasCuotas = nuevoSaldo === 0 ? 0 : Math.round((nuevoSaldo / cli.cuota_cents) * 100) / 100;
  db.tx(() => {
    let terminoDay = cli.termino_day_key;
    let terminoMotivo = cli.termino_motivo;
    if (nuevoSaldo === 0) terminoDay = p.day_key;
    else if (terminoDay === p.day_key && terminoMotivo !== 'condonacion') { terminoDay = null; terminoMotivo = null; }
    db.prepare('UPDATE clients SET saldo_cents = ?, cuotas_restantes = ?, termino_day_key = ?, termino_motivo = ? WHERE id = ?')
      .run(nuevoSaldo, nuevasCuotas, terminoDay, terminoMotivo, cli.id);
    actualizarPago();
  });
  logActividad(req.user, 'Editó un pago', `${cli.name}: ${fmtMoney(p.amount_cents)} → ${fmtMoney(nuevoTotal)}`, { portfolioId: p.portfolio_id, clientId: p.client_id, lat: p.lat, lng: p.lng });
  if (wantsJson) return respuestaTarjeta(req, res, p.client_id, p.portfolio_id, day, `Pago editado: ${cli.name} ahora es de ${fmtMoney(nuevoTotal)} y su saldo quedó en ${fmtMoney(nuevoSaldo)}.`);
  res.redirect(back(`/cartera/${p.portfolio_id}`, { msg: `Pago editado: ${cli.name} ahora es de ${fmtMoney(nuevoTotal)}.` }));
});

// Quitar un adelanto (marca de control, sin dinero): como la marca no
// mueve saldos ni caja, quitarla es solo borrar el renglón. Ya no hay
// distinción pendiente/aplicado: la marca cubre el mismo día de su
// registro, así que solo se puede quitar ese día y mientras la caja de
// ese día siga abierta; al borrarla el cliente vuelve a contar como
// «sin registrar» de hoy, igual que al quitar una marca de no pago.
app.post('/adelanto/:id/quitar', auth.requireLogin, (req, res) => {
  const a = db.prepare('SELECT * FROM adelantos WHERE id = ?').get(Number(req.params.id));
  if (!a) return res.status(404).send('Adelanto no encontrado');
  if (!auth.canAccessPortfolio(req.user, a.portfolio_id)) return res.status(403).send(auth.forbiddenPage());
  const cliAd = db.prepare('SELECT name FROM clients WHERE id = ?').get(a.client_id);
  const nombreAd = cliAd ? cliAd.name : 'Cliente';
  const destino = `/cartera/${a.portfolio_id}`;
  const wantsJson = String(req.body.ajax || '') === '1' || String(req.headers.accept || '').includes('application/json');
  const fail = (msg) => wantsJson
    ? res.status(400).json({ ok: false, error: msg })
    : res.redirect(back(destino, { err: msg }));
  const day = stats.diaDeTrabajo(a.portfolio_id);
  if (!day || a.day_key !== day || stats.diaCerrado(a.portfolio_id, day)) {
    return fail('Ese adelanto ya quedó en una caja cerrada; no se puede quitar.');
  }
  db.prepare('DELETE FROM adelantos WHERE id = ?').run(a.id);
  logActividad(req.user, 'Quitó un adelanto', `${nombreAd}: vuelve a contar como sin registrar hoy`, { portfolioId: a.portfolio_id, clientId: a.client_id });
  if (wantsJson) return respuestaTarjeta(req, res, a.client_id, a.portfolio_id, day, 'Adelanto quitado: el cliente vuelve a contar como sin registrar hoy.');
  res.redirect(back(destino, { msg: 'Adelanto quitado: el cliente vuelve a contar como sin registrar hoy.' }));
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
  if (!puedeCondonar(req.user)) return res.status(403).send(auth.forbiddenPage());
  const volverEstado = req.body.volver === 'estado';
  const destino = volverEstado ? `/cliente/${cd.client_id}/estado` : `/cartera/${cd.portfolio_id}`;
  const wantsJson = String(req.body.ajax || '') === '1' || String(req.headers.accept || '').includes('application/json');
  const fail = (msg) => wantsJson
    ? res.status(400).json({ ok: false, error: msg })
    : res.redirect(back(destino, { err: msg }));
  const day = stats.diaDeTrabajo(cd.portfolio_id);
  if (!day || cd.day_key !== day || stats.diaCerrado(cd.portfolio_id, day)) {
    return fail('La caja de ese día ya está cerrada; ya no se puede cancelar la condonación.');
  }
  const cli = db.prepare('SELECT * FROM clients WHERE id = ?').get(cd.client_id);
  if (!cli) return res.status(404).send('Cliente no encontrado');
  // Las condonaciones se cancelan de la más reciente a la más antigua, y
  // tampoco puede haber un pago posterior a esta condonación (su saldo
  // de antes se calculó ya con la condonación aplicada): primero hay que
  // quitar lo posterior, igual que con los pagos.
  const posteriorCond = db.prepare('SELECT 1 AS ok FROM condonaciones WHERE client_id = ? AND id > ?').get(cd.client_id, cd.id);
  if (posteriorCond) return fail('Este cliente tiene una condonación más reciente; cancela primero esa.');
  const saldoTrasCond = cd.saldo_antes_cents != null ? Math.max(0, cd.saldo_antes_cents - cd.amount_cents) : null;
  const pagoPosterior = db.prepare(`SELECT 1 AS ok FROM payments WHERE client_id = ? AND day_key = ?
    AND (created_at > ? OR (created_at = ? AND saldo_antes_cents = ?))`)
    .get(cd.client_id, cd.day_key, cd.created_at, cd.created_at, saldoTrasCond);
  if (pagoPosterior) return fail('Este cliente tiene un pago registrado después de la condonación; quita primero ese pago.');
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
  if (wantsJson) return respuestaTarjeta(req, res, cd.client_id, cd.portfolio_id, day, `Condonación cancelada: ${cli.name} vuelve a deber ${fmtMoney(saldoRestaurado)}.`);
  res.redirect(back(destino, { msg: `Condonación cancelada: ${cli.name} vuelve a deber ${fmtMoney(saldoRestaurado)}.` }));
});

app.post('/cliente/:id/nopago', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const wantsJson = String(req.body.ajax || '') === '1' || String(req.headers.accept || '').includes('application/json');
  const fail = (msg) => wantsJson
    ? res.status(400).json({ ok: false, error: msg })
    : res.redirect(back(`/cartera/${c.portfolio_id}`, { err: msg }));
  // La marca va al día de trabajo (el de la caja abierta); sin caja no
  // se marca nada.
  const day = stats.diaDeTrabajo(c.portfolio_id);
  if (!day) return fail(MSJ_SIN_CAJA);
  // La marca «Desembolsó de nuevo» implica un crédito nuevo: solo la maestra.
  if (req.user.role !== 'admin' && req.body.reason === 'nuevo_desembolso') {
    return res.status(403).send(auth.forbiddenPage());
  }
  const reason = req.body.reason === 'nuevo_desembolso' ? 'nuevo_desembolso' : 'sin_pago';
  // Un cliente cubierto por adelanto hoy (su marca se registró hoy) no
  // puede contar como «No dio pago»: ese día no le tocaba pagar.
  if (reason === 'sin_pago') {
    const cubierto = db.prepare('SELECT 1 AS ok FROM adelantos WHERE client_id = ? AND day_key = ?').get(c.id, day);
    if (cubierto) return fail(`${c.name} está cubierto por adelanto hoy; no se puede marcar como no pago.`);
  }
  db.prepare(`INSERT INTO no_payments (client_id, portfolio_id, day_key, reason) VALUES (?, ?, ?, ?)
              ON CONFLICT(client_id, day_key) DO UPDATE SET reason = excluded.reason`)
    .run(c.id, c.portfolio_id, day, reason);
  logActividad(req.user, reason === 'sin_pago' ? 'Marcó «No dio pago»' : 'Marcó «Desembolsó de nuevo»', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
  if (wantsJson) return respuestaTarjeta(req, res, c.id, c.portfolio_id, day, `${c.name}: marcado como ${reason === 'sin_pago' ? 'No dio pago' : 'Desembolsó de nuevo'}.`);
  res.redirect(back(`/cartera/${c.portfolio_id}`, { msg: `${c.name}: marcado como ${reason === 'sin_pago' ? 'No dio pago' : 'Desembolsó de nuevo'}.` }));
});
app.post('/cliente/:id/quitar-nopago', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  const wantsJson = String(req.body.ajax || '') === '1' || String(req.headers.accept || '').includes('application/json');
  const fail = (msg) => wantsJson
    ? res.status(400).json({ ok: false, error: msg })
    : res.redirect(back(`/cartera/${c.portfolio_id}`, { err: msg }));
  const day = stats.diaDeTrabajo(c.portfolio_id);
  if (!day) return fail(MSJ_SIN_CAJA);
  db.prepare('DELETE FROM no_payments WHERE client_id = ? AND day_key = ?').run(c.id, day);
  logActividad(req.user, 'Quitó la marca', c.name, { portfolioId: c.portfolio_id, clientId: c.id });
  if (wantsJson) return respuestaTarjeta(req, res, c.id, c.portfolio_id, day, 'Marca quitada.');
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
    { title: 'Notificaciones activadas', body: 'Así te llegarán los avisos de Red Valor.', url: '/' }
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
          db.prepare('INSERT INTO payments (client_id, portfolio_id, day_key, amount_cents, applied, lat, lng, created_at, metodo, saldo_antes_cents, cuotas_antes, descripcion, user_id) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(c.id, c.portfolio_id, dayKey, amount, coords.lat, coords.lng, createdAt, metodoSync, antes.saldoAntes, antes.cuotasAntes, descripcionSync, req.user.id);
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
        // revisiones de arriba). Es solo una marca de control del día de
        // la caja (dayKey): cubre al cliente ese mismo día y no lleva
        // monto ni forma de pago (las operaciones guardadas por versiones
        // anteriores de la app pueden traerlos; se ignoran).
        if (c.termino_day_key) throw new Error('Este cliente ya terminó de pagar.');
        const createdAt = fecha.toISOString().slice(0, 19).replace('T', ' ');
        const descripcionSync = String(op.descripcion || '').trim().slice(0, 200) || null;
        db.tx(() => {
          db.prepare('INSERT INTO adelantos (client_id, portfolio_id, day_key, amount_cents, metodo, descripcion, user_id, lat, lng, created_at) VALUES (?, ?, ?, 0, NULL, ?, ?, NULL, NULL, ?)')
            .run(c.id, c.portfolio_id, dayKey, descripcionSync, req.user.id, createdAt);
          marcarAplicada();
        });
        logActividad(req.user, 'Adelanto registrado (sin conexión)', `${c.name}: no paga hoy`, { portfolioId: c.portfolio_id, clientId: c.id });
        const accAd = adelantosSync.get(c.portfolio_id) || { cantidad: 0 };
        accAd.cantidad++;
        adelantosSync.set(c.portfolio_id, accAd);
      } else if (op.tipo === 'sin_pago') {
        const pago = db.prepare('SELECT 1 FROM payments WHERE client_id = ? AND day_key = ?').get(c.id, dayKey);
        if (pago) throw new Error('Ese cliente ya tiene un pago ese día.');
        const cubiertoSync = db.prepare('SELECT 1 AS ok FROM adelantos WHERE client_id = ? AND day_key = ?').get(c.id, dayKey);
        if (cubiertoSync) throw new Error('Ese cliente está cubierto por adelanto ese día; no cuenta como no pago.');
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
    push.avisarAdelantosSincronizados({ portfolioId, portfolioNombre: pAd ? pAd.name : 'Cartera', cantidad: accAd.cantidad, usuario: req.user }).catch(() => {});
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
  const montoCrudo = parsePesosToCents(req.body.monto);
  if (!montoCrudo) return res.redirect(back(`/cartera/${c.portfolio_id}`, { err: 'Escribe el monto otorgado del nuevo crédito.' }));
  const monto = ajustarMontoCerrado(montoCrudo);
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

// (Ya no hay «aplicación» de adelantos al abrir la caja: la marca cubre
// el MISMO día en que se registra — ver la ruta del adelanto —, así que
// abrir o reabrir una caja no activa ni arrastra ninguna cobertura.)

// ================= Abrir la caja (solo cuenta maestra) =================
// La caja de una cartera la abre SOLO Víctor: crea el renglón en cajas
// con el day_key de hoy (America/Chihuahua) y queda en la bitácora como
// «Abrió la caja». Máximo una caja abierta por cartera: si ya hay una,
// se avisa y no se crea otra. Si la caja de hoy se cerró y se quiere
// seguir trabajando, «abrir» REABRE esa misma caja (se le quita el
// cierre y se retira el corte del día), para que el día quede otra vez
// abierto tal como estaba.
function destinoTrasCaja(req, destinoNormal) {
  const v = String((req.body && req.body.volver) || '');
  // Destinos internos permitidos tras abrir/cerrar caja: el panel de
  // carteras y, desde el 2026-12-20 (Víctor), el apartado de
  // Movimientos de la cartera, que trae sus propios botones de
  // abrir/cerrar para no tener que salirse al panel.
  return /^(\/resumen-carteras(\/\d+)?|\/cartera\/\d+\/movimientos)$/.test(v) ? v : destinoNormal;
}

app.post('/cartera/:id/abrir-caja', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  const destino = destinoTrasCaja(req, `/cartera/${portfolio.id}`);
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
    return res.redirect(back(destino, { msg: `Caja reabierta: ${portfolio.name} sigue trabajando el día ${fmtFechaCorta(hoy)}.` }));
  }
  db.prepare('INSERT INTO cajas (portfolio_id, day_key, opened_by) VALUES (?, ?, ?)').run(portfolio.id, hoy, req.user.id);
  logActividad(req.user, 'Abrió la caja', `${portfolio.name} · día ${hoy}`, { portfolioId: portfolio.id });
  res.redirect(back(destino, { msg: `Caja abierta: ${portfolio.name} · día ${fmtFechaCorta(hoy)}.` }));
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
  const destinoCierre = destinoTrasCaja(req, `/cartera/${portfolio.id}/corte?day=${day}`);
  res.redirect(back(destinoCierre, { msg: pendientes.length ? `Día cerrado: se aplicaron ${pendientes.length} pagos que estaban pendientes.` : 'Día cerrado.' }));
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
  // Los adelantos NO entran aquí: son marcas de control sin dinero (el
  // dinero de esos clientes entró como pago normal el día que se
  // registró), así que la caja solo suma pagos y movimientos manuales.
  const ingresos = s.recaudado + ingMan;
  const egresos = s.desembolsado + egrMan;
  return { manuales, ingMan, egrMan, ingresos, egresos, saldo: ingresos - egresos };
}
function diaCerradoDb(portfolioId, dayKey) {
  return !!db.prepare('SELECT 1 AS ok FROM day_closes WHERE portfolio_id = ? AND day_key = ?').get(portfolioId, dayKey);
}

// Selector «Cambiar de cartera» del apartado de Movimientos (Víctor,
// 2026-12-20): quien puede ver más de una cartera (la maestra, o un
// asesor con dos rutas como Junior) salta a los Movimientos de otra
// cartera sin salirse a buscarla. Es el mismo selector de Ventas, con
// los enlaces apuntando a Movimientos; con una sola cartera accesible
// no se muestra. En Crecimiento Futuro ya existía desde el 2026-12-17.
function selectorMovimientosHtml(req, portfolio) {
  const accesibles = auth.accessiblePortfolios(req.user);
  if (accesibles.length < 2) return '';
  const items = accesibles.map(p => p.id === portfolio.id
    ? `<span class=\"cartera-switch-item actual\"><span class=\"cs-check\">✓</span>${esc(p.name)}</span>`
    : `<a class=\"cartera-switch-item\" href=\"/cartera/${p.id}/movimientos\"><span class=\"cs-check\"></span>${esc(p.name)}</a>`).join('') + (req.user.role === 'admin' ? `<a class=\"cartera-switch-item\" href=\"/cartera-general\"><span class=\"cs-check\"></span>${ico('carteras')} Cartera general</a>` : '');
  return `
    <div class="cartera-switch der" id="cartera-switch">
      <button type="button" class="cartera-switch-btn" id="cartera-switch-btn" aria-haspopup="true" aria-expanded="false" aria-label="Cambiar de cartera"><span class="cartera-switch-nombre">${esc(portfolio.name)}</span><span class="cartera-switch-flecha">▾</span></button>
      <div class="cartera-switch-lista" id="cartera-switch-lista" hidden>
        ${items}
      </div>
    </div>
    <script>
    // Igual que en Ventas: el enlace vive en la propia página y no en
    // app.js (las páginas se sirven red-primero, siempre frescas, pero
    // app.js viaja en la caché del service worker y puede llegar viejo
    // junto con el HTML nuevo). Se enlaza ANTES que app.js y usa
    // stopImmediatePropagation para que el estado cambie una sola vez
    // por toque aunque otra versión también enlace el botón.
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
    </script>`;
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
  // Presentación (Víctor, 2026-12-08; ajuste 2026-12-10): hasta arriba
  // van, uno por uno, los movimientos que opera la cuenta maestra (los
  // desembolsos, los movimientos capturados a mano: ingresos, egresos,
  // ajustes y cuadres, y también los pagos que la maestra misma
  // registró, agrupados); los pagos de los asesores ya no se listan uno
  // por uno, se agrupan en una sola línea por quien los registró con
  // su total y su número de pagos («Pagos recibidos de {nombre}»). Es
  // solo la presentación: el cuadre (ingresos, egresos y saldo de la
  // caja) se calcula igual que siempre desde statsCartera y los
  // movimientos manuales, y el saldo corrido de cada renglón se
  // acumula en el orden mostrado hasta cerrar en el mismo balance.
  const itemsMaestra = [];
  // Los adelantos no aparecen en Movimientos: son marcas de control sin
  // dinero, no movimientos de caja.
  for (const d of s.desembolsos) itemsMaestra.push({ ts: d.created_at || '', tipo: 'egreso', desc: `Desembolso a ${d.client_name}`, detalle: d.prev_saldo_cents ? 'Desembolsó de nuevo' : 'Cliente nuevo', monto: d.monto_cents });
  for (const m of cuadre.manuales) itemsMaestra.push({ ts: m.created_at || '', tipo: m.tipo, desc: m.descripcion, detalle: `Registrado por ${m.username || '—'}`, monto: m.monto_cents, manualId: m.id, manualDesc: m.descripcion });
  itemsMaestra.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  // Pagos agrupados por autor (Víctor, 2026-12-10): una sola línea por
  // quien los registró, «Pagos recibidos de {nombre}», con su total y
  // su número de pagos — ya no se listan uno por uno. Los pagos que
  // registró la propia cuenta maestra van ARRIBA, en su sección, junto
  // a sus demás movimientos; los de los asesores quedan en su sección.
  // Los registros sin autor asentado (los de antes de que el pago
  // guardara quién lo capturó) se atribuyen al asesor de la cartera,
  // que es quien los cobra.
  const asesorCartera = db.prepare(`SELECT u.display_name FROM user_portfolios up JOIN users u ON u.id = up.user_id WHERE up.portfolio_id = ? AND u.role = 'asesor' ORDER BY u.id ASC LIMIT 1`).get(portfolio.id);
  const rolesUsuarios = new Map(db.prepare('SELECT id, role FROM users').all().map(u => [u.id, u.role]));
  const gruposPagos = new Map();
  for (const p of s.pagos) {
    const clave = p.user_id || 0;
    if (!gruposPagos.has(clave)) gruposPagos.set(clave, { nombre: p.autor_nombre || (asesorCartera ? asesorCartera.display_name : 'Asesor'), total: 0, n: 0, esMaestra: rolesUsuarios.get(clave) === 'admin' });
    const g = gruposPagos.get(clave);
    g.total += p.amount_cents; g.n += 1;
  }
  const itemGrupoPago = g => ({ ts: '', tipo: 'ingreso', desc: `Pagos recibidos de ${g.nombre}`, detalle: `${g.n} pago${g.n === 1 ? '' : 's'}`, monto: g.total });
  const itemsPagosMaestra = [...gruposPagos.values()].filter(g => g.esMaestra).map(itemGrupoPago);
  const itemsPagos = [...gruposPagos.values()].filter(g => !g.esMaestra).map(itemGrupoPago);
  const totalEventos = s.pagos.length + itemsMaestra.length;
  let acumulado = 0;
  const filaHtml = (it) => {
    acumulado += it.tipo === 'ingreso' ? it.monto : -it.monto;
    return `<div class="mov-card">
      <span class="mov-ico ${it.tipo}">${it.tipo === 'ingreso' ? '↑' : '↓'}</span>
      <div class="mov-info"><b>${esc(it.desc)}</b>
        <div class="mov-fecha">${ico('cobros')} ${it.ts ? esc(fmtFechaHora(it.ts)) : esc(fmtFechaCorta(day))}</div>
        <div class="mov-det">${esc(it.detalle)}</div></div>
      <div class="mov-lado">
        <div class="mov-monto ${it.tipo}">${it.tipo === 'ingreso' ? '+' : '−'} ${fmtMoney(it.monto)}</div>
        <div class="mov-saldo">Saldo: ${fmtMoney(acumulado)}</div>
        ${it.manualId && editable && req.user.role === 'admin' ? `<button type="button" class="btn small abrir-editar-mov" data-editar-mov="${it.manualId}">✏️ Editar</button><form method="post" action="/movimiento/${it.manualId}/editar" class="editar-mov-form" data-editar-mov="${it.manualId}" hidden>${csrfField(req)}<label>Monto $<input class="campo-input" type="number" name="monto" step="0.01" min="0" inputmode="decimal" value="${(it.monto / 100).toFixed(2)}" required></label><label>Descripción<input class="campo-input" type="text" name="descripcion" value="${esc(it.manualDesc || it.desc)}" maxlength="200" required></label><button class="btn small primary" type="submit">Guardar</button></form>` : ''}
        ${it.manualId && editable ? `<form method="post" action="/movimiento/${it.manualId}/eliminar" class="inline" onsubmit="return confirm('¿Quitar este movimiento?')">${csrfField(req)}<button class="btn small danger" type="submit">Quitar</button></form>` : ''}
      </div>
    </div>`;
  };
  const filasMaestra = itemsMaestra.map(filaHtml).join('') + itemsPagosMaestra.map(filaHtml).join('');
  const filasPagos = itemsPagos.map(filaHtml).join('');
  res.send(layout(req, 'Movimientos', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    ${selectorMovimientosHtml(req, portfolio)}
    <div class="card mov-head">
      <div class="mov-head-top">
        <span class="mov-wallet">${ico('maleta')}</span>
        <div class="mov-head-nombres"><div class="mov-consultando">CONSULTANDO</div><div class="mov-cartera">${esc(portfolio.name)}</div></div>
        <span class="mov-estado">${s.cerrado ? 'Día cerrado ✔' : (s.caja && s.caja.day_key === day) ? 'Día abierto' : 'Caja cerrada'} · ${esc(fmtFechaCorta(day))}</span>
      </div>
      <div class="mov-div"></div>
      <div class="mov-balance-label">BALANCE</div>
      <div class="mov-balance${cuadre.saldo < 0 ? ' neg' : ''}">${fmtMoney(cuadre.saldo)}</div>
      <div class="mov-count">${totalEventos} movimiento${totalEventos === 1 ? '' : 's'} · la caja abre en $0 cada día</div>
      <div class="mov-div"></div>
      <div class="mov-totales">
        <div class="mov-total ing"><span class="mov-arrow ing">↑</span><div><span>Ingresos</span><b>${fmtMoney(cuadre.ingresos)}</b><small>pagos ${fmtMoney(s.recaudado)}${cuadre.ingMan ? ` + otros ${fmtMoney(cuadre.ingMan)}` : ''}</small></div></div>
        <div class="mov-total egr"><span class="mov-arrow egr">↓</span><div><span>Egresos</span><b>${fmtMoney(cuadre.egresos)}</b><small>desembolsos ${fmtMoney(s.desembolsado)}${cuadre.egrMan ? ` + otros ${fmtMoney(cuadre.egrMan)}` : ''}</small></div></div>
      </div>
    </div>
    ${req.user.role === 'admin' ? `<div class="card">
      ${s.caja
        ? `<form method="post" action="/cartera/${portfolio.id}/cerrar-dia" onsubmit="return confirm('¿Cerrar la caja de ${esc(portfolio.name)}? Se genera el corte del día.')">${csrfField(req)}<input type="hidden" name="day" value="${s.caja.day_key}"><input type="hidden" name="volver" value="/cartera/${portfolio.id}/movimientos"><button class="btn danger big" type="submit" style="width:100%"><span class="dot dot-r"></span>Cerrar caja</button></form>
      <p class="muted" style="margin:6px 0 0">Caja abierta del ${esc(fmtFechaCorta(s.caja.day_key))}. Al cerrarla se genera el corte del día y ya no se registra nada hasta abrir otra caja.</p>`
        : `<form method="post" action="/cartera/${portfolio.id}/abrir-caja" onsubmit="return confirm('¿Abrir la caja de ${esc(portfolio.name)}?')">${csrfField(req)}<input type="hidden" name="volver" value="/cartera/${portfolio.id}/movimientos"><button class="btn primary big" type="submit" style="width:100%"><span class="dot dot-v"></span>Abrir caja</button></form>
      <p class="muted" style="margin:6px 0 0">Sin caja abierta: la cartera está en modo de consulta. La caja se abre con el día de hoy.</p>`}
    </div>` : ''}
    ${editable ? `<div class="card">
      <h3 class="rc-semana-tit">${ico('rayo')} Movimientos rápidos</h3>
      <div class="rc-fila"><span>Se recolectó en esta caja</span><b>${fmtMoney(s.recaudado)}</b></div>
      <div class="rc-fila"><span>Se desembolsó en esta caja</span><b>${fmtMoney(s.desembolsado)}</b></div>
      <p style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">
        <button type="button" class="btn mov-rapido" data-tipo="egreso" data-monto="${s.recaudado / 100}" data-desc="Entrega de lo recolectado" ${s.recaudado ? '' : 'disabled'}>${ico('flecha-abajo')} Egreso por lo recolectado</button>
        <button type="button" class="btn mov-rapido" data-tipo="ingreso" data-monto="${s.desembolsado / 100}" data-desc="Fondeo de lo desembolsado" ${s.desembolsado ? '' : 'disabled'}>${ico('grafica-subida')} Ingreso por lo desembolsado</button>
      </p>
      <p class="muted" style="margin:6px 0 0">El botón llena el formulario con esa cantidad ya puesta; revisas y tocas «Guardar movimiento».</p>
    </div>
    <script>
    // Movimientos rápidos de caja (Víctor, 2026-12-20): para hacer los
    // movimientos de la caja sin teclear cantidades, cada botón llena
    // el formulario con el total recolectado o el total desembolsado
    // de la caja abierta (su día abarca todos los días que la caja
    // lleve abierta, porque todo se registra con el día de la caja).
    // El script vive en la página por la caché del service worker.
    document.querySelectorAll('.mov-rapido').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var form = document.getElementById('mov-form');
        var overlay = document.getElementById('mov-overlay');
        if (!form || !overlay) return;
        var radio = form.querySelector('input[name="tipo"][value="' + btn.getAttribute('data-tipo') + '"]');
        if (radio) radio.checked = true;
        var monto = document.getElementById('mov-monto');
        if (monto) monto.value = btn.getAttribute('data-monto');
        var desc = document.getElementById('mov-desc');
        if (desc) desc.value = btn.getAttribute('data-desc');
        overlay.hidden = false;
        document.body.classList.add('sheet-open');
      });
    });
    </script>` : ''}
    <div class="mov-lista">
      ${totalEventos ? `${filasMaestra ? `<div class="mov-seccion">Movimientos de la cuenta maestra</div>${filasMaestra}` : ''}${filasPagos ? `<div class="mov-seccion">Pagos de los asesores</div>${filasPagos}` : ''}` : '<div class="card"><p class="muted">Sin movimientos todavía. La caja de hoy empieza en $0.</p></div>'}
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
            <label><input type="radio" name="tipo" value="egreso"> Egreso</label>
          </div>
          <div class="campo-ayuda">Ingreso: entra dinero a la caja. Egreso: sale dinero.</div>
        </div></div>
        <div class="campo-card"><div class="campo-ico">${ico('ventas')}</div><div class="campo-main">
          <div class="campo-label">Valor *</div>
          <input class="campo-input" id="mov-monto" type="number" name="monto" step="0.01" min="0" inputmode="decimal" required placeholder="0">
        </div></div>
        <div class="campo-card"><div class="campo-ico">${ico('bitacora')}</div><div class="campo-main">
          <div class="campo-label">Descripción *</div>
          <input class="campo-input" id="mov-desc" name="descripcion" required placeholder="Descripción del movimiento">
        </div></div>
        <div class="campo-card"><div class="campo-ico">${ico('maleta')}</div><div class="campo-main">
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

// Editar un movimiento manual (solo la cuenta maestra, Víctor,
// 2026-12-08): corregir el monto y la descripción de un ingreso, egreso
// o ajuste capturado a mano, sin quitarlo y volverlo a capturar. El
// saldo de la caja y el cuadre se recalculan solos con el monto nuevo
// (salen de la misma tabla). Solo movimientos de la caja abierta y
// mientras siga abierta, como al quitarlos; los pagos se corrigen con
// «Editar pago» y los desembolsos desde la venta, no aquí. Queda en
// bitácora como «Editó un movimiento», con el monto anterior y el nuevo.
app.post('/movimiento/:id/editar', auth.requireLogin, (req, res) => {
  const m = db.prepare('SELECT * FROM movimientos WHERE id = ?').get(req.params.id);
  if (!m) return res.redirect(back('/', { err: 'Movimiento no encontrado.' }));
  const portfolio = getPortfolio(req, res, m.portfolio_id);
  if (!portfolio) return;
  if (req.user.role !== 'admin') return res.status(403).send(auth.forbiddenPage());
  const destino = `/cartera/${portfolio.id}/movimientos`;
  if (m.day_key !== stats.diaDeTrabajo(portfolio.id) || diaCerradoDb(portfolio.id, m.day_key)) {
    return res.redirect(back(destino, { err: 'Solo se pueden editar movimientos del día de la caja abierta, mientras siga abierta.' }));
  }
  const monto = parsePesosToCents(req.body.monto);
  const descripcion = String(req.body.descripcion || '').trim();
  if (!monto) return res.redirect(back(destino, { err: 'Escribe el monto del movimiento.' }));
  if (!descripcion) return res.redirect(back(destino, { err: 'Escribe la descripción: qué ingreso o egreso es.' }));
  db.prepare('UPDATE movimientos SET monto_cents = ?, descripcion = ? WHERE id = ?').run(monto, descripcion, m.id);
  logActividad(req.user, 'Editó un movimiento', `«${m.descripcion}» ${fmtMoney(m.monto_cents)} → «${descripcion}» ${fmtMoney(monto)} (${portfolio.name})`, { portfolioId: portfolio.id });
  res.redirect(back(destino, { msg: 'Movimiento actualizado.' }));
});

// ================= Corte del día (panel) =================
function listaNombres(items, render) {
  if (!items.length) return '<p class="muted">Ninguno.</p>';
  return '<ul class="plain-list">' + items.map(render).join('') + '</ul>';
}

// ===== Secciones del Corte y el Resumen del día (Víctor, 2026-12-03) =====
// Rediseño SOLO de presentación: cada apartado es una tarjeta limpia con
// encabezado (título, conteo y total a la derecha), renglones con el
// nombre en semibold, la línea de detalle en gris debajo y el monto
// alineado a la derecha sin partirse, y banda de pie con los desgloses.
// Los datos, cifras, enlaces y notas son EXACTAMENTE los mismos que
// salían con las listas de viñetas; solo cambia cómo se ven.
function secRow(nombre, detalle, monto, montoCls) {
  return `<div class="sec-row"><div class="sec-main"><div class="sec-nombre">${nombre}</div>${detalle ? `<div class="sec-det">${detalle}</div>` : ''}</div>${monto ? `<div class="sec-monto${montoCls ? ' ' + montoCls : ''}">${monto}</div>` : ''}</div>`;
}
function secLista(items, render) {
  if (!items.length) return '<p class="sec-vacio">Ninguno.</p>';
  return items.map(render).join('');
}
function secCard(titulo, conteo, cuerpo, opts = {}) {
  return `<div class="card sec-card${opts.cls ? ' ' + opts.cls : ''}">
    <div class="sec-head"><h2${opts.tituloCls ? ` class="${opts.tituloCls}"` : ''}>${titulo}${conteo !== null && conteo !== undefined ? ` <span class="sec-count">${conteo}</span>` : ''}</h2>${opts.total ? `<div class="sec-head-total"><span>${opts.totalLabel}</span><b>${opts.total}</b></div>` : ''}</div>
    ${cuerpo}
    ${opts.pie || ''}
    ${opts.nota ? `<p class="sec-nota">${opts.nota}</p>` : ''}
  </div>`;
}
// Detalle de un pago en las secciones: método · hora · «Ver ubicación»
// y la nota 📝 si trae descripción. Es la misma información que antes
// salía revuelta en la misma línea del nombre y el monto.
function pagoDetalleHtml(p) {
  // Víctor (2026-12-17): en el Corte y en el Resumen del día cada pago
  // muestra también la CUOTA del cliente, para comparar de un vistazo lo
  // que abonó contra lo que le tocaba y detectar si dio de menos.
  const partes = [];
  if (p.client_cuota != null) partes.push(`Cuota ${fmtMoney(p.client_cuota)}`);
  partes.push(metodoPagoLabel(p.metodo));
  const hora = fmtHora(p.created_at);
  if (hora) partes.push(hora);
  let det = esc(partes.join(' · '));
  if (p.lat) det += ` · <a target="_blank" rel="noopener" href="${mapaLink(p.lat, p.lng)}">Ver ubicación</a>`;
  if (p.descripcion) det += `<div class="pago-desc">${ico('bitacora')} ${esc(p.descripcion)}</div>`;
  return det;
}
const secPagoRow = p => secRow(esc(p.client_name), pagoDetalleHtml(p), fmtMoney(p.amount_cents), 'ok');
const secMarcaRow = m => secRow(esc(m.client_name), m.reason === 'sin_pago' ? '<span class="txt-bad">No dio pago</span>' : 'Desembolsó de nuevo');
const secCondRow = cd => secRow(esc(cd.client_name), [cd.user_name ? `por ${esc(cd.user_name)}` : '', cd.descripcion ? esc(cd.descripcion) : ''].filter(Boolean).join(' · '), fmtMoney(cd.amount_cents), 'cond');
const secAdelRow = a => secRow(esc(a.client_name), `cubierto por adelanto (hoy no paga)${a.descripcion ? ` · ${esc(a.descripcion)}` : ''}`);
app.get('/cartera/:id/corte', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = diaVista(req, portfolio.id);
  const s = stats.statsCartera(portfolio, day);
  const cuadre = cuadreCaja(portfolio.id, day, s);
  req.drawerData = { portfolio, s };
  res.send(layout(req, 'Corte del día', `
    ${pageHero(`Corte del día — ${esc(portfolio.name)}`, `${esc(fmtFechaLarga(day))} · ${s.cerrado ? 'Día cerrado ✔' : 'Día abierto'}`)}
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <p class="muted"><span class="dot dot-v"></span>Apertura: <b>${s.apertura ? `${esc(fmtFechaHora(s.apertura.opened_at))}${s.apertura.usuario ? ` · ${esc(s.apertura.usuario)}` : ''}` : 'sin registro'}</b> · <span class="dot dot-r"></span>Cierre: <b>${s.cierre ? `${esc(fmtFechaHora(s.cierre.closed_at))}${s.cierre.usuario ? ` · ${esc(s.cierre.usuario)}` : ''}` : 'sin cierre'}</b></p>
    <div class="actions-row">
      <a class="btn primary" href="/cartera/${portfolio.id}/corte.pdf?day=${day}">Descargar PDF de corte</a>
      <button class="btn" type="button" data-share-pdf="/cartera/${portfolio.id}/corte.pdf?day=${day}" data-share-title="Corte del día — ${esc(portfolio.name)}">Enviar PDF de corte por WhatsApp</button>
      ${s.desembolsos.length ? `<a class="btn" href="/cartera/${portfolio.id}/desembolsos.pdf?day=${day}">Descargar PDF de desembolsos</a>
      <button class="btn" type="button" data-share-pdf="/cartera/${portfolio.id}/desembolsos.pdf?day=${day}" data-share-title="Desembolsos — ${esc(portfolio.name)}">Enviar PDF de desembolsos por WhatsApp</button>` : ''}
    </div>
    ${s.cerrado ? `<div class="celebra" data-celebrar>${ico('check-circulo')} <b>¡Día cerrado!</b> Buen trabajo: los pagos de hoy ya se aplicaron a los saldos.</div>` : ''}
    <div class="card corte-hero"><img class="marca-agua" src="/logo-rv-marca-agua.png" alt="">
      <span class="ch-label">SE COBRÓ</span>
      <div class="ch-monto">${fmtMoney(s.recaudado)}</div>
      <div class="ch-grid">
        ${req.user.role === 'admin' ? `<div class="ch-cell"><span>Capital</span><b>${fmtMoney(s.capitalCobrado)}</b></div><div class="ch-cell"><span>Interés</span><b>${fmtMoney(s.interesCobrado)}</b></div><div class="ch-cell"><span>Desembolsado</span><b>${fmtMoney(s.desembolsado)}</b></div><div class="ch-cell"><span>En caja</span><b>${fmtMoney(cuadre.saldo)}</b></div>` : `<div class="ch-cell"><span>En efectivo</span><b>${fmtMoney(s.recaudadoEfectivo)}</b></div><div class="ch-cell"><span>Por transferencia</span><b>${fmtMoney(s.recaudadoTransferencia)}</b></div>`}
      </div>
    </div>
    <div class="card sec-card">
      <div class="sec-head"><h2>Resumen del corte</h2></div>
      <div class="drow"><span>Se esperaba cobrar</span><b>${fmtMoney(s.esperadoBruto)}</b></div>
      <div class="drow"><span>No dieron pago</span><b>−${fmtMoney(s.moraCents)}</b></div>
      <div class="drow"><span>Cuentas condonadas</span><b>−${fmtMoney(s.ajusteCondonaciones)}</b></div>
      <div class="drow"><span>Adelantos (ya pagados antes)</span><b>−${fmtMoney(s.adelantosCents)}</b></div>
      ${s.sinRegistrarCents ? `<div class="drow"><span>Falta por registrar</span><b>−${fmtMoney(s.sinRegistrarCents)}</b></div>` : ''}
      <div class="sec-saldo"><span>Se cobró</span><b>${fmtMoney(s.recaudado)}</b></div>
      ${req.user.role === 'admin' ? `<div class="drow"><span>— de capital</span><b>${fmtMoney(s.capitalCobrado)}</b></div>
      <div class="drow"><span>— de interés</span><b>${fmtMoney(s.interesCobrado)}</b></div>` : ''}
      <p class="sec-nota">Lo que se esperaba cobrar hoy, lo que no entró y lo que sí se cobró${req.user.role === 'admin' ? ', con su reparto en capital e interés' : ''}.</p>
    </div>
    ${secCard('Pagos recibidos', s.pagos.length, secLista(s.pagos, secPagoRow), {
      total: fmtMoney(s.recaudado), totalLabel: 'Total recaudado',
      pie: `<div class="sec-pie">
        <div class="sec-pie-row"><span>${ico('ventas')} En efectivo</span><b>${fmtMoney(s.recaudadoEfectivo)}</b></div>
        <div class="sec-pie-row"><span>${ico('banco')} Por transferencia</span><b>${fmtMoney(s.recaudadoTransferencia)}</b></div>
        <div class="sec-pie-row fuerte"><span>Efectivo en mano (efectivo − desembolsos)</span><b>${fmtMoney(s.recaudadoEfectivo - s.desembolsado)}</b></div>
      </div>`
    })}
    ${s.condonaciones.length ? secCard('Condonaciones', s.condonaciones.length, secLista(s.condonaciones, secCondRow), {
      total: fmtMoney(s.condonadoCents), totalLabel: 'Total condonado',
      nota: 'No es dinero en caja: no suma a lo recaudado ni al saldo de caja. La condonación solo baja la deuda del cliente; ese dinero nunca entró.'
    }) : ''}
    ${s.adelantos.length ? secCard('Adelantos', s.adelantos.length, secLista(s.adelantos, secAdelRow), {
      cls: 'adelantos-card', tituloCls: 'adelanto-titulo',
      nota: 'Sin dinero: el pago ya se registró antes; es solo el control de que hoy no le toca pagar.'
    }) : ''}
    ${secCard('No dieron pago', s.marcas.length, secLista(s.marcas, secMarcaRow))}
    ${secCard('Desembolsos', s.desembolsos.length, secLista(s.desembolsos, d => secRow(esc(d.client_name), `Nuevo saldo ${fmtMoney(d.saldo_cents)} · ${fmtCuotas(d.cuotas)} pagos de ${fmtMoney(d.cuota_cents)} · ${fmtFechaCorta(d.fecha_desembolso)}`, fmtMoney(d.monto_cents), 'navy')), {
      total: fmtMoney(s.desembolsado), totalLabel: 'Total desembolsado'
    })}
    ${req.user.role === 'admin' ? `<div class="card sec-card">
      <div class="sec-head"><h2>Cuadre de caja</h2></div>
      <div class="drow ok"><span>Pagos</span><b>${fmtMoney(s.recaudado)}</b></div>
      ${cuadre.ingMan ? `<div class="drow ok"><span>Otros ingresos</span><b>${fmtMoney(cuadre.ingMan)}</b></div>` : ''}
      <div class="drow subtotal"><span>Total ingresos</span><b>${fmtMoney(cuadre.ingresos)}</b></div>
      <div class="drow out"><span>Desembolsos</span><b>${fmtMoney(s.desembolsado)}</b></div>
      ${cuadre.egrMan ? `<div class="drow out"><span>Otros egresos</span><b>${fmtMoney(cuadre.egrMan)}</b></div>` : ''}
      <div class="drow subtotal"><span>Total egresos</span><b>${fmtMoney(cuadre.egresos)}</b></div>
      <div class="sec-saldo${cuadre.saldo < 0 ? ' neg' : ''}"><span>Saldo de caja del día</span><b>${fmtMoney(cuadre.saldo)}</b></div>
      <p class="sec-nota">Al cerrar el día, la caja queda en $0 y el siguiente día de corte abre en $0. El detalle, movimiento por movimiento, está en <a href="/cartera/${portfolio.id}/movimientos?day=${day}">Movimientos</a>.</p>
    </div>` : ''}
    ${secCard('Sin registrar', s.sinRegistrar.length, secLista(s.sinRegistrar, c => secRow(esc(c.name))))}
    ${secCard('Terminaron de pagar hoy', s.terminadosHoy.length, secLista(s.terminadosHoy, c => secRow(esc(c.name), c.termino_motivo === 'condonacion' ? '(deuda condonada)' : '')))}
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
// ================= Por terminar (aviso de renovación) =================
// Apartado para el asesor: los clientes de la cartera a los que les
// quedan 2 pagos o menos, para recordarles que su crédito está por
// terminar y preguntarles si desean renovar (Víctor, 2026-12-04).
app.get('/cartera/:id/por-terminar', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = stats.diaDeTrabajo(portfolio.id) || todayKey();
  req.drawerData = { portfolio, s: stats.statsCartera(portfolio, day) };
  const lista = clientesPorTerminar(portfolio.id);
  const filas = lista.map(c => {
    const n = fmtCuotas(c.cuotas_restantes);
    const uno = Number(c.cuotas_restantes) === 1;
    const wa = waMensajeRenovacionLink(c);
    const fechaTermino = sumarDiasKey(day, Math.ceil(Number(c.cuotas_restantes)) * 7);
    return `<div class="card pt-row">
      <div class="pt-avatar">${esc(inicialesNombre(c.name))}</div>
      <div class="pt-info">
        <b>${esc(c.name)}</b>
        <div class="muted">Saldo ${fmtMoney(c.saldo_cents)} · Cuota ${fmtMoney(c.cuota_cents)} · Termina aprox. el ${esc(fmtFechaCorta(fechaTermino))}</div>
      </div>
      <span class="pt-badge">Le falta${uno ? '' : 'n'} ${n} pago${uno ? '' : 's'}</span>
      ${wa ? `<a class="btn pt-wa" href="${wa}" target="_blank" rel="noopener">${ico('chat')} Preguntar por WhatsApp</a>` : '<span class="muted">Sin teléfono registrado</span>'}
    </div>`;
  }).join('');
  res.send(layout(req, 'Por terminar', `
    <p><a href="/cartera/${portfolio.id}">← Volver a Ventas</a></p>
    <h1>${ico('campana')} Por terminar — ${esc(portfolio.name)}</h1>
    <p class="muted">Clientes a los que les quedan <b>2 pagos o menos</b>: su crédito está por terminar. Recuérdales y pregúntales si desean <b>renovar</b>, para que no se les pase.</p>
    ${lista.length ? filas : '<div class="card"><p class="muted">Ningún cliente está por terminar su crédito en esta cartera. Aquí aparecen en cuanto les queden 2 pagos o menos.</p></div>'}
  `));
});

// ================= Terminados (créditos ya cerrados) =================
// Apartado en las opciones de la cartera (Víctor, 2026-12-17): los
// clientes que ya terminaron sus créditos, ordenados por nombre y con
// buscador. Cada persona muestra sus créditos terminados con las fechas
// (desembolso y término, y si fue liquidado o condonado); al tocar un
// crédito se abre su estado de cuenta con todo el detalle.
app.get('/cartera/:id/terminados', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = stats.diaDeTrabajo(portfolio.id) || todayKey();
  req.drawerData = { portfolio, s: stats.statsCartera(portfolio, day) };
  const terminados = stats.clientesTerminados(portfolio.id);
  // Monto otorgado de cada crédito: el guardado; si un crédito viejo no
  // lo trae, se deriva del total real (pagado + condonado + saldo) ÷ 1.44,
  // igual que en la hoja de venta.
  const pagadoPor = {}, condPor = {};
  if (terminados.length) {
    const ph = terminados.map(() => '?').join(',');
    const ids = terminados.map(c => c.id);
    for (const r of db.prepare(`SELECT client_id, SUM(amount_cents) AS t FROM payments WHERE client_id IN (${ph}) GROUP BY client_id`).all(...ids)) pagadoPor[r.client_id] = r.t;
    for (const r of db.prepare(`SELECT client_id, SUM(amount_cents) AS t FROM condonaciones WHERE client_id IN (${ph}) GROUP BY client_id`).all(...ids)) condPor[r.client_id] = r.t;
  }
  const montoDe = c => (c.monto_otorgado_cents > 0 ? c.monto_otorgado_cents : Math.round(((pagadoPor[c.id] || 0) + (condPor[c.id] || 0) + (c.saldo_cents || 0)) / 1.44));
  // Agrupar por persona: quien renovó varias veces tiene varios créditos
  // terminados y se muestran juntos bajo su nombre.
  const personas = new Map();
  for (const c of terminados) {
    const clave = c.persona_id ? `p${c.persona_id}` : `n${normalizarTexto(c.name)}`;
    if (!personas.has(clave)) personas.set(clave, { name: c.name, creditos: [] });
    personas.get(clave).creditos.push(c);
  }
  const lista = [...personas.values()].sort((a, b) => (normalizarTexto(a.name) < normalizarTexto(b.name) ? -1 : 1));
  const filas = lista.map(p => {
    const creditos = p.creditos.map(c => `<a class="term-cred" href="/cliente/${c.id}/estado">
        <span class="term-cred-main">Crédito de ${fmtMoney(montoDe(c))} · Cuota ${fmtMoney(c.cuota_cents)}</span>
        <span class="term-cred-det">Desembolsó el ${esc(fmtFechaCorta(c.fecha_desembolso))} · Terminó el ${esc(fmtFechaCorta(c.termino_day_key))} · ${c.termino_motivo === 'condonacion' ? `${ico('corazon')} Condonado` : '✓ Liquidado'}</span>
      </a>`).join('');
    return `<div class="cli-row" data-dir-row data-name="${esc(p.name)}" data-estado="terminado">
      <div class="cli-ava" style="background:${colorAvatar(p.creditos[0])}">${esc(inicialesNombre(p.name))}</div>
      <div class="cli-info">
        <span class="cli-nombre">${esc(p.name)}</span>
        <div class="term-creditos">${creditos}</div>
      </div>
      <div class="cli-side"><span class="cli-chip fin">${p.creditos.length} crédito${p.creditos.length === 1 ? '' : 's'} terminado${p.creditos.length === 1 ? '' : 's'}</span></div>
    </div>`;
  }).join('');
  res.send(layout(req, 'Terminados', `
    <p><a href="/cartera/${portfolio.id}">← Volver a Ventas</a></p>
    <h1>${ico('check-circulo')} Terminados — ${esc(portfolio.name)}</h1>
    <p class="muted">Clientes que ya terminaron sus créditos en esta cartera, por nombre. Toca un crédito para ver su estado de cuenta con el detalle y las fechas.</p>
    <div class="cc-search">
      <input type="search" id="buscar-directorio" placeholder="Buscar cliente..." autocomplete="off">
    </div>
    ${terminados.length ? `<div class="dir-lista" id="lista-directorio">${filas}</div>
    <p class="muted" id="dir-sin-resultados" hidden>Ningún cliente coincide con la búsqueda.</p>` : '<div class="card"><p class="muted">Todavía ningún cliente ha terminado su crédito en esta cartera.</p></div>'}
  `));
});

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
// Guardar el número de WhatsApp de un cliente desde el botón de
// WhatsApp (Víctor, 2026-12-28): solo actualiza el teléfono.
app.post('/cliente/:id/telefono', auth.requireLogin, (req, res) => {
  const c = getClient(req, res, req.params.id);
  if (!c) return;
  let digitos = String((req.body && req.body.telefono) || '').replace(/\D/g, '');
  if (digitos.length === 12 && digitos.startsWith('52')) digitos = digitos.slice(2);
  if (digitos.length !== 10) return res.status(400).json({ ok: false, error: 'El número debe tener 10 dígitos.' });
  db.prepare('UPDATE clients SET phone = ? WHERE id = ?').run(digitos, c.id);
  res.json({ ok: true, telefono: digitos });
});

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
        ? `<span class="cli-chip cond">${ico('corazon')} Condonado</span>`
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
    if (c.phone) extras.push(`${ico('telefono')} ${esc(c.phone)}`);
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
          ${waMsg ? `<a class="cli-btn" target="_blank" rel="noopener" href="${waMsg}" title="Enviar mensaje por WhatsApp" aria-label="Enviar mensaje por WhatsApp a ${esc(c.name)}">${ico('chat')}</a>` : `<a class="cli-btn sin-num" ${waCaptureAttrs(c)} title="Sin número registrado: toca para escribirlo y enviarle WhatsApp" aria-label="Enviar WhatsApp a ${esc(c.name)} (sin número registrado)">${ico('chat')}</a>`}
          ${wa ? `<a class="cli-btn" target="_blank" rel="noopener" href="${wa}" title="Abrir WhatsApp" aria-label="Abrir WhatsApp de ${esc(c.name)}">${ico('telefono')}</a>` : ''}
          <a class="cli-btn" href="/cliente/${c.id}/editar?volver=directorio" title="Editar" aria-label="Editar a ${esc(c.name)}">✏️</a>
        </div>
      </div>
    </div>` };
  });
  const filasPersonas = personasSinCredito.map(p => {
    const urlEditar = `/persona/${p.id}/editar?cartera=${portfolio.id}`;
    const extras = [];
    if (p.phone) extras.push(`${ico('telefono')} ${esc(p.phone)}`);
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
  L.push(`ADELANTOS (${s.adelantos.length}):`);
  for (const a of s.adelantos) L.push(`- ${a.client_name}: cubierto por adelanto (hoy no paga)`);
  if (s.adelantos.length) L.push('(Sin dinero: el pago ya se registró antes; es solo el control de que hoy no le toca pagar)');
  const cuadre = cuadreCaja(portfolio.id, day, s);
  L.push('');
  L.push('CUADRE DE CAJA:');
  L.push(`Ingresos: ${fmtMoney(cuadre.ingresos)}`);
  L.push(`Egresos: ${fmtMoney(cuadre.egresos)}`);
  L.push(`Saldo de caja: ${fmtMoney(cuadre.saldo)}`);
  return L.join('\n');
}
// ---------- Ruta en mapa: RETIRADA (Víctor, 2026-12-04) ----------
// La opción «Ruta en mapa» se quitó de las opciones de la cartera
// «porque no se ocupa» (igual que en Crecimiento Futuro): ya no aparece
// en el menú lateral ni en ninguna pantalla. La ruta queda como un
// simple regreso a la cartera, para que cualquier enlace guardado
// aterrice en Ventas en vez de romperse. Las ubicaciones de cada
// cliente («Ver ubicación») siguen como estaban.
app.get('/cartera/:id/mapa', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  res.redirect(`/cartera/${portfolio.id}`);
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
    ${rows.length ? `<div class="card tabla-card"><div class="tabla-wrap"><table class="tabla">
      <thead><tr><th>Hora</th><th>Asesor</th><th>Acción</th><th>Detalle</th><th>Ubicación</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${fmtHora(r.ts)}</td>
        <td>${esc(r.username || '')}${r.portfolio_id ? `<br><span class="muted">${esc(nombreCartera(r.portfolio_id))}</span>` : ''}</td>
        <td>${esc(r.accion)}</td>
        <td>${esc(r.detalle || '')}</td>
        <td>${r.lat ? `<a target="_blank" rel="noopener" href="${mapaLink(r.lat, r.lng)}">Ver</a>` : '<span class="muted">—</span>'}</td>
      </tr>`).join('')}</tbody></table></div></div>` : '<div class="card"><p class="muted">Sin actividad registrada con esos filtros.</p></div>'}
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
    <div class="actions-row">
      <a class="btn primary" href="/cartera/${portfolio.id}/resumen.pdf?day=${day}">Descargar PDF</a>
      <button class="btn" type="button" data-share-pdf="/cartera/${portfolio.id}/resumen.pdf?day=${day}" data-share-title="Resumen del día — ${esc(portfolio.name)}">Enviar PDF por WhatsApp</button>
      <a class="btn" target="_blank" rel="noopener" href="${waLink('', resumenTexto(portfolio, day, s))}">Enviar en texto por WhatsApp</a>
    </div>
    <div class="grid stats-grid">
      <div class="card stat"><span>Se esperaba cobrar</span><b>${fmtMoney(s.esperado)}</b></div>
      <div class="card stat"><span>Recaudado</span><b>${fmtMoney(s.recaudado)}</b></div>
      <div class="card stat"><span>${ico('ventas')} En efectivo</span><b>${fmtMoney(s.recaudadoEfectivo)}</b></div>
      <div class="card stat"><span>${ico('banco')} Por transferencia</span><b>${fmtMoney(s.recaudadoTransferencia)}</b></div>
      <div class="card stat"><span>Falta por cobrar</span><b>${fmtMoney(Math.max(0, s.esperado - s.recaudado))}</b></div>
      <div class="card stat"><span>Avance</span><b>${s.pctCobrado.toFixed(1)}%</b></div>
    </div>
    <div data-progress data-recaudado-cents="${s.recaudado}" data-esperado-cents="${s.esperado}" data-cerrado="${s.cerrado ? 1 : 0}">
      <div class="progress big"><div class="fill" data-fill style="width:0%"></div></div>
      <p class="motivador" data-motivador></p>
    </div>
    <div class="grid stats-grid">
      ${req.user.role === 'admin' ? `<div class="card stat"><span>Saldo por recaudar</span><b>${fmtMoney(s.saldoPorRecaudar)}</b><small>total de la cartera · solo cuenta maestra</small></div>` : ''}
      <div class="card stat${s.moraSaldoCents ? ' mora-on' : ''}"><span>Mora de la cartera</span><b>${s.moraSaldoCents ? s.pctMoraSaldo.toFixed(1) : '0'}%</b><small>${s.moraSaldoCents ? `${fmtMoney(s.moraSaldoCents)} en mora · ${s.moraClientes} cliente${s.moraClientes === 1 ? '' : 's'} (saldo completo, semáforo)` : 'Sin mora'} · <a href="/cartera/${portfolio.id}/mora?day=${day}">Ver clientes ›</a></small></div>
    </div>
    ${secCard('Ya pagaron', s.pagos.length, secLista(s.pagos, secPagoRow))}
    ${secCard('Faltan por pagar', s.sinRegistrar.length, secLista(s.sinRegistrar, c => secRow(esc(c.name), '', fmtMoney(c.cuota_cents), 'navy')))}
    ${secCard('No dieron pago', s.marcas.length, secLista(s.marcas, secMarcaRow))}
    ${secCard('Desembolsaron hoy', s.desembolsos.length, secLista(s.desembolsos, d => secRow(esc(d.client_name), '', fmtMoney(d.monto_cents), 'navy')))}
    ${secCard('Condonados hoy', s.condonaciones.length, secLista(s.condonaciones, secCondRow))}
    ${s.adelantos.length ? secCard('Adelantos', s.adelantos.length, secLista(s.adelantos, secAdelRow), {
      cls: 'adelantos-card', tituloCls: 'adelanto-titulo',
      nota: 'Sin dinero: el pago ya se registró antes; es solo el control de que hoy no le toca pagar.'
    }) : ''}
    <div class="actions-row">
      <a class="btn primary" href="/cartera/${portfolio.id}/resumen.pdf?day=${day}">Descargar PDF</a>
      <button class="btn" type="button" data-share-pdf="/cartera/${portfolio.id}/resumen.pdf?day=${day}" data-share-title="Resumen del día — ${esc(portfolio.name)}">Enviar PDF por WhatsApp</button>
      <a class="btn" target="_blank" rel="noopener" href="${waLink('', resumenTexto(portfolio, day, s))}">Enviar en texto por WhatsApp</a>
    </div>
  `));
});

// ================= Clientes en mora de la cartera =================
// Vista que abren el renglón «Mora de la cartera» del menú lateral y el
// «Ver clientes ›» del Resumen del día (Víctor, 2026-12-02): para que el
// asesor sepa CUÁLES son los clientes que traen en mora. Lista
// EXACTAMENTE a los que cuentan en el indicador de mora de la cartera
// (regla del semáforo: 1 o más faltas «No dio pago» en los últimos 30
// días, por su saldo completo — la lista `enMora` de statsCartera sale
// del mismo cálculo, así que el encabezado cuadra con el indicador).
// Privacidad: aquí NO va el saldo total por recaudar de la cartera ni
// ningún otro total ajeno a la mora; solo el % y el monto de la mora y
// los datos de esos clientes, igual que en el Resumen del día.
app.get('/cartera/:id/mora', auth.requireLogin, (req, res) => {
  const portfolio = getPortfolio(req, res, req.params.id);
  if (!portfolio) return;
  const day = diaVista(req, portfolio.id);
  const s = stats.statsCartera(portfolio, day);
  req.drawerData = { portfolio, s };
  const filas = s.enMora.map(c => {
    const chip = c.faltas >= 2
      ? `<span class="cc-badge critico">Crítico · ${c.faltas} faltas</span>`
      : '<span class="cc-badge atrasado">Atrasado · 1 falta</span>';
    const avatar = c.foto
      ? `<a class="cli-ava foto" href="/cliente/${c.id}/estado"><img src="/cliente/${c.id}/foto" alt="Foto de ${esc(c.name)}" loading="lazy"></a>`
      : `<a class="cli-ava" style="background:${colorAvatar(c)}" href="/cliente/${c.id}/estado">${esc(inicialesNombre(c.name))}</a>`;
    return `<div class="cli-row" data-href="/cliente/${c.id}/estado">
      ${avatar}
      <div class="cli-info">
        <a class="cli-nombre" href="/cliente/${c.id}/estado">${esc(c.name)}</a>
        <div class="cli-extra">Saldo: <b>${fmtMoney(c.saldo_cents)}</b> · Cuota semanal: ${fmtMoney(c.cuota_cents)}</div>
      </div>
      <div class="cli-side">${chip}</div>
    </div>`;
  }).join('');
  // Comparativo semanal de mora de ESTA cartera (Víctor, 2026-12-07):
  // el % del último corte semanal cerrado contra el de la semana
  // anterior, con la diferencia en puntos. Solo porcentajes y conteos,
  // sin montos; cada quien ve únicamente su cartera y la cuenta maestra
  // ve la tabla completa en «Mora de la semana». Si aún no hay semana
  // anterior, la diferencia sale «—».
  const um = stats.ultimasMoras();
  const umA = um.actual ? um.actual.datos[portfolio.id] : null;
  const umP = um.previa ? um.previa.datos[portfolio.id] : null;
  const compSemanal = umA ? `
    <div class="card">
      <h2>${ico('carteras')} Comparativo semanal de mora</h2>
      <div class="drow"><span>Semana ${fmtFechaCorta(um.actual.weekStart)} – ${fmtFechaCorta(addDaysKey(um.actual.weekStart, 6))}</span><b>${umA.pctMora.toFixed(1)}%</b></div>
      <div class="drow"><span>Clientes en mora</span><b>${umA.clientesMora}</b></div>
      <div class="drow"><span>Semana anterior${um.previa ? ` (${fmtFechaCorta(um.previa.weekStart)} – ${fmtFechaCorta(addDaysKey(um.previa.weekStart, 6))})` : ''}</span><b>${umP ? umP.pctMora.toFixed(1) + '%' : '—'}</b></div>
      <div class="drow"><span>Diferencia</span><b>${umP ? difPuntosHtml(umA.pctMora - umP.pctMora) : '—'}</b></div>
      <p class="muted">La diferencia es en puntos porcentuales contra la semana anterior.</p>
    </div>` : '';
  res.send(layout(req, 'Clientes en mora', `
    <p><a href="/cartera/${portfolio.id}">← Volver a la cartera</a></p>
    <h1>Clientes en mora — ${esc(portfolio.name)}</h1>
    <p class="muted">Los clientes con 1 o más faltas «No dio pago» en los últimos 30 días (el semáforo). La mora de la cartera se calcula con el saldo completo de estos clientes. Toca un cliente para ver su estado de cuenta.</p>
    <div class="grid stats-grid">
      <div class="card stat${s.moraSaldoCents ? ' mora-on' : ''}"><span>Mora de la cartera</span><b>${s.moraSaldoCents ? s.pctMoraSaldo.toFixed(1) : '0'}%</b></div>
      <div class="card stat"><span>Monto en mora</span><b>${fmtMoney(s.moraSaldoCents)}</b><small>saldo completo de los clientes en mora</small></div>
      <div class="card stat"><span>Clientes en mora</span><b>${s.moraClientes}</b></div>
    </div>
    ${compSemanal}
    ${s.enMora.length ? `<div class="dir-lista">${filas}</div>` : '<div class="card"><p class="muted">Sin clientes en mora. Ningún cliente de esta cartera trae faltas en los últimos 30 días.</p></div>'}
  `));
});

// ================= Estado de cuenta =================
function estadoDatos(clientId) {
  const c = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  const portfolio = db.prepare('SELECT * FROM portfolios WHERE id = ?').get(c.portfolio_id);
  const pagos = db.prepare('SELECT * FROM payments WHERE client_id = ? ORDER BY day_key ASC, id ASC').all(clientId);
  const marcas = db.prepare('SELECT * FROM no_payments WHERE client_id = ? ORDER BY day_key ASC, id ASC').all(clientId);
  const desembolsos = db.prepare('SELECT * FROM disbursements WHERE client_id = ? ORDER BY day_key ASC, id ASC').all(clientId);
  const condonaciones = db.prepare('SELECT cd.*, u.display_name AS user_name FROM condonaciones cd LEFT JOIN users u ON u.id = cd.user_id WHERE cd.client_id = ? ORDER BY cd.day_key ASC, cd.id ASC').all(clientId);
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
      L.push(`- ${fmtFechaCorta(a.day_key)}: cubierto por adelanto — hoy no le toca pagar`);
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
    // Un solo evento, el mismo día del registro: ese día el cliente
    // quedó cubierto por el adelanto (la marca no cubre otro día).
    eventos.push({ tipo: 'adelanto', fecha: a.day_key, id: a.id, a });
  }
  eventos.sort((a, b) => (a.fecha > b.fecha ? -1 : a.fecha < b.fecha ? 1 : b.id - a.id));
  const itemHtml = (ev) => {
    if (ev.tipo === 'pago') {
      const p = ev.p;
      const hora = fmtHora(p.created_at);
      return `<div class="tl-item">
        <div class="tl-node pago">${p.metodo === 'transferencia' ? ico('banco') : ico('ventas')}</div>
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
      // Cancelar la condonación desde aquí: la cuenta maestra o un asesor
      // con permiso de condonar, y solo mientras la caja del día de la
      // condonación siga abierta.
      const btnCancelar = (puedeCondonar(req.user) && diaTrabajoEstado === cd.day_key)
        ? `<div class="tl-div"></div><form method="post" action="/condonacion/${cd.id}/cancelar" onsubmit="return confirm('¿Cancelar esta condonación? El saldo del cliente sube de vuelta a como estaba.')">${csrfField(req)}<input type="hidden" name="volver" value="estado"><button class="btn small danger" type="submit">Cancelar condonación</button></form>`
        : '';
      return `<div class="tl-item">
        <div class="tl-node condonacion">${ico('corazon')}</div>
        <div class="tl-card">
          <div class="tl-row"><b>Deuda condonada</b><span class="tl-monto cond">−${fmtMoney(cd.amount_cents)}</span></div>
          <div class="tl-sub">${fmtFechaCorta(cd.day_key)}${hora ? ` · ${hora}` : ''}${cd.user_name ? ` · por ${esc(cd.user_name)}` : ''} · No es dinero en caja</div>
          ${cd.descripcion ? `<div class="tl-div"></div><div class="tl-row"><span class="muted">Motivo</span><span>${esc(cd.descripcion)}</span></div>` : ''}
          ${btnCancelar}
        </div>
      </div>`;
    }
    if (ev.tipo === 'adelanto') {
      const a = ev.a;
      const hora = fmtHora(a.created_at);
      return `<div class="tl-item">
        <div class="tl-node adelanto">${ico('reloj')}</div>
        <div class="tl-card">
          <div class="tl-row"><b>Cubierto por adelanto — hoy no le toca pagar</b></div>
          <div class="tl-sub">${fmtFechaCorta(a.day_key)}${hora ? ` · ${hora}` : ''} · Es solo el control, sin dinero: su pago ya se registró antes</div>
          ${a.descripcion ? `<div class="tl-div"></div><div class="tl-row"><span class="muted">Descripción</span><span>${esc(a.descripcion)}</span></div>` : ''}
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
      ${req.user.role === 'admin' ? `<div class="venta-row"><span>Valor neto (capital)</span><b>${fmtMoney(capital)}</b></div>
      <div class="venta-row"><span>Interés</span><b>${fmtMoney(interes)} · ${pctInteres.toFixed(1)}%</b></div>` : ''}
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
      <div class="drow"><span>Cliente</span><b>${esc(c.name)}</b></div>
      <div class="drow"><span>Fecha del pago</span><b>${esc(fmtFechaLarga(p.day_key))}</b></div>
      <div class="drow"><span>Monto del pago</span><b>${fmtMoney(p.amount_cents)}</b></div>
      <div class="drow"><span>Forma de pago</span><b>${metodoPagoLabel(p.metodo)}</b></div>
      <div class="drow"><span>Nuevo saldo</span><b>${fmtMoney(saldoDespues)}</b></div>
      <div class="drow"><span>Pagos que lleva</span><b>${lleva}</b></div>
      <div class="drow"><span>Pagos que le restan</span><b>${fmtCuotas(restan)}</b></div>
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
  // El cuadre de caja (movimientos manuales y saldo) es información de
  // la cuenta maestra: en el PDF de un asesor no se incluye (Víctor,
  // 2026-12-06).
  s.cuadre = req.user.role === 'admin' ? cuadreCaja(portfolio.id, day, s) : null;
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
// Selector de cartera del detalle del «Resumen de carteras» (Víctor,
// 2026-12-04, igual que en Crecimiento Futuro): arriba a la derecha, con
// el nombre de la cartera actual; despliega la lista de carteras y salta
// directo al resumen de otra sin regresar al panel. Es el mismo patrón
// del selector de Ventas (mismas clases y el mismo script en línea, por
// la caché del service worker), solo que sus enlaces van al detalle del
// resumen en vez de a Ventas.
function selectorResumenHtml(req, portfolio) {
  const items = auth.accessiblePortfolios(req.user).map(p => p.id === portfolio.id
    ? `<span class="cartera-switch-item actual"><span class="cs-check">✓</span>${esc(p.name)}</span>`
    : `<a class="cartera-switch-item" href="/resumen-carteras/${p.id}"><span class="cs-check"></span>${esc(p.name)}</a>`).join('') + (req.user.role === 'admin' ? `<a class="cartera-switch-item" href="/cartera-general"><span class="cs-check"></span>${ico('carteras')} Cartera general</a>` : '');
  return `
    <div class="cartera-switch der" id="cartera-switch">
      <button type="button" class="cartera-switch-btn" id="cartera-switch-btn" aria-haspopup="true" aria-expanded="false" aria-label="Cambiar de cartera"><span class="cartera-switch-nombre">${esc(portfolio.name)}</span><span class="cartera-switch-flecha">▾</span></button>
      <div class="cartera-switch-lista" id="cartera-switch-lista" hidden>
        ${items}
      </div>
    </div>
    <script>
    // Igual que en Ventas: el enlace vive en la propia página y no en
    // app.js (las páginas se sirven red-primero, siempre frescas, pero
    // app.js viaja en la caché del service worker y puede llegar viejo
    // junto con el HTML nuevo). Se enlaza ANTES que app.js y usa
    // stopImmediatePropagation para que el estado cambie una sola vez
    // por toque aunque otra versión también enlace el botón.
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
    </script>`;
}

// Etiqueta corta de una semana: «mié 2 dic – mar 8 dic».
function etiquetaSemana(ws, we) {
  const f = new Intl.DateTimeFormat('es-MX', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${f.format(new Date(ws + 'T12:00:00Z'))} – ${f.format(new Date(we + 'T12:00:00Z'))}`;
}

// Apartado semanal del panel «Resumen de carteras» (Víctor, 2026-12-07):
// por semana, cuánto se RECIBIÓ (pagos registrados) y cuánto se
// DESEMBOLSÓ (montos otorgados), por cartera y en total. En Red Valor la
// semana corre de MIÉRCOLES a MARTES (el miércoles es la primera
// cobranza, la ruta de Junior Miércoles, y el sábado cobran todas), así
// cada semana captura completas ambas cobranzas.
function flujoSemanalHtml(portfolios) {
  const semanas = stats.flujoSemanal();
  if (!semanas.length) return '';
  const tablas = semanas.map(sem => {
    const filas = portfolios.map(p => {
      const d = sem.porCartera[p.id] || { recibido: 0, desembolsado: 0 };
      return `<tr><td>${esc(p.name)}</td><td class="num">${fmtMoney(d.recibido)}</td><td class="num">${fmtMoney(d.desembolsado)}</td></tr>`;
    }).join('');
    return `<h3 class="rc-semana-tit">Semana ${etiquetaSemana(sem.weekStart, sem.weekEnd)}${sem.enCurso ? ' <span class="rc-chip abierta">en curso</span>' : ''}</h3>
    <table class="tabla">
      <tr><th>Cartera</th><th class="num">Recibido</th><th class="num">Desembolsado</th></tr>
      ${filas}
      <tr class="total"><td>Total</td><td class="num">${fmtMoney(sem.totalRecibido)}</td><td class="num">${fmtMoney(sem.totalDesembolsado)}</td></tr>
    </table>`;
  }).join('');
  return `<div class="card" id="rc-semanal">
    <h2>${ico('cobros')} Recibido y desembolsado por semana</h2>
    <p class="muted">Semanas de miércoles a martes (el miércoles es la primera cobranza y el sábado cobran todas las carteras). Recibido = pagos registrados en la semana; Desembolsado = montos otorgados de los créditos desembolsados en la semana.</p>
    ${tablas}
  </div>`;
}

// «Mora de la semana» de la cuenta maestra (Víctor, 2026-12-07): la
// tabla completa del comparativo semanal de mora — el % del último corte
// semanal cerrado de cada cartera contra el de la semana anterior, con
// la diferencia en puntos (nunca cambio relativo) y los clientes en
// mora. Cada asesor ve solo su renglón en la vista de mora de su
// cartera. Solo porcentajes y conteos, sin montos.
app.get('/mora-semana', auth.requireAdmin, (req, res) => {
  const portfolios = db.prepare('SELECT * FROM portfolios ORDER BY id').all();
  const um = stats.ultimasMoras();
  let cuerpo;
  if (!um.actual) {
    cuerpo = '<div class="card"><p class="muted">Aún no hay cortes semanales de mora guardados. El primer corte se guarda al cerrar la primera semana.</p></div>';
  } else {
    const filas = portfolios.map(p => {
      const a = um.actual.datos[p.id];
      const pr = um.previa ? um.previa.datos[p.id] : null;
      if (!a) return '';
      const dif = pr ? a.pctMora - pr.pctMora : null;
      return { p, a, pr, dif };
    }).filter(Boolean).sort((x, y) => (y.dif || 0) - (x.dif || 0)).map(({ p, a, pr, dif }) => `
      <tr>
        <td>${esc(p.name)}</td>
        <td class="num"><b>${a.pctMora.toFixed(1)}%</b></td>
        <td class="num">${a.clientesMora}</td>
        <td class="num">${pr ? pr.pctMora.toFixed(1) + '%' : '—'}</td>
        <td class="num">${dif == null ? '—' : difPuntosHtml(dif)}</td>
      </tr>`).join('');
    cuerpo = `
    <div class="card">
      <p class="muted">Semana del <b>${fmtFechaCorta(um.actual.weekStart)}</b> al <b>${fmtFechaCorta(addDaysKey(um.actual.weekStart, 6))}</b>${um.previa ? `, comparada con la del <b>${fmtFechaCorta(um.previa.weekStart)}</b> al <b>${fmtFechaCorta(addDaysKey(um.previa.weekStart, 6))}</b>` : ' (aún no hay semana anterior con qué comparar)'}. La diferencia es en <b>puntos porcentuales</b>.</p>
      <table class="tabla">
        <tr><th>Cartera</th><th class="num">Mora</th><th class="num">Clientes en mora</th><th class="num">Semana anterior</th><th class="num">Diferencia</th></tr>
        ${filas}
      </table>
      <p class="muted">Aquí solo se ven porcentajes y conteos, sin montos.</p>
    </div>`;
  }
  res.send(layout(req, 'Mora de la semana', `
    <p><a href="/resumen-carteras">← Resumen de carteras</a></p>
    <h1>${ico('alerta')} Mora de la semana</h1>
    ${cuerpo}
  `));
});

// Apartado «Cortes de días anteriores» del panel (Víctor, 2026-12-20):
// por cartera, los días que tuvieron caja con lo cobrado y su reparto
// en capital e interés, pagos, no pagos y desembolsado. El día enlaza a
// su página de corte, donde va el detalle completo (cada pago con su
// cuota, los no pagos, las condonaciones, etc.).
function cortesAnterioresHtml(portfolios) {
  const bloques = portfolios.map(p => {
    const cortes = stats.cortesAnteriores(p.id);
    if (!cortes.length) return '';
    const filas = cortes.map(c => `<tr>
      <td><a href="/cartera/${p.id}/corte?day=${c.day}">${esc(fmtFechaCorta(c.day))}</a>${c.abierta ? ' <span class="rc-chip abierta">abierta</span>' : ''}</td>
      <td class="num">${fmtMoney(c.cobrado)}</td>
      <td class="num">${fmtMoney(c.capital)}</td>
      <td class="num">${fmtMoney(c.interes)}</td>
      <td class="num">${c.nPagos}</td>
      <td class="num">${c.nNoPagos}</td>
      <td class="num">${fmtMoney(c.desembolsado)}</td>
    </tr>`).join('');
    // Plegado por cartera (Víctor, 2026-12-21): solo se ve el nombre y
    // hay que tocarlo para desplegar sus cortes, para que el apartado
    // no sea tan largo.
    return `<details class="rc-cortes-det">
      <summary class="rc-cortes-sum"><span>${esc(p.name)} <small class="rc-cortes-n">${cortes.length} ${cortes.length === 1 ? 'corte' : 'cortes'}</small></span><span class="rc-cortes-flecha">▾</span></summary>
      <table class="tabla">
        <tr><th>Día</th><th class="num">Se cobró</th><th class="num">Capital</th><th class="num">Interés</th><th class="num">Pagos</th><th class="num">No pagos</th><th class="num">Desembolsado</th></tr>
        ${filas}
      </table>
    </details>`;
  }).join('');
  if (!bloques) return '';
  return `<div class="card" id="rc-cortes">
    <h2>${ico('carpeta')} Cortes de días anteriores</h2>
    <p class="muted">Los días que tuvieron caja en cada cartera, con lo cobrado y su reparto en capital e interés. Toca un día para ver su corte completo: los pagos, los no pagos y todo el detalle.</p>
    ${bloques}
  </div>`;
}

// Cortes anteriores de UNA cartera, desplegados, para el detalle del
// Resumen de cartera (Víctor, 2026-12-27): al ir cerrando las cajas ve
// ahí mismo los cortes de ese asesor por día, sin volver al panel.
function cortesDeCarteraHtml(p, plegable) {
  const cortes = stats.cortesAnteriores(p.id, 12);
  if (!cortes.length) return '';
  const filas = cortes.map(c => `<tr>
      <td><a href="/cartera/${p.id}/corte?day=${c.day}">${esc(fmtFechaCorta(c.day))}</a>${c.abierta ? ' <span class="rc-chip abierta">abierta</span>' : ''}</td>
      <td class="num">${fmtMoney(c.cobrado)}</td>
      <td class="num">${fmtMoney(c.capital)}</td>
      <td class="num">${fmtMoney(c.interes)}</td>
      <td class="num">${c.nPagos}</td>
      <td class="num">${c.nNoPagos}</td>
      <td class="num">${fmtMoney(c.desembolsado)}</td>
    </tr>`).join('');
  const tabla = `<table class="tabla">
      <tr><th>Día</th><th class="num">Se cobró</th><th class="num">Capital</th><th class="num">Interés</th><th class="num">Pagos</th><th class="num">No pagos</th><th class="num">Desembolsado</th></tr>
      ${filas}
    </table>`;
  if (plegable) {
    return `<details class="card cortes-det">
    <summary class="cortes-sum">${ico('carpeta')} Cortes anteriores <span>${cortes.length} días · toca para verlos</span></summary>
    <p class="muted">Toca un día para ver su corte completo.</p>
    ${tabla}
  </details>`;
  }
  return `<div class="card">
    <h2>${ico('carpeta')} Cortes anteriores</h2>
    <p class="muted">Los días que tuvieron caja en esta cartera. Toca un día para ver su corte completo.</p>
    ${tabla}
  </div>`;
}

// Tarjeta de la semana de lunes a lunes (Víctor, 2026-12-20): el
// concentrado de todas las carteras — recaudado, capital, interés y
// desembolsado — arriba del Resumen de carteras, junto al recaudo del
// día y los cortes anteriores, para que se vea sin bajar tanto.
function semanaLunesHtml() {
  const s = stats.resumenSemanaLunes();
  return `<section class="card rc-global">
    <h2 class="rc-semana-tit">${ico('cobros')} Semana de lunes a lunes</h2>
    <p class="muted" style="margin:0 0 6px">Del ${fmtFechaLarga(s.desde)} al ${fmtFechaLarga(s.hasta)} · Todas las carteras</p>
    <div class="rc-fila"><span>Recaudado</span><b>${fmtMoney(s.recaudado)}</b></div>
    <div class="rc-fila"><span>— de capital</span><b>${fmtMoney(s.capital)}</b></div>
    <div class="rc-fila"><span>— de interés</span><b>${fmtMoney(s.interes)}</b></div>
    <div class="rc-fila"><span>Desembolsado</span><b>${fmtMoney(s.desembolsado)}</b></div>
    <div class="rc-fila"><span>Pagos registrados</span><b>${s.numPagos}</b></div>
  </section>`;
}

app.get('/resumen-carteras', auth.requireAdmin, (req, res) => {
  const portfolios = db.prepare('SELECT * FROM portfolios ORDER BY id').all();
  const tarjetas = portfolios.map(p => {
    const { day } = diaPanel(p);
    const s = stats.statsCartera(p, day);
    const cuadre = cuadreCaja(p.id, day, s);
    const abierta = !!s.caja;
    return `<div class="card rc-card" data-cartera-id="${p.id}">
      <div class="rc-head"><span class="rc-avatar">${esc(inicialesNombre(p.name))}</span><h2>${esc(p.name)}</h2><span class="rc-mora">Mora ${s.pctMoraSaldo.toFixed(1)}%</span><span class="rc-chip ${abierta ? 'abierta' : 'cerrada'}">${abierta ? '<span class="dot dot-v"></span>Abierta' : '<span class="dot dot-g"></span>Cerrada'}</span></div>
      <div class="rc-pagos"><span>Pagos hoy: <b>${s.conteos.pagaronClientes} de ${s.conteos.esperados}</b></span><span class="muted">${s.conteos.activos} clientes</span></div>
      <div class="progress rc-progress"><div class="fill" style="width:${s.conteos.esperados > 0 ? Math.min(100, (s.conteos.pagaronClientes / s.conteos.esperados) * 100).toFixed(0) : 0}%"></div></div>
      <div class="rc-rows">
        <div class="drow"><span>Asesor</span><b>${esc(asesorDeCartera(p.id))}</b></div>
        <div class="drow"><span>Día de cobranza</span><b>${diaCobranzaNombre(p)}</b></div>
        ${abierta ? `<div class="drow"><span><span class="dot dot-v"></span>Apertura</span><b>${esc(fmtFechaHora(s.caja.opened_at))} · por ${esc(stats.nombreUsuario(s.caja.opened_by) || '')}</b></div>` : ''}
        <div class="drow"><span>${ico('caja')} Saldo de caja</span><b class="${cuadre.saldo < 0 ? 'rc-neg' : 'rc-pos'}">${fmtMoney(cuadre.saldo)}</b></div>
      </div>
      <div class="rc-actions">
        <a class="btn" href="/resumen-carteras/${p.id}">Ver resumen</a>
        ${abierta
          ? `<form method="post" action="/cartera/${p.id}/cerrar-dia" onsubmit="return confirm('¿Cerrar la caja de ${esc(p.name)}? Se genera el corte del día.')">${csrfField(req)}<input type="hidden" name="day" value="${s.caja.day_key}"><input type="hidden" name="volver" value="/resumen-carteras"><button class="btn danger" type="submit"><span class="dot dot-r"></span>Cerrar caja</button></form>`
          : `<form method="post" action="/cartera/${p.id}/abrir-caja" onsubmit="return confirm('¿Abrir la caja de ${esc(p.name)}?')">${csrfField(req)}<input type="hidden" name="volver" value="/resumen-carteras"><button class="btn primary" type="submit"><span class="dot dot-v"></span>Abrir caja</button></form>`}
      </div>
    </div>`;
  }).join('');
  // Totales globales: lo que antes mostraba el «Resumen general», sumado
  // de todas las carteras, cada una con el día de su caja abierta (la
  // función resumenGeneral ya resuelve el día de trabajo por cartera).
  const { global } = stats.resumenGeneral(todayKey());
  const totalesHtml = `
    <div class="grid stats-grid" id="rc-totales">
      <div class="card stat"><span>Saldo por recaudar (todas)</span><b>${fmtMoney(global.saldoPorRecaudar)}</b><small>Capital ${fmtMoney(global.capitalPorRecaudar)} · Interés ${fmtMoney(global.interesPorRecaudar)}</small></div>
      <div class="card stat"><span>Esperado (todas)</span><b>${fmtMoney(global.esperado)}</b><small>del día de trabajo de cada cartera</small></div>
      <div class="card stat"><span>Recaudo del día (todas)</span><b>${fmtMoney(global.recaudado)}</b><small>${global.pctCobrado.toFixed(1)}% de lo esperado</small><small>Pagos: ${global.conteos.pagaronClientes} de ${global.conteos.esperados}</small><small>Capital ${fmtMoney(global.capitalCobrado)} · Interés ${fmtMoney(global.interesCobrado)}</small></div>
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
        <li><b>Conciliación del día:</b> se iba a recuperar la suma de las cuotas de todos los clientes activos al inicio del día; a eso se le restan las cuotas de quienes desembolsaron de nuevo (ya no se esperaban), las de las ventas condonadas ese día (esa deuda ya no se debe) y las de los clientes cubiertos por adelanto (ese día no les tocaba pagar), y queda lo esperado; de lo esperado se restan los no pagos y los sin registrar, y el resultado es lo recuperado. La cuenta cierra exacta.</li>
        <li><b>Adelantos:</b> es solo una marca de control, sin dinero: anota que a un cliente no le toca pagar en el día de cobro de la caja abierta, porque su pago ya se registró antes (por ejemplo, el pago del día del desembolso o un pago doble). No entra a la caja ni al recaudo de ningún día y el saldo del cliente no se mueve. La marca cubre el mismo día en que se registra: ese día el cliente queda cubierto «Pagado con adelanto», su cuota sale de lo esperado y no cuenta como sin registrar ni como no pago. No se arrastra a días posteriores.</li>
      </ul>
    </details>`;
  res.send(layout(req, 'Resumen de carteras', `
    <div class="fmt-pdf">
    ${pageHero(`${ico('resumen')} Resumen de carteras`, 'Carteras activas · Hoy')}
    <p class="muted">Panel de cajas de la cuenta maestra: desde aquí se abre y se cierra la caja de cada cartera. Toca «Ver resumen» para el detalle completo de una caja.</p>
    <p><a class="btn" href="/mora-semana">${ico('alerta')} Mora de la semana</a></p>
    ${totalesHtml}
    ${semanaLunesHtml()}
    ${tarjetas}
    ${flujoSemanalHtml(portfolios)}
    ${comoSeCalcula}
    </div>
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
        <div class="dband entra"><span class="dband-ico">${ico('ventas')}</span><span class="dband-txt">+ Recaudo del día</span><b>${fmtMoney(s.recaudado)}</b></div>
        <div class="dband det"><span class="dband-ico">${ico('banco')}</span><span class="dband-txt">Del recaudo: capital</span><b>${fmtMoney(s.capitalCobrado)}</b></div>
        <div class="dband det"><span class="dband-ico">${ico('interes')}</span><span class="dband-txt">Del recaudo: interés</span><b>${fmtMoney(s.interesCobrado)}</b></div>
        <div class="dband det"><span class="dband-ico">${ico('resumen')}</span><span class="dband-txt">Pagos hoy</span><b>${s.conteos.pagaronClientes} de ${s.conteos.esperados}</b></div>
        <div class="dband det"><span class="dband-ico">${ico('ventas')}</span><span class="dband-txt">En efectivo</span><b>${fmtMoney(s.recaudadoEfectivo)}</b></div>
        <div class="dband det"><span class="dband-ico">${ico('banco')}</span><span class="dband-txt">Por transferencia</span><b>${fmtMoney(s.recaudadoTransferencia)}</b></div>
        <div class="dband sale"><span class="dband-ico">${ico('flecha-abajo')}</span><span class="dband-txt">− Desembolsado</span><b>${fmtMoney(s.desembolsado)}</b></div>
        <span class="drawer-label drawer-sub">MOVIMIENTOS</span>
        <div class="dband entra"><span class="dband-ico">${ico('grafica-subida')}</span><span class="dband-txt">+ Ingresos</span><b>${fmtMoney(cuadre.ingMan)}</b></div>
        <div class="dband sale"><span class="dband-ico">${ico('grafica-bajada')}</span><span class="dband-txt">− Egresos</span><b>${fmtMoney(cuadre.egrMan)}</b></div>
        <div class="dmov-list" data-mov-lista>${movManualesListaHtml(cuadre)}</div>
        ${s.condonaciones.length ? `<div class="dband det"><span class="dband-ico">${ico('corazon')}</span><span class="dband-txt">Deudas condonadas</span><b>${s.condonaciones.length} · ${fmtMoney(s.condonadoCents)}</b></div>` : ''}
        <div class="dband total${cuadre.saldo < 0 ? ' neg' : ''}"><span class="dband-ico">${ico('caja')}</span><span class="dband-txt">Saldo de caja</span><b>${fmtMoney(cuadre.saldo)}</b></div>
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
        <div class="drow"><span>Avance del día</span><b>${s.pctCobrado.toFixed(1)}%</b></div>
      </div>
      <h3>Conciliación del día</h3>
      <ul class="plain-list">
        <li>Se iba a recuperar: <b>${fmtMoney(s.seIbaARecuperar)}</b></li>
        <li>− Desembolsos (cuotas liquidadas): <b>${fmtMoney(s.ajusteDesembolsos)}</b></li>
        ${s.ajusteCondonaciones ? `<li>− Condonaciones (cuotas de ventas condonadas hoy): <b>${fmtMoney(s.ajusteCondonaciones)}</b></li>` : ''}
        ${s.ajusteAdelantos ? `<li>− Adelantos (cuotas de clientes cubiertos hoy; no les tocaba pagar): <b>${fmtMoney(s.ajusteAdelantos)}</b></li>` : ''}
        <li>= Lo esperado: <b>${fmtMoney(s.esperado)}</b></li>
        <li>− No dieron pago: <b>${fmtMoney(s.moraCents)}</b></li>
        <li>− Sin registrar: <b>${fmtMoney(s.sinRegistrarCents)}</b></li>
        <li>= Se recuperó: <b>${fmtMoney(s.recuperado != null ? s.recuperado : s.recaudado)}</b></li>
      </ul>
    </div>`;
  res.send(layout(req, `Resumen de cartera — ${portfolio.name}`, `
    <div class="fmt-pdf">
    <div class="rc-topbar">
      <p class="rc-volver"><a href="/resumen-carteras">← Resumen de carteras</a></p>
      ${selectorResumenHtml(req, portfolio)}
    </div>
    <h1>Resumen de cartera — ${esc(portfolio.name)}</h1>
    <p class="rc-chips"><span class="rc-chip ${abierta ? 'abierta' : 'cerrada'}">${abierta ? '<span class="dot dot-v"></span>Abierta' : '<span class="dot dot-g"></span>Cerrada'}</span> <span class="rc-chip info">Día de cobranza: ${diaCobranzaNombre(portfolio)}</span> <span class="rc-chip info">Día de la caja: ${esc(fmtFechaCorta(day))}</span></p>
    <div class="rc-actions">
      <a class="btn" href="/cartera/${portfolio.id}/corte.pdf?day=${day}">${ico('flecha-abajo')} Exportar</a>
      <a class="btn" href="/cartera/${portfolio.id}/corte?day=${day}">${ico('caja')} Ver corte del día</a>
    </div>
    ${abierta
      ? `<form method="post" action="/cartera/${portfolio.id}/cerrar-dia" onsubmit="return confirm('¿Cerrar la caja de ${esc(portfolio.name)}? Se genera el corte del día y ya no se podrán registrar pagos hasta abrir otra caja.')">${csrfField(req)}<input type="hidden" name="day" value="${day}"><input type="hidden" name="volver" value="/resumen-carteras/${portfolio.id}"><button class="btn danger big" type="submit"><span class="dot dot-r"></span>Cerrar</button></form>`
      : `<form method="post" action="/cartera/${portfolio.id}/abrir-caja" onsubmit="return confirm('¿Abrir la caja de ${esc(portfolio.name)}?')">${csrfField(req)}<input type="hidden" name="volver" value="/resumen-carteras/${portfolio.id}"><button class="btn primary big" type="submit"><span class="dot dot-v"></span>Abrir caja</button></form>`}
    <div class="card">
      <h2>Resumen de caja</h2>
      <h3>Información</h3>
      <div class="rc-rows">
        <div class="drow"><span>Fecha y hora de apertura</span><b>${aperturaTxt}</b></div>
        ${cierreTxt ? `<div class="drow"><span>Fecha y hora de cierre</span><b>${cierreTxt}</b></div>` : ''}
        <div class="drow"><span>Asesor</span><b>${esc(asesorDeCartera(portfolio.id))}</b></div>
      </div>
      <h3>Operativo</h3>
      <div class="rc-rows">
        <div class="drow"><span>Clientes activos</span><b>${s.conteos.activos}</b></div>
        <div class="drow"><span>Pagos hoy</span><b>${s.conteos.pagaronClientes} de ${s.conteos.esperados}</b></div>
        <div class="drow"><span>Clientes nuevos de la caja</span><b>${s.conteos.desembolsaron}</b></div>
        <div class="drow"><span>Pagaron</span><b>${s.conteos.pagaron}</b></div>
        <div class="drow"><span>No pagos</span><b>${s.conteos.noDieronPago}</b></div>
        <div class="drow"><span>Sin registrar</span><b>${s.conteos.sinRegistrar}</b></div>
      </div>
      <h3>Totales de caja</h3>
      ${bandasTotales}
    </div>
    ${resumenGeneralCartera}
    ${cortesDeCarteraHtml(portfolio)}
    </div>
  `));
});

// ================= Inicio de la Cartera General (solo maestra) =================
// Datos del Reporte general (Víctor, 2026-12-31): los comparten el
// Inicio de Cartera General (la tarjeta en pantalla) y su PDF.
function reporteGeneralDatos(T) {
  const portfolios = db.prepare('SELECT * FROM portfolios ORDER BY id').all();
  const detalles = portfolios.map(p => {
    const d = stats.diaDeTrabajo(p.id) || todayKey();
    return { id: p.id, nombre: p.name, asesor: asesorDeCartera(p.id), ds: stats.desembolsosSemanaLunes(p.id), cs: stats.cobradoSemanaLunes(p.id), sem: stats.semanaActual(p.id), md: stats.moraDetalle(p, d) };
  });
  const TD = detalles.reduce((a, x) => ({
    desemb: a.desemb + x.ds.total, desembN: a.desembN + x.ds.n,
    parada: a.parada + x.md.parada, paradaN: a.paradaN + x.md.paradaN,
    mov: a.mov + x.md.mov, movN: a.movN + x.md.movN,
  }), { desemb: 0, desembN: 0, parada: 0, paradaN: 0, mov: 0, movN: 0 });
  // Reporte del director (Víctor, 2026-12-31): lo sobresaliente y lo
  // que hay que tener en observación, en frases con sus cifras, con los
  // mismos números de la tarjeta de detalle de abajo.
  const semL = stats.resumenSemanaLunes();
  const conSaldo = detalles.filter(x => x.md.saldoTotal > 0);
  const masSana = conSaldo.slice().sort((a, b) => a.md.pctMora - b.md.pctMora)[0];
  const masMora = conSaldo.slice().sort((a, b) => b.md.pctMora - a.md.pctMora)[0];
  const masParada = detalles.slice().sort((a, b) => b.md.parada - a.md.parada)[0];
  const critT = detalles.reduce((a, x) => ({ s: a.s + x.md.crit, n: a.n + x.md.critN }), { s: 0, n: 0 });
  const cajasViejas = portfolios.map(p => ({ nombre: p.name, caja: stats.cajaAbierta(p.id) }))
    .filter(x => x.caja && x.caja.day_key < todayKey());
  const pctMov = T.moraSaldo > 0 ? Math.round((TD.mov / T.moraSaldo) * 100) : 0;
  const sobresaliente = [
    `Esta semana se han desembolsado <b>${fmtMoney(TD.desemb)}</b> en ${TD.desembN} créditos y se han cobrado <b>${fmtMoney(semL.recaudado)}</b> (capital ${fmtMoney(semL.capital)} · interés ${fmtMoney(semL.interes)}).`,
    `El saldo por recaudar es <b>${fmtMoney(T.saldo)}</b>; sin la mora, el saldo real es <b>${fmtMoney(T.saldo - T.moraSaldo)}</b>.`,
    `De la mora total (<b>${fmtMoney(T.moraSaldo)}</b>), el ${pctMov}% se está moviendo: ${fmtMoney(TD.mov)} en ${TD.movN} clientes que sí abonan.`,
    masSana ? `La cartera más sana es <b>${esc(masSana.nombre)}</b>: ${masSana.md.pctMora.toFixed(1)}% de mora (${fmtMoney(masSana.md.moraSaldo)}).` : '',
    `Clientes: ${T.activos} activos · ${T.nuevos} nuevos esta semana · ${T.terminados} terminaron.`,
  ].filter(Boolean);
  const observacion = [
    masMora ? (masMora.md.pctMora >= 15
      ? `La mora más alta está en <b>${esc(masMora.nombre)}</b>: ${masMora.md.pctMora.toFixed(1)}% (${fmtMoney(masMora.md.moraSaldo)}).`
      : `Ninguna cartera llega al 15% de mora; la más alta es <b>${esc(masMora.nombre)}</b> con ${masMora.md.pctMora.toFixed(1)}% (${fmtMoney(masMora.md.moraSaldo)}).`) : '',
    TD.parada > 0
      ? `Hay <b>${fmtMoney(TD.parada)}</b> de mora parada en ${TD.paradaN} clientes que no han dado ningún pago en 30 días${masParada && masParada.md.parada > 0 ? `; la mayor parte está en <b>${esc(masParada.nombre)}</b> (${fmtMoney(masParada.md.parada)})` : ''}.`
      : 'No hay mora parada: todos los clientes en mora han abonado en los últimos 30 días.',
    critT.n > 0 ? `Hay ${critT.n} clientes críticos (2 o más faltas) con <b>${fmtMoney(critT.s)}</b> de saldo.` : '',
    cajasViejas.length ? `Cajas abiertas de días anteriores: ${cajasViejas.map(x => `<b>${esc(x.nombre)}</b> (desde el ${fmtFechaCorta(x.caja.day_key)})`).join(' · ')}. Los pagos que se registren caen en ese día.` : '',
  ].filter(Boolean);
  const porAsesorMap = new Map();
  for (const x of detalles) {
    const k = x.asesor || x.nombre;
    if (!porAsesorMap.has(k)) porAsesorMap.set(k, { nombre: k, n: 0, total: 0, carteras: 0 });
    const a = porAsesorMap.get(k);
    a.n += x.ds.n; a.total += x.ds.total; a.carteras += 1;
  }
  const porAsesor = [...porAsesorMap.values()]
    .map(a => ({ nombre: a.carteras > 1 ? a.nombre + ' (sus ' + a.carteras + ' carteras)' : a.nombre, n: a.n, total: a.total }))
    .sort((a, b) => b.total - a.total);
  // Presentación visual del Reporte general (maqueta aprobada por
  // Víctor, 2027-01-01): hero de saldo, cuadrícula 2×2, barra de la
  // mora y alertas de observación. Cada bloque es tocable y despliega
  // su detalle (acordeón) con los datos que la app ya calcula: el
  // cobrado por cartera, los desembolsos por asesor (los del PDF), la
  // mora por cartera y las listas de clientes de cada segmento.
  const fmt0 = n => '$' + Math.round(n / 100).toLocaleString('es-MX');
  const filaRg = (izq, der, clase) => `<div class="rg-row${clase ? ' ' + clase : ''}"><span>${izq}</span><b>${der}</b></div>`;
  const conCartera = (det, lista) => lista.map(c => ({ ...c, cartera: det.nombre }));
  const listaClientesRg = (lista) => lista.length
    ? lista.map(c => filaRg(`${esc(c.nombre)} <span class="rg-cartera">· ${esc(c.cartera)}</span>`, `${fmt0(c.saldo)} <span class="rg-faltas">${c.faltas} falta${c.faltas === 1 ? '' : 's'}</span>`)).join('')
    : '<p class="rg-vacio">Sin clientes en este apartado.</p>';
  const listaMov = detalles.flatMap(x => conCartera(x, x.md.listas.mov)).sort((a, b) => b.saldo - a.saldo);
  const listaParada = detalles.flatMap(x => conCartera(x, x.md.listas.parada)).sort((a, b) => b.saldo - a.saldo);
  const listaCrit = detalles.flatMap(x => conCartera(x, x.md.listas.crit)).sort((a, b) => b.saldo - a.saldo);
  const moraClientesTot = detalles.reduce((a, x) => a + x.md.moraClientes, 0);
  const detSaldo = detalles.map(x => filaRg(esc(x.nombre), `${fmt0(x.md.saldoTotal)} <span class="rg-faltas">real ${fmt0(x.md.saldoReal)}</span>`)).join('')
    + filaRg('Total', fmt0(T.saldo), 'rg-total');
  const detCobrado = detalles.map(x => filaRg(esc(x.nombre), `${fmt0(x.cs.recaudado)} <span class="rg-faltas">cap ${fmt0(x.cs.capital)} · int ${fmt0(x.cs.interes)}</span>`)).join('')
    + filaRg('Total', fmt0(semL.recaudado), 'rg-total');
  const detDesemb = porAsesor.map(a => filaRg(esc(a.nombre), `${a.n} créditos · ${fmt0(a.total)}`)).join('')
    + filaRg('Total', `${TD.desembN} créditos · ${fmt0(TD.desemb)}`, 'rg-total');
  const detMora = detalles.map(x => filaRg(esc(x.nombre), `${fmt0(x.md.moraSaldo)} <span class="rg-faltas">${x.md.pctMora.toFixed(1)}% · ${x.md.moraClientes} clientes</span>`)).join('')
    + filaRg('Total', fmt0(T.moraSaldo), 'rg-total');
  const detClientes = detalles.map(x => filaRg(esc(x.nombre), `${x.sem.activos} activos <span class="rg-faltas">+${x.sem.nuevos} nuevos · −${x.sem.terminados} terminaron</span>`)).join('')
    + filaRg('Total', `${T.activos} activos`, 'rg-total');
  const detAlertaMora = masMora ? [
    filaRg('Mora', fmt0(masMora.md.moraSaldo)),
    filaRg('Parada', fmt0(masMora.md.parada)),
    filaRg('Se mueve', fmt0(masMora.md.mov)),
    filaRg('Saldo real', fmt0(masMora.md.saldoReal)),
    `<div class="rg-row"><span><a href="/cartera/${masMora.id}/mora">Ver sus clientes en mora</a></span><b></b></div>`,
  ].join('') : '';
  const detAlertaParada = masParada ? listaClientesRg(conCartera(masParada, masParada.md.listas.parada)) : '';
  const detAlertaSana = masSana ? [
    filaRg('Saldo', fmt0(masSana.md.saldoTotal)),
    filaRg('Mora', fmt0(masSana.md.moraSaldo)),
    filaRg('Saldo real', fmt0(masSana.md.saldoReal)),
    filaRg('Clientes en mora', String(masSana.md.moraClientes)),
  ].join('') : '';
  const detCajas = cajasViejas.map(x => filaRg(esc(x.nombre), 'abierta desde el ' + fmtFechaCorta(x.caja.day_key))).join('');
  const chev = '<span class="rg-chev">▾</span>';
  const reporteHtml = `<div class="rg-wrap">
      <div class="rg-titulo">Reporte general</div>
      <p class="rg-sub">Semana en curso · Cartera General</p>
      <button type="button" class="rg-hero" data-rg="saldo">
        <span class="rg-hero-lab">SALDO POR RECAUDAR</span>
        <span class="rg-hero-num">${fmt0(T.saldo)}</span>
        <span class="rg-hero-pill">Real sin mora: <b>${fmt0(T.saldo - T.moraSaldo)}</b></span>
        ${chev}
      </button>
      <div class="rg-det" id="rg-det-saldo" hidden>${detSaldo}</div>
      <div class="rg-grid">
        <button type="button" class="rg-tile" data-rg="cobrado">
          <span class="rg-lab">COBRADO ESTA SEMANA</span>
          <span class="rg-num">${fmt0(semL.recaudado)}</span>
          <span class="rg-sub2">Capital ${fmt0(semL.capital)} · Interés ${fmt0(semL.interes)}</span>
        </button>
        <button type="button" class="rg-tile" data-rg="desemb">
          <span class="rg-lab">DESEMBOLSADO</span>
          <span class="rg-num">${fmt0(TD.desemb)}</span>
          <span class="rg-sub2">${TD.desembN} créditos esta semana</span>
        </button>
        <button type="button" class="rg-tile rg-roja" data-rg="mora">
          <span class="rg-lab">MORA TOTAL</span>
          <span class="rg-num">${fmt0(T.moraSaldo)}</span>
          <span class="rg-sub2">${moraClientesTot} clientes en mora</span>
        </button>
        <button type="button" class="rg-tile" data-rg="clientes">
          <span class="rg-lab">CLIENTES ACTIVOS</span>
          <span class="rg-num">${T.activos}</span>
          <span class="rg-sub2">${T.nuevos} nuevos · ${T.terminados} terminaron</span>
        </button>
      </div>
      <div class="rg-det" id="rg-det-cobrado" hidden>${detCobrado}</div>
      <div class="rg-det" id="rg-det-desemb" hidden>${detDesemb}</div>
      <div class="rg-det" id="rg-det-mora" hidden>${detMora}</div>
      <div class="rg-det" id="rg-det-clientes" hidden>${detClientes}</div>
      <div class="rg-moracard">
        <div class="rg-moratit">¿Cómo está la mora?</div>
        ${T.moraSaldo > 0 ? `
        <div class="rg-barra"><span class="rg-seg-mov" style="width:${pctMov}%"></span><span class="rg-seg-par" style="width:${100 - pctMov}%"></span></div>
        <div class="rg-leyendas">
          <button type="button" class="rg-ley rg-ley-mov" data-rg="mov">
            <span class="rg-ley-tit">Se está moviendo</span>
            <span class="rg-ley-num">${fmt0(TD.mov)} · ${TD.movN} clientes · ${pctMov}%</span>
          </button>
          <button type="button" class="rg-ley rg-ley-par" data-rg="parada">
            <span class="rg-ley-tit">Parada</span>
            <span class="rg-ley-num">${fmt0(TD.parada)} · ${TD.paradaN} clientes</span>
          </button>
        </div>` : '<p class="rg-vacio">Sin mora: todos los clientes van al corriente.</p>'}
      </div>
      <div class="rg-det" id="rg-det-mov" hidden>${listaClientesRg(listaMov)}</div>
      <div class="rg-det" id="rg-det-parada" hidden>${listaClientesRg(listaParada)}</div>
      <div class="rg-obstit">En observación</div>
      ${masMora && T.moraSaldo > 0 ? `
      <button type="button" class="rg-alerta rg-al-roja" data-rg="alerta-mora">
        <span class="rg-punto"></span>
        <span class="rg-al-txt"><span class="rg-al-tit">${esc(masMora.nombre)} · mora más alta</span>
        <span class="rg-al-sub">${masMora.md.pctMora.toFixed(1)}% de mora · ${fmt0(masMora.md.moraSaldo)}</span></span>${chev}
      </button>
      <div class="rg-det" id="rg-det-alerta-mora" hidden>${detAlertaMora}</div>` : ''}
      ${TD.parada > 0 && masParada && masParada.md.parada > 0 ? `
      <button type="button" class="rg-alerta rg-al-roja" data-rg="alerta-parada">
        <span class="rg-punto"></span>
        <span class="rg-al-txt"><span class="rg-al-tit">Mora parada concentrada en ${esc(masParada.nombre)}</span>
        <span class="rg-al-sub">${fmt0(masParada.md.parada)} sin pago en 30 días</span></span>${chev}
      </button>
      <div class="rg-det" id="rg-det-alerta-parada" hidden>${detAlertaParada}</div>` : ''}
      ${critT.n > 0 ? `
      <button type="button" class="rg-alerta rg-al-ambar" data-rg="alerta-crit">
        <span class="rg-punto"></span>
        <span class="rg-al-txt"><span class="rg-al-tit">${critT.n} clientes críticos</span>
        <span class="rg-al-sub">2 o más faltas · ${fmt0(critT.s)} de saldo</span></span>${chev}
      </button>
      <div class="rg-det" id="rg-det-alerta-crit" hidden>${listaClientesRg(listaCrit)}</div>` : ''}
      ${cajasViejas.length ? `
      <button type="button" class="rg-alerta rg-al-ambar" data-rg="alerta-cajas">
        <span class="rg-punto"></span>
        <span class="rg-al-txt"><span class="rg-al-tit">${cajasViejas.length} caja${cajasViejas.length === 1 ? '' : 's'} abierta${cajasViejas.length === 1 ? '' : 's'} de días anteriores</span>
        <span class="rg-al-sub">Los pagos que se registren caen en esa fecha</span></span>${chev}
      </button>
      <div class="rg-det" id="rg-det-alerta-cajas" hidden>${detCajas}</div>` : ''}
      ${masSana ? `
      <button type="button" class="rg-alerta rg-al-verde" data-rg="alerta-sana">
        <span class="rg-punto"></span>
        <span class="rg-al-txt"><span class="rg-al-tit">${esc(masSana.nombre)} · la cartera más sana</span>
        <span class="rg-al-sub">${masSana.md.pctMora.toFixed(1)}% de mora</span></span>${chev}
      </button>
      <div class="rg-det" id="rg-det-alerta-sana" hidden>${detAlertaSana}</div>` : ''}
      <div class="actions-row"><a class="btn" href="/cartera-general/reporte.pdf">Descargar reporte en PDF</a></div>
    </div>
    `;
  const totales = {
    saldo: T.saldo, moraSaldo: T.moraSaldo,
    pctMora: T.saldo > 0 ? (T.moraSaldo / T.saldo) * 100 : 0,
    parada: TD.parada, paradaN: TD.paradaN, mov: TD.mov, movN: TD.movN,
    saldoReal: T.saldo - T.moraSaldo, desemb: TD.desemb, desembN: TD.desembN,
  };
  return { detalles, TD, reporteHtml, sobresaliente, observacion, porAsesor, totales };
}

app.get('/cartera-general/reporte.pdf', auth.requireAdmin, async (req, res) => {
  const portfolios = db.prepare('SELECT * FROM portfolios ORDER BY id').all();
  const T = { saldo: 0, moraSaldo: 0, activos: 0, nuevos: 0, terminados: 0 };
  for (const p of portfolios) {
    const d = stats.diaDeTrabajo(p.id) || todayKey();
    const s = stats.statsCartera(p, d);
    const sem = stats.semanaActual(p.id);
    T.saldo += s.saldoPorRecaudar; T.moraSaldo += s.moraSaldoCents;
    T.activos += s.conteos.activos; T.nuevos += sem.nuevos || 0; T.terminados += sem.terminados || 0;
  }
  const datos = reporteGeneralDatos(T);
  const sinTags = t => t.replace(/<\/?b>/g, '');
  const buf = await pdfs.reporteGeneralPDF({
    fechaLarga: fmtFechaLarga(todayKey()),
    sobresaliente: datos.sobresaliente.map(sinTags),
    observacion: datos.observacion.map(sinTags),
    porAsesor: datos.porAsesor,
    detalles: datos.detalles,
    totales: datos.totales,
  });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="reporte-general-${todayKey()}.pdf"`);
  res.send(buf);
});


app.get('/cartera-general/inicio', auth.requireAdmin, (req, res) => {
  const portfolios = db.prepare('SELECT * FROM portfolios ORDER BY id').all();
  const T = { recaudado: 0, capitalCobrado: 0, interesCobrado: 0, saldo: 0, capital: 0, interes: 0, moraSaldo: 0, moraClientes: 0, activos: 0, pagaron: 0, esperados: 0, nuevos: 0, terminados: 0 };
  for (const p of portfolios) {
    const d = stats.diaDeTrabajo(p.id) || todayKey();
    const s = stats.statsCartera(p, d);
    const sem = stats.semanaActual(p.id);
    T.recaudado += s.recaudado; T.capitalCobrado += s.capitalCobrado; T.interesCobrado += s.interesCobrado;
    T.saldo += s.saldoPorRecaudar; T.capital += s.capitalPorRecaudar; T.interes += s.interesPorRecaudar;
    T.moraSaldo += s.moraSaldoCents; T.moraClientes += s.moraClientes;
    T.activos += s.conteos.activos; T.pagaron += s.conteos.pagaronClientes; T.esperados += s.conteos.esperados;
    T.nuevos += sem.nuevos || 0; T.terminados += sem.terminados || 0;
  }
  const { detalles, TD, reporteHtml } = reporteGeneralDatos(T);
  const pctMoraG = T.saldo > 0 ? (T.moraSaldo / T.saldo) * 100 : 0;
  // Graficas globales: clientes por semana (snapshots sumados) y
  // clientes en mora por semana (mora_semanal sumada + punto en vivo)
  const semCli = db.prepare('SELECT week_start AS ws, SUM(activos) AS n FROM weekly_snapshots GROUP BY week_start ORDER BY week_start DESC LIMIT 6').all().reverse();
  let grafClientes = '';
  if (semCli.length) {
    const maxA = Math.max(...semCli.map(w => w.n), 1);
    grafClientes = `<h3 class="graf-tit">${ico('clientes')} Clientes por semana</h3>
    <div class="grafica-mora">${semCli.map(w => `
      <div class="gm-col">
        <div class="gm-val">${w.n}</div>
        <div class="gm-track"><div class="gm-barra azul" style="height:${Math.max(6, (w.n / maxA) * 100).toFixed(0)}%"></div></div>
        <div class="gm-sem">${fmtFechaCorta(w.ws)}</div>
      </div>`).join('')}</div>`;
  }
  const semMora = db.prepare('SELECT week_start AS ws, SUM(clientes_mora) AS n FROM mora_semanal GROUP BY week_start ORDER BY week_start DESC LIMIT 5').all().reverse();
  const wsActual = weekStartKey(todayKey());
  const puntosMora = semMora.map(w => ({ ws: w.ws, n: w.n }));
  if (wsActual && (!puntosMora.length || puntosMora[puntosMora.length - 1].ws !== wsActual)) {
    puntosMora.push({ ws: wsActual, n: T.moraClientes });
  }
  let grafMora = '';
  if (puntosMora.length) {
    const maxM = Math.max(...puntosMora.map(w => w.n), 1);
    grafMora = `<h3 class="graf-tit">${ico('alerta')} Clientes en mora por semana</h3>
    <div class="grafica-mora">${puntosMora.map(w => `
      <div class="gm-col">
        <div class="gm-val">${w.n}</div>
        <div class="gm-track"><div class="gm-barra" style="height:${Math.max(w.n > 0 ? 6 : 0, (w.n / maxM) * 100).toFixed(0)}%"></div></div>
        <div class="gm-sem">${fmtFechaCorta(w.ws)}</div>
      </div>`).join('')}</div>`;
  }
  if (grafMora) grafMora = `<a class="graf-link" href="/resumen-carteras">${grafMora}<div class="graf-hint">Toca la gráfica para ver la mora por cartera</div></a>`;
  res.send(layout(req, 'Inicio · Cartera general', `
    ${pageHero('Cartera general', 'Todas las carteras juntas · ' + esc(fmtFechaLarga(todayKey())))}
    ${reporteHtml}
    ${(grafMora || grafClientes) ? `<div class="card"><h2>${ico('grafica-subida')} Gráficas</h2>${grafMora}${grafClientes}</div>` : ''}
    <div class="card corte-hero"><img class="marca-agua" src="/logo-rv-marca-agua.png" alt=""><div class="ch-label">SE COBRÓ HOY</div><div class="ch-monto">${fmtMoney(T.recaudado)}</div><div class="ch-grid"><div><span>Capital</span><b>${fmtMoney(T.capitalCobrado)}</b></div><div><span>Interés</span><b>${fmtMoney(T.interesCobrado)}</b></div></div></div>
    <div class="card corte-hero"><img class="marca-agua" src="/logo-rv-marca-agua.png" alt=""><div class="ch-label">SALDO POR RECAUDAR</div><div class="ch-monto">${fmtMoney(T.saldo)}</div><div class="ch-grid"><div><span>Capital</span><b>${fmtMoney(T.capital)}</b></div><div><span>Interés</span><b>${fmtMoney(T.interes)}</b></div></div></div>
    <div class="card">
      <h2>${ico('info')} Información general</h2>
      <div class="rc-rows">
        <div class="drow"><span>Mora total</span><b class="mora-txt">${fmtMoney(T.moraSaldo)} · ${pctMoraG.toFixed(1)}% · ${T.moraClientes} clientes</b></div>
        <div class="drow"><span>Clientes activos</span><b>${T.activos}</b></div>
        <div class="drow"><span>Esta semana</span><b>${T.nuevos} nuevos · ${T.terminados} terminados</b></div>
        <div class="drow"><span>Pagos hoy</span><b>${T.pagaron} de ${T.esperados}</b></div>
      </div>
    </div>
    <div class="card">
      <h2>${ico('cobros')} Semana y mora a detalle</h2>
      <div class="rc-rows">
        <div class="drow"><span>Desembolsos esta semana</span><b>${fmtMoney(TD.desemb)} · ${TD.desembN} créditos</b></div>
        <div class="drow"><span>Mora parada</span><b class="mora-txt">${fmtMoney(TD.parada)} · ${TD.paradaN} clientes</b></div>
        <div class="drow"><span>Mora que se mueve</span><b>${fmtMoney(TD.mov)} · ${TD.movN} clientes</b></div>
        <div class="drow"><span>Saldo real (sin mora)</span><b>${fmtMoney(T.saldo - T.moraSaldo)}</b></div>
      </div>
      ${detalles.map(x => `<h3 class="graf-tit">${esc(x.nombre)}</h3>
      <div class="rc-rows">
        <div class="drow"><span>Desembolsos esta semana</span><b>${fmtMoney(x.ds.total)}${x.ds.n ? ` · ${x.ds.n} créditos` : ''}</b></div>
        <div class="drow"><span>Mora</span><b class="mora-txt">${fmtMoney(x.md.moraSaldo)} · ${x.md.moraClientes} clientes</b></div>
        <div class="drow"><span>— parada</span><b>${fmtMoney(x.md.parada)} · ${x.md.paradaN} clientes</b></div>
        <div class="drow"><span>— que se mueve</span><b>${fmtMoney(x.md.mov)} · ${x.md.movN} clientes</b></div>
        <div class="drow"><span>Saldo real (sin mora)</span><b>${fmtMoney(x.md.saldoReal)}</b></div>
      </div>`).join('')}
    </div>
    <div class="card apartados-card">
      <h2>${ico('carteras')} Apartados</h2>
      <a class="apartado-row" href="/cartera-general"><span class="ap-ico">${ico('ventas')}</span><span>Ventas de todas las carteras</span><b>›</b></a>
      <a class="apartado-row" href="/resumen-carteras"><span class="ap-ico">${ico('resumen')}</span><span>Resumen de carteras</span><b>›</b></a>
      <a class="apartado-row" href="/cartera-general"><span class="ap-ico">${ico('campana')}</span><span>Clientes por terminar</span><b>›</b></a>
    </div>
  `));
});

// ================= Inicio de la cartera (solo maestra) =================
app.get('/cartera/:id/inicio', auth.requireAdmin, (req, res) => {
  const portfolio = db.prepare('SELECT * FROM portfolios WHERE id = ?').get(req.params.id);
  if (!portfolio) return res.redirect('/carteras');
  const day = stats.diaDeTrabajo(portfolio.id) || todayKey();
  const s = stats.statsCartera(portfolio, day);
  const sem = stats.semanaActual(portfolio.id);
  const nPorTerminar = clientesPorTerminar(portfolio.id).length;
  const ds = stats.desembolsosSemanaLunes(portfolio.id);
  const md = stats.moraDetalle(portfolio, day);
  // Graficas: mora por semana (ultimas 6) y clientes por semana
  let grafMora = '';
  try {
    const r = stats.resumenAsesor(portfolio.id, day);
    const semanas = (r.semanas || []).slice(-6);
    if (semanas.length) {
      const maxPct = Math.max(...semanas.map(w => w.pctMora), 1);
      grafMora = `<h3 class="graf-tit">${ico('alerta')} Mora por semana</h3>
      <div class="grafica-mora">${semanas.map(w => `
        <div class="gm-col">
          <div class="gm-val">${w.pctMora.toFixed(1)}%</div>
          <div class="gm-track"><div class="gm-barra" style="height:${Math.max(w.pctMora > 0 ? 6 : 0, (w.pctMora / maxPct) * 100).toFixed(0)}%"></div></div>
          <div class="gm-sem">${fmtFechaCorta(w.weekStart)}</div>
        </div>`).join('')}</div>`;
    }
  } catch (e) { grafMora = ''; }
  let grafClientes = '';
  const hist = stats.historialSemanas(portfolio.id).slice(0, 6).reverse();
  if (hist.length) {
    const maxA = Math.max(...hist.map(w => w.activos), 1);
    grafClientes = `<h3 class="graf-tit">${ico('clientes')} Clientes por semana</h3>
    <div class="grafica-mora">${hist.map(w => `
      <div class="gm-col">
        <div class="gm-val">${w.activos}</div>
        <div class="gm-track"><div class="gm-barra azul" style="height:${Math.max(6, (w.activos / maxA) * 100).toFixed(0)}%"></div></div>
        <div class="gm-sem">${fmtFechaCorta(w.weekStart)}</div>
      </div>`).join('')}</div>`;
  }
  if (grafMora) grafMora = `<a class="graf-link" href="/cartera/${portfolio.id}/mora">${grafMora}<div class="graf-hint">Toca la gráfica para ver los clientes en mora</div></a>`;
  res.send(layout(req, `Inicio · ${portfolio.name}`, `
    ${pageHero(esc(portfolio.name), 'Asesor: ' + esc(asesorDeCartera(portfolio.id)) + ' · ' + esc(fmtFechaLarga(day)))}
    ${(grafMora || grafClientes) ? `<div class="card"><h2>${ico('grafica-subida')} Gráficas</h2>${grafMora}${grafClientes}</div>` : ''}
    <div class="card corte-hero"><img class="marca-agua" src="/logo-rv-marca-agua.png" alt=""><div class="ch-label">SE COBRÓ HOY</div><div class="ch-monto">${fmtMoney(s.recaudado)}</div><div class="ch-grid"><div><span>Capital</span><b>${fmtMoney(s.capitalCobrado)}</b></div><div><span>Interés</span><b>${fmtMoney(s.interesCobrado)}</b></div></div></div>
    <div class="card corte-hero"><img class="marca-agua" src="/logo-rv-marca-agua.png" alt=""><div class="ch-label">SALDO POR RECAUDAR</div><div class="ch-monto">${fmtMoney(s.saldoPorRecaudar)}</div><div class="ch-grid"><div><span>Capital</span><b>${fmtMoney(s.capitalPorRecaudar)}</b></div><div><span>Interés</span><b>${fmtMoney(s.interesPorRecaudar)}</b></div></div></div>
    <div class="card">
      <h2>${ico('info')} Información de la cartera</h2>
      <div class="rc-rows">
        <div class="drow"><span>Mora</span><b class="mora-txt">${fmtMoney(s.moraSaldoCents)} · ${s.pctMoraSaldo.toFixed(1)}% · ${s.moraClientes} clientes</b></div>
        <div class="drow"><span>Desembolsos esta semana</span><b>${fmtMoney(ds.total)}${ds.n ? ` · ${ds.n} créditos` : ''}</b></div>
        <div class="drow"><span>Mora parada</span><b class="mora-txt">${fmtMoney(md.parada)} · ${md.paradaN} clientes</b></div>
        <div class="drow"><span>Mora que se mueve</span><b>${fmtMoney(md.mov)} · ${md.movN} clientes</b></div>
        <div class="drow"><span>Saldo real (sin mora)</span><b>${fmtMoney(md.saldoReal)}</b></div>
        <div class="drow"><span>Clientes activos</span><b>${s.conteos.activos}</b></div>
        <div class="drow"><span>Esta semana</span><b>${sem.nuevos || 0} nuevos · ${sem.terminados || 0} terminados</b></div>
        <div class="drow"><span>Pagos hoy</span><b>${s.conteos.pagaronClientes} de ${s.conteos.esperados}</b></div>
      </div>
    </div>
    <div class="card apartados-card">
      <h2>${ico('carteras')} Apartados</h2>
      <a class="apartado-row" href="/cartera/${portfolio.id}/corte"><span class="ap-ico">${ico('caja')}</span><span>Corte del día</span><b>›</b></a>
      <a class="apartado-row" href="/cartera/${portfolio.id}/resumen"><span class="ap-ico">${ico('bitacora')}</span><span>Resumen del día</span><b>›</b></a>
      <a class="apartado-row" href="/cartera/${portfolio.id}/semana"><span class="ap-ico">${ico('cobros')}</span><span>Clientes por semana</span><b>›</b></a>
      <a class="apartado-row" href="/cartera/${portfolio.id}/lista"><span class="ap-ico">${ico('impresora')}</span><span>Lista imprimible</span><b>›</b></a>
      <a class="apartado-row" href="/cartera/${portfolio.id}/por-terminar"><span class="ap-ico">${ico('campana')}</span><span>Clientes por terminar</span><b>${nPorTerminar} ›</b></a>
    </div>
    ${cortesDeCarteraHtml(portfolio, true)}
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
      <h3>${esc(u.display_name)} <span class="muted">(${esc(u.username)})</span> ${u.role === 'admin' ? '<span class="chip warn">Maestra</span>' : '<span class="chip neutral">Asesor</span>'} ${u.role !== 'admin' && u.puede_condonar ? '<span class="chip ok">Puede condonar</span>' : ''} ${u.active ? '' : '<span class="chip bad">Desactivado</span>'}</h3>
      ${u.role !== 'admin' ? `<form method="post" action="/admin/usuarios/${u.id}/carteras">${csrfField(req)}<div class="checks">${checks}</div><button class="btn small" type="submit">Guardar carteras</button></form>` : '<p class="muted">La cuenta maestra ve todas las carteras.</p>'}
      <div class="actions-row">
        <form method="post" action="/admin/usuarios/${u.id}/clave" class="inline">${csrfField(req)}<input type="text" name="password" placeholder="Nueva contraseña" required minlength="6"><button class="btn small" type="submit">Restablecer contraseña</button></form>
        <form method="post" action="/admin/usuarios/${u.id}/activar" class="inline">${csrfField(req)}<button class="btn small ${u.active ? 'danger' : 'primary'}" type="submit">${u.active ? 'Desactivar' : 'Activar'}</button></form>
        ${u.role !== 'admin' ? `<form method="post" action="/admin/usuarios/${u.id}/condonar-permiso" class="inline">${csrfField(req)}<button class="btn small" type="submit">${u.puede_condonar ? 'Quitar permiso de condonar' : 'Permitir condonar'}</button></form>` : ''}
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
  const info = db.prepare('INSERT INTO users (username, display_name, role, password_hash, puede_condonar) VALUES (?, ?, ?, ?, 1)')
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
// Permiso individual de condonar (Víctor, 2026-12-04): la cuenta maestra
// lo da o lo quita por asesor desde Administración. Junior lo estrenó
// para poder cuadrar su caja; el permiso se guarda en users.puede_condonar.
app.post('/admin/usuarios/:id/condonar-permiso', auth.requireAdmin, (req, res) => {
  const uid = Number(req.params.id);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
  if (!u || u.role === 'admin') return res.redirect(back('/admin', { err: 'Usuario no válido.' }));
  const nuevo = u.puede_condonar ? 0 : 1;
  db.prepare('UPDATE users SET puede_condonar = ? WHERE id = ?').run(nuevo, uid);
  logActividad(req.user, nuevo ? 'Dio permiso de condonar' : 'Quitó permiso de condonar', u.display_name, {});
  res.redirect(back('/admin', { msg: nuevo ? `${u.display_name} ya puede condonar.` : `${u.display_name} ya no puede condonar.` }));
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
