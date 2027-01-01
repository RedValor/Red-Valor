'use strict';
const db = require('./db');
const { todayKey, weekStartKey, addDaysKey } = require('./util');

// Clientes activos al inicio del día: no terminaron antes de ese día.
function clientesActivosAlInicio(portfolioId, dayKey) {
  return db.prepare(
    `SELECT * FROM clients WHERE portfolio_id = ?
       AND (termino_day_key IS NULL OR termino_day_key >= ?)
     ORDER BY cuotas_restantes ASC, name ASC`
  ).all(portfolioId, dayKey);
}
function clientesActivos(portfolioId) {
  return db.prepare(
    `SELECT * FROM clients WHERE portfolio_id = ? AND termino_day_key IS NULL
     ORDER BY cuotas_restantes ASC, name ASC`
  ).all(portfolioId);
}
function clientesTerminados(portfolioId) {
  return db.prepare(
    `SELECT * FROM clients WHERE portfolio_id = ? AND termino_day_key IS NOT NULL
     ORDER BY termino_day_key DESC, name ASC`
  ).all(portfolioId);
}
function pagosDelDia(portfolioId, dayKey) {
  return db.prepare(
    `SELECT p.*, c.name AS client_name, c.cuota_cents AS client_cuota, u.display_name AS autor_nombre, u.role AS autor_rol FROM payments p JOIN clients c ON c.id = p.client_id
     LEFT JOIN users u ON u.id = p.user_id
     WHERE p.portfolio_id = ? AND p.day_key = ? ORDER BY p.id ASC`
  ).all(portfolioId, dayKey);
}
function marcasDelDia(portfolioId, dayKey) {
  return db.prepare(
    `SELECT n.*, c.name AS client_name, c.cuota_cents AS client_cuota, c.saldo_cents AS client_saldo
     FROM no_payments n JOIN clients c ON c.id = n.client_id
     WHERE n.portfolio_id = ? AND n.day_key = ? ORDER BY c.name ASC`
  ).all(portfolioId, dayKey);
}
function desembolsosDelDia(portfolioId, dayKey) {
  return db.prepare(
    `SELECT d.*, c.name AS client_name FROM disbursements d JOIN clients c ON c.id = d.client_id
     WHERE d.portfolio_id = ? AND d.day_key = ? ORDER BY d.id ASC`
  ).all(portfolioId, dayKey);
}
// Condonaciones del día: bajan la deuda del cliente pero ese dinero nunca
// entró, así que NO forman parte de pagos, recaudado ni caja. Se consultan
// aparte solo para mostrarlas en el Corte y en el estado de cuenta.
function condonacionesDelDia(portfolioId, dayKey) {
  return db.prepare(
    `SELECT cd.*, c.name AS client_name, u.display_name AS user_name FROM condonaciones cd JOIN clients c ON c.id = cd.client_id
     LEFT JOIN users u ON u.id = cd.user_id
     WHERE cd.portfolio_id = ? AND cd.day_key = ? ORDER BY cd.id ASC`
  ).all(portfolioId, dayKey);
}
// Adelantos de un día: marcas de control (sin dinero) registradas ESE
// día de caja. La marca cubre al cliente EL MISMO DÍA en que se registra
// (corrección de Víctor, 2026-12-02: «el que no paga es el del día que
// está abierto la caja, no el siguiente»): ese día el cliente queda
// CUBIERTO («Pagado con adelanto»): su cuota sale de lo esperado, no
// cuenta como sin registrar ni como no pago, y su saldo NO se mueve (el
// adelanto es solo control, sin dinero). La marca no se arrastra a
// ningún día posterior: pasado su día queda solo como nota histórica.
// Las columnas estado/applied_day_key son del modelo anterior (la marca
// se aplicaba al abrir la siguiente caja) y ya NO se usan.
function adelantosDelDia(portfolioId, dayKey) {
  return db.prepare(
    `SELECT a.*, c.name AS client_name FROM adelantos a JOIN clients c ON c.id = a.client_id
     WHERE a.portfolio_id = ? AND a.day_key = ? ORDER BY a.id ASC`
  ).all(portfolioId, dayKey);
}
function diaCerrado(portfolioId, dayKey) {
  return !!db.prepare('SELECT 1 AS ok FROM day_closes WHERE portfolio_id = ? AND day_key = ?').get(portfolioId, dayKey);
}
// ================= Cajas explícitas por cartera (Víctor, 2026-12-02) =================
// La caja de cada cartera la abre y la cierra SOLO la cuenta maestra. El
// día de trabajo de la cartera es el day_key de su caja abierta: la caja
// no rueda a medianoche, así que ese sigue siendo «el día» aunque el
// calendario ya marque otra fecha. Sin caja abierta no hay día de
// trabajo (null) y no se puede registrar nada en esa cartera.
function cajaAbierta(portfolioId) {
  return db.prepare('SELECT * FROM cajas WHERE portfolio_id = ? AND closed_at IS NULL ORDER BY id DESC LIMIT 1')
    .get(portfolioId) || null;
}
function diaDeTrabajo(portfolioId) {
  const c = cajaAbierta(portfolioId);
  return c ? c.day_key : null;
}
function cajaDelDia(portfolioId, dayKey) {
  return db.prepare('SELECT * FROM cajas WHERE portfolio_id = ? AND day_key = ? ORDER BY id DESC LIMIT 1')
    .get(portfolioId, dayKey) || null;
}
// La caja más reciente de la cartera (la abierta si la hay; si no, la
// última que se cerró), o null si la cartera nunca ha tenido caja. La usa
// el panel «Resumen de carteras» para mostrar el resumen de la última
// caja cuando está cerrada.
function ultimaCaja(portfolioId) {
  return db.prepare('SELECT * FROM cajas WHERE portfolio_id = ? ORDER BY id DESC LIMIT 1')
    .get(portfolioId) || null;
}
function nombreUsuario(userId) {
  if (!userId) return null;
  const u = db.prepare('SELECT display_name, username FROM users WHERE id = ?').get(userId);
  return u ? (u.display_name || u.username) : null;
}
// Apertura de un día de una cartera (tabla cajas): a qué hora abrió
// Víctor la caja de ese día y quién la abrió. Devuelve null si ese día
// no tuvo caja (los días anteriores a esta función quedan así: su
// apertura se muestra «sin registro», nunca se inventa una hora).
function aperturaDelDia(portfolioId, dayKey) {
  const row = cajaDelDia(portfolioId, dayKey);
  if (!row) return null;
  return { opened_at: row.opened_at, usuario: nombreUsuario(row.opened_by) };
}
// Cierre del día de una cartera (tabla day_closes): hora exacta y quién
// cerró. Los cierres viejos no guardaron el usuario en day_closes: se
// busca en la bitácora, en el evento «Cerró el día» de esa cartera dentro
// de ese día (el día de Chihuahua va de las 06:00 UTC a las 06:00 UTC del
// día siguiente, igual que la página de bitácora).
function cierreDelDia(portfolioId, dayKey) {
  const row = db.prepare('SELECT * FROM day_closes WHERE portfolio_id = ? AND day_key = ?').get(portfolioId, dayKey);
  if (!row) {
    // Sin corte registrado pero con la caja de ese día cerrada (no debería
    // pasar: cerrar marca ambas cosas; queda como respaldo de lectura).
    const caja = cajaDelDia(portfolioId, dayKey);
    if (caja && caja.closed_at) return { closed_at: caja.closed_at, usuario: nombreUsuario(caja.closed_by) };
    return null;
  }
  let usuario = row.closed_by_name || null;
  if (!usuario && row.closed_by) {
    const u = db.prepare('SELECT display_name FROM users WHERE id = ?').get(row.closed_by);
    usuario = (u && u.display_name) || null;
  }
  if (!usuario) {
    const act = db.prepare(
      `SELECT user_id, username FROM actividad
       WHERE accion = 'Cerró el día' AND portfolio_id = ? AND ts >= ? AND ts < ?
       ORDER BY id ASC LIMIT 1`
    ).get(portfolioId, `${dayKey} 06:00:00`, `${addDaysKey(dayKey, 1)} 06:00:00`);
    if (act) {
      const u = act.user_id ? db.prepare('SELECT display_name FROM users WHERE id = ?').get(act.user_id) : null;
      usuario = (u && u.display_name) || act.username || null;
    }
  }
  return { closed_at: row.closed_at, usuario };
}

// Estadísticas completas de una cartera para un día (conciliación incluida).
function statsCartera(portfolio, dayKey) {
  const pid = portfolio.id;
  const activosInicio = clientesActivosAlInicio(pid, dayKey);
  const pagos = pagosDelDia(pid, dayKey);
  const marcas = marcasDelDia(pid, dayKey);
  const desembolsos = desembolsosDelDia(pid, dayKey);
  const activosAhora = clientesActivos(pid);
  const terminados = clientesTerminados(pid);
  const terminadosHoy = terminados.filter(c => c.termino_day_key === dayKey);
  const condonaciones = condonacionesDelDia(pid, dayKey);
  const condonadoCents = condonaciones.reduce((s, cd) => s + cd.amount_cents, 0);
  // Clientes cuyo crédito terminó ESE día por una condonación total: esa
  // venta ya quedó cerrada (Víctor, 2026-12-01), así que no cuentan como
  // «sin registrar» en ningún lado ni su cuota entra en lo esperado del
  // día, con el mismo criterio que quien desembolsó hoy.
  const condonadosTotalHoy = terminadosHoy.filter(c => c.termino_motivo === 'condonacion');

  const sumaCuotasInicio = activosInicio.reduce((s, c) => s + c.cuota_cents, 0);
  const deltaDesembolsos = desembolsos.reduce((s, d) => s + (d.cuota_cents - (d.prev_cuota_cents || 0)), 0);
  const seIbaARecuperar = sumaCuotasInicio - deltaDesembolsos;
  const ajusteDesembolsos = desembolsos.reduce((s, d) => s + (d.prev_cuota_cents || 0), 0);
  // Cuotas que dejan de esperarse por las ventas condonadas hoy: solo las
  // de clientes activos al inicio del día que no pagaron ni desembolsaron
  // hoy (si pagó, su cuota sí se esperaba y se cobró; si desembolsó, su
  // cuota ya salió de lo esperado con el ajuste de desembolsos). Así la
  // conciliación sigue cerrando exacta: la cuota sale de lo esperado y
  // también de «sin registrar» al mismo tiempo.
  const idsActivosInicio = new Set(activosInicio.map(c => c.id));
  const idsConPagoAjuste = new Set(pagos.map(p => p.client_id));
  const idsConDesembolsoAjuste = new Set(desembolsos.map(d => d.client_id));
  const ajusteCondonaciones = condonadosTotalHoy
    .filter(c => idsActivosInicio.has(c.id) && !idsConPagoAjuste.has(c.id) && !idsConDesembolsoAjuste.has(c.id))
    .reduce((s, c) => s + c.cuota_cents, 0);
  // ---------- Adelantos (marca de control, sin dinero) ----------
  // Los registrados HOY cubren HOY: quien tiene su marca hoy NO debía
  // pagar este día, así que su cuota sale de lo esperado con el mismo
  // criterio de los ajustes de arriba (solo si no pagó, no desembolsó
  // ni quedó condonado hoy: en esos casos su cuota ya se trató por otra
  // vía). Así la conciliación sigue cerrando exacta: la cuota sale de
  // lo esperado y el cliente también sale de «sin registrar».
  const adelantos = adelantosDelDia(pid, dayKey);
  const idsCubiertos = new Set(adelantos.map(a => a.client_id));
  const idsCondonadosTotal = new Set(condonadosTotalHoy.map(c => c.id));
  const ajusteAdelantos = activosInicio
    .filter(c => idsCubiertos.has(c.id) && !idsConPagoAjuste.has(c.id) && !idsConDesembolsoAjuste.has(c.id) && !idsCondonadosTotal.has(c.id))
    .reduce((s, c) => s + c.cuota_cents, 0);
  // Monto total cubierto por adelantos hoy: la cuota de TODOS los
  // clientes con marca de adelanto, hayan pagado o no. Es el renglón
  // «Adelantos» del Resumen del corte (Víctor, 2026-12-06): el dinero
  // de esos clientes ya entró antes y hoy no entra, así que el renglón
  // debe mostrar cuánto descuenta de lo esperado; con ajusteAdelantos
  // salía $0 cuando todos los cubiertos además pagaron o fueron
  // condonados, y se veía mal habiendo adelantos en el corte.
  const adelantosCents = activosInicio
    .filter(c => idsCubiertos.has(c.id))
    .reduce((s, c) => s + c.cuota_cents, 0);
  const esperado = seIbaARecuperar - ajusteDesembolsos - ajusteCondonaciones - ajusteAdelantos;

  const recaudado = pagos.reduce((s, p) => s + p.amount_cents, 0);
  // Desglose por forma de pago: cuánto del día entró en efectivo y cuánto
  // por transferencia (los pagos sin dato se cuentan como efectivo).
  const recaudadoTransferencia = pagos.filter(p => p.metodo === 'transferencia').reduce((s, p) => s + p.amount_cents, 0);
  const recaudadoEfectivo = recaudado - recaudadoTransferencia;
  // Reparto de lo cobrado en capital e interés (Víctor, 2026-12-20): cada
  // pago se reparte con el factor fijo del crédito (44% → 1.44), igual
  // que el saldo por recaudar: capital = pago ÷ 1.44; el interés es el
  // resto, para que capital + interés cierre exacto con lo recaudado.
  const capitalCobrado = Math.round(pagos.reduce((s, p) => s + p.amount_cents / 1.44, 0));
  const interesCobrado = recaudado - capitalCobrado;
  const desembolsado = desembolsos.reduce((s, d) => s + d.monto_cents, 0);

  // Adelantos (continuación): un cliente queda «Pagado con adelanto»
  // hoy si su marca se registró hoy y él era cliente activo al inicio
  // del día. El adelanto NO es dinero: lo recuperado del día es solo lo
  // recaudado en pagos.
  const pagoPorCliente = {};
  for (const p of pagos) pagoPorCliente[p.client_id] = (pagoPorCliente[p.client_id] || 0) + p.amount_cents;
  const pagadosConAdelanto = activosInicio.filter(c => idsCubiertos.has(c.id)).map(c => c.id);
  const idsPagadosConAdelanto = new Set(pagadosConAdelanto);
  const recuperado = recaudado;

  // Quien está cubierto por adelanto hoy no puede contar como «No dio
  // pago»: ese día no le tocaba pagar.
  const sinPago = marcas.filter(m => m.reason === 'sin_pago' && !idsCubiertos.has(m.client_id));
  const moraCents = sinPago.reduce((s, m) => s + m.client_cuota, 0);

  // Semáforo de clientes: faltas («No dio pago») de los últimos 30 días por
  // cliente. 1 falta = atrasado (amarillo); 2 o más = crítico (rojo).
  const faltasPorCliente = {};
  for (const r of db.prepare(
    `SELECT client_id, COUNT(*) AS n FROM no_payments
     WHERE portfolio_id = ? AND reason = 'sin_pago' AND day_key >= ?
     GROUP BY client_id`
  ).all(pid, addDaysKey(dayKey, -30))) {
    faltasPorCliente[r.client_id] = r.n;
  }

  // Mora de la cartera (indicador de la vista de cartera, del menú lateral y
  // de la tarjeta del inicio): los clientes del semáforo (1 o más faltas en
  // los últimos 30 días) cuentan como mora por su SALDO TOTAL actual
  // (capital + interés completo). Es una definición distinta de moraCents
  // (solo la cuota de los marcados hoy «No dio pago»), que es la que usan el
  // Resumen general y la conciliación del día.
  const clientesEnMora = activosAhora.filter(c => (faltasPorCliente[c.id] || 0) >= 1);
  const moraSaldoCents = clientesEnMora.reduce((s, c) => s + c.saldo_cents, 0);
  const moraClientes = clientesEnMora.length;
  // La lista de esos clientes, para la vista «Clientes en mora» (la que
  // abren el menú lateral y el Resumen del día): con su número de faltas
  // y ordenada primero los Críticos (2 o más faltas), luego por más
  // faltas y luego por mayor saldo. Sale del MISMO cálculo del indicador
  // (moraSaldoCents / moraClientes / pctMoraSaldo), así que la vista
  // siempre cuadra con la cifra que ya se muestra.
  const enMora = clientesEnMora
    .map(c => ({ ...c, faltas: faltasPorCliente[c.id] || 0 }))
    .sort((a, b) => ((b.faltas >= 2) - (a.faltas >= 2)) || (b.faltas - a.faltas) || (b.saldo_cents - a.saldo_cents));

  const conPago = new Set(pagos.map(p => p.client_id));
  const conMarca = new Set(marcas.map(m => m.client_id));
  // Quien recibió un desembolso ese día (crédito nuevo o redesembolso) ya
  // quedó atendido: no cuenta como «sin registrar», igual que su cuota no
  // entra en lo esperado del día (ver ajusteDesembolsos).
  const conDesembolso = new Set(desembolsos.map(d => d.client_id));
  // Quien quedó condonado por completo hoy tampoco es «sin registrar»:
  // su venta ya se cerró con la condonación (ver condonadosTotalHoy).
  const conCondonadoTotal = new Set(condonadosTotalHoy.map(c => c.id));
  const sinRegistrar = activosInicio.filter(c => !conPago.has(c.id) && !conMarca.has(c.id) && !conDesembolso.has(c.id) && !conCondonadoTotal.has(c.id) && !idsPagadosConAdelanto.has(c.id));
  const sinRegistrarCents = sinRegistrar.reduce((s, c) => s + c.cuota_cents, 0);

  const saldoPorRecaudar = activosAhora.reduce((s, c) => s + c.saldo_cents, 0);
  const capitalPorRecaudar = Math.round(saldoPorRecaudar / 1.44);
  const interesPorRecaudar = saldoPorRecaudar - capitalPorRecaudar;

  const pctCobrado = esperado > 0 ? (recaudado / esperado) * 100 : 0;
  const pctMora = esperado > 0 ? (moraCents / esperado) * 100 : 0;
  const pctMoraSaldo = saldoPorRecaudar > 0 ? (moraSaldoCents / saldoPorRecaudar) * 100 : 0;

  // Resumen del corte (Víctor, 2026-12-06): la cuenta del día en palabras
  // sencillas para el asesor — se esperaba cobrar (el bruto, antes de
  // descontar condonaciones y adelantos), no entró por no pagos, por
  // cuentas condonadas (solo la CUOTA de cada venta condonada por
  // completo hoy: ajusteCondonaciones; si el cliente pagó y además se le
  // condonó un pago, ese pago sale en lo cobrado y la condonación
  // parcial no toca lo esperado de hoy) y por adelantos (adelantosCents:
  // la cuota de todos los cubiertos hoy), falta lo sin registrar, y el
  // resultado es exactamente lo cobrado. La tarjeta NO fuerza una suma:
  // cada renglón es el número real de su sección (Víctor, 2026-12-06:
  // un primer intento sumaba un renglón calculado de «cuotas pagadas
  // por adelantado» para forzar el cierre y lo rechazó por inventado;
  // lo cobrado incluye pagos que no estaban en lo esperado de hoy —
  // clientes desembolsados ese mismo día y clientes que liquidaron —
  // así que los renglones no forman una resta directa).
  const esperadoBruto = esperado + ajusteCondonaciones + ajusteAdelantos;
  const cobroExtra = recaudado - (esperadoBruto - ajusteCondonaciones - adelantosCents - moraCents - sinRegistrarCents);

  return {
    portfolio,
    dayKey,
    cerrado: diaCerrado(pid, dayKey),
    caja: cajaAbierta(pid),
    apertura: aperturaDelDia(pid, dayKey),
    cierre: cierreDelDia(pid, dayKey),
    activosInicio,
    activosAhora,
    terminados,
    terminadosHoy,
    pagos,
    marcas,
    condonaciones,
    condonadoCents,
    adelantos,
    ajusteAdelantos,
    adelantosCents,
    pagadosConAdelanto,
    recuperado,
    condonadosHoy: condonadosTotalHoy,
    ajusteCondonaciones,
    sinPago,
    desembolsaron: marcas.filter(m => m.reason === 'nuevo_desembolso'),
    desembolsos,
    sinRegistrar,
    sinRegistrarCents,
    faltasPorCliente,
    seIbaARecuperar,
    ajusteDesembolsos,
    esperado,
    esperadoBruto,
    cobroExtra,
    recaudado,
    capitalCobrado,
    interesCobrado,
    recaudadoEfectivo,
    recaudadoTransferencia,
    desembolsado,
    moraCents,
    moraSaldoCents,
    pctMoraSaldo,
    moraClientes,
    enMora,
    saldoPorRecaudar,
    capitalPorRecaudar,
    interesPorRecaudar,
    pctCobrado,
    pctMora,
    conteos: {
      total: activosAhora.length + terminados.length,
      activos: activosAhora.length,
      aVisitar: activosInicio.length,
      visitados: activosInicio.length - sinRegistrar.length,
      terminados: terminados.length,
      terminadosHoy: terminadosHoy.length,
      // «Pagaron» incluye a los pagados con adelanto que no registraron
      // además un pago normal (esos ya cuentan en pagos.length).
      pagaron: pagos.length + pagadosConAdelanto.filter(id => !pagoPorCliente[id]).length,
      // Clientes con pago real hoy y clientes que tocaban hoy según la
      // conciliación (para el «Pagos: X de Y» del Resumen de carteras,
      // Víctor 2026-12-25): el denominador descuenta a quienes hoy
      // desembolsaron, quedaron condonados por completo o cubiertos
      // por adelanto, igual que el esperado en dinero; el numerador
      // cuenta solo pagos de esa misma base (en CF un pago adelantado
      // de un día que no tocaba entra en el recaudo, no en este conteo,
      // para que nunca salga más de cuántos).
      pagaronClientes: [...conPago].filter(id => idsActivosInicio.has(id)).length,
      esperados: activosInicio.length
        - activosInicio.filter(c => conDesembolso.has(c.id)).length
        - condonadosTotalHoy.filter(c => idsActivosInicio.has(c.id) && !idsConPagoAjuste.has(c.id) && !idsConDesembolsoAjuste.has(c.id)).length
        - activosInicio.filter(c => idsCubiertos.has(c.id) && !idsConPagoAjuste.has(c.id) && !idsConDesembolsoAjuste.has(c.id) && !idsCondonadosTotal.has(c.id)).length,
      noDieronPago: sinPago.length,
      sinRegistrar: sinRegistrar.length,
      desembolsaron: desembolsos.length,
      condonadosHoy: condonadosTotalHoy.length,
      conAdelanto: pagadosConAdelanto.length,
    },
  };
}

function resumenGeneral(dayKey) {
  const portfolios = db.prepare('SELECT * FROM portfolios ORDER BY id').all();
  // El «hoy» de cada cartera es el día de su caja abierta (la caja no
  // rueda a medianoche); solo si no tiene caja abierta se usa el día
  // pedido (el calendario). El global suma esos días por cartera.
  const porCartera = portfolios.map(p => statsCartera(p, diaDeTrabajo(p.id) || dayKey));
  const g = {
    name: 'Todas las carteras',
    saldoPorRecaudar: 0, capitalPorRecaudar: 0, interesPorRecaudar: 0,
    seIbaARecuperar: 0, ajusteDesembolsos: 0, ajusteCondonaciones: 0, ajusteAdelantos: 0, esperado: 0, recaudado: 0, capitalCobrado: 0, interesCobrado: 0,
    desembolsado: 0, moraCents: 0, sinRegistrarCents: 0,
    recuperado: 0,
    conteos: { total: 0, activos: 0, aVisitar: 0, visitados: 0, terminados: 0, terminadosHoy: 0, pagaron: 0, pagaronClientes: 0, esperados: 0, noDieronPago: 0, sinRegistrar: 0, desembolsaron: 0, condonadosHoy: 0, conAdelanto: 0 },
  };
  for (const s of porCartera) {
    for (const k of ['saldoPorRecaudar', 'capitalPorRecaudar', 'interesPorRecaudar', 'seIbaARecuperar', 'ajusteDesembolsos', 'ajusteCondonaciones', 'ajusteAdelantos', 'esperado', 'recaudado', 'capitalCobrado', 'interesCobrado', 'desembolsado', 'moraCents', 'sinRegistrarCents', 'recuperado']) {
      g[k] += s[k];
    }
    for (const k of Object.keys(g.conteos)) g.conteos[k] += s.conteos[k];
  }
  g.pctCobrado = g.esperado > 0 ? (g.recaudado / g.esperado) * 100 : 0;
  g.pctMora = g.esperado > 0 ? (g.moraCents / g.esperado) * 100 : 0;
  return { global: g, porCartera };
}

// ================= Clientes por semana (cortes semanales) =================
// Semana = lunes a domingo. Los conteos se pueden reconstruir para cualquier
// semana a partir de clients.created_at (alta del cliente) y
// clients.termino_day_key (cuándo terminó de pagar):
//   activos al cierre = dados de alta a más tardar el domingo de esa semana y
//                       que no hubieran terminado a más tardar ese domingo.
//   nuevos            = altas dentro de la semana.
//   terminados        = termino_day_key dentro de la semana.
function conteosSemana(portfolioId, weekStart) {
  const weekEnd = addDaysKey(weekStart, 6);
  const activos = db.prepare(
    `SELECT COUNT(*) AS n FROM clients WHERE portfolio_id = ?
       AND COALESCE(NULLIF(created_at, ''), '0000-00-00') <= ?
       AND (termino_day_key IS NULL OR termino_day_key > ?)`
  ).get(portfolioId, weekEnd, weekEnd).n;
  const nuevos = db.prepare(
    `SELECT COUNT(*) AS n FROM clients WHERE portfolio_id = ?
       AND created_at >= ? AND created_at <= ?`
  ).get(portfolioId, weekStart, weekEnd).n;
  const terminados = db.prepare(
    `SELECT COUNT(*) AS n FROM clients WHERE portfolio_id = ?
       AND termino_day_key >= ? AND termino_day_key <= ?`
  ).get(portfolioId, weekStart, weekEnd).n;
  return { weekStart, weekEnd, activos, nuevos, terminados };
}

function guardarCorteSemanal(portfolioId, weekStart) {
  const c = conteosSemana(portfolioId, weekStart);
  const previos = db.prepare('SELECT COUNT(*) AS n FROM weekly_snapshots WHERE portfolio_id = ?').get(portfolioId).n;
  db.prepare(`INSERT OR IGNORE INTO weekly_snapshots (portfolio_id, week_start, activos, nuevos, terminados, es_inicial)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(portfolioId, weekStart, c.activos, c.nuevos, c.terminados, previos === 0 ? 1 : 0);
  guardarCorteMora(portfolioId, weekStart);
  return c;
}

// Al primer acceso de un día (o tras cerrar un día) guarda los cortes de todas
// las semanas ya terminadas que aún no tengan corte, para cada cartera. La
// semana en curso NO se guarda: se muestra en vivo. Memorizado por día para no
// repetir el trabajo en cada petición.
let ultimaRevisionSemanal = null;
function ensureWeeklySnapshots(force = false) {
  const hoy = todayKey();
  if (!force && ultimaRevisionSemanal === hoy) return;
  ultimaRevisionSemanal = hoy;
  const semanaActual = weekStartKey(hoy);
  const portfolios = db.prepare('SELECT id FROM portfolios').all();
  for (const p of portfolios) {
    const ultimo = db.prepare('SELECT MAX(week_start) AS w FROM weekly_snapshots WHERE portfolio_id = ?').get(p.id);
    let siguiente;
    if (ultimo && ultimo.w) {
      siguiente = addDaysKey(ultimo.w, 7);
    } else {
      // Sin ningún corte: se empieza en la semana del alta más antigua de la
      // cartera (esa semana queda marcada como inicial).
      const primera = db.prepare("SELECT MIN(created_at) AS f FROM clients WHERE portfolio_id = ? AND created_at IS NOT NULL AND created_at <> ''").get(p.id);
      siguiente = primera && primera.f ? weekStartKey(primera.f) : semanaActual;
    }
    let guard = 0;
    while (siguiente < semanaActual && guard++ < 520) {
      guardarCorteSemanal(p.id, siguiente);
      siguiente = addDaysKey(siguiente, 7);
    }
  }
}

// Semana en curso calculada en vivo + diferencia de activos contra el corte de
// la semana anterior (null si no hay semana anterior con qué comparar).
function semanaActual(portfolioId) {
  const inicio = weekStartKey(todayKey());
  const live = conteosSemana(portfolioId, inicio);
  const previa = db.prepare(
    'SELECT * FROM weekly_snapshots WHERE portfolio_id = ? AND week_start < ? ORDER BY week_start DESC LIMIT 1'
  ).get(portfolioId, inicio);
  return {
    ...live,
    enCurso: true,
    diferencia: previa ? live.activos - previa.activos : null,
  };
}

// Cortes guardados, de la semana más reciente a la más antigua, cada uno con su
// diferencia de activos contra el corte anterior.
function historialSemanas(portfolioId) {
  const rows = db.prepare(
    'SELECT * FROM weekly_snapshots WHERE portfolio_id = ? ORDER BY week_start DESC'
  ).all(portfolioId);
  return rows.map((r, i) => {
    const anterior = rows[i + 1];
    return {
      weekStart: r.week_start,
      weekEnd: addDaysKey(r.week_start, 6),
      activos: r.activos,
      nuevos: r.nuevos,
      terminados: r.terminados,
      esInicial: !!r.es_inicial,
      diferencia: (!r.es_inicial && anterior) ? r.activos - anterior.activos : null,
    };
  });
}

// ============ Mora a una fecha (para el «Resumen de ayer» del asesor) ============
// Mora con la regla del semáforo, calculada como quedó al cierre de un día:
// clientes en mora = activos a ese día con 1 o más faltas («No dio pago») en
// los 30 días anteriores a ese día; % de mora = saldo completo de esos
// clientes ÷ saldo total por recaudar de la cartera a ese día. Los saldos
// son los actuales (la pantalla se abre al día siguiente del cierre, cuando
// aún no cambian); para semanas ya cortadas se usa el corte guardado en
// mora_semanal. Devuelve SOLO conteos y porcentaje: ningún monto en pesos,
// porque esta vista es para el asesor.
function moraAlDia(portfolioId, dayKey) {
  const activos = db.prepare(
    `SELECT * FROM clients WHERE portfolio_id = ?
       AND COALESCE(NULLIF(created_at, ''), '0000-00-00') <= ?
       AND (termino_day_key IS NULL OR termino_day_key > ?)`
  ).all(portfolioId, dayKey, dayKey);
  const faltas = {};
  for (const r of db.prepare(
    `SELECT client_id, COUNT(*) AS n FROM no_payments
     WHERE portfolio_id = ? AND reason = 'sin_pago' AND day_key >= ? AND day_key <= ?
     GROUP BY client_id`
  ).all(portfolioId, addDaysKey(dayKey, -30), dayKey)) {
    faltas[r.client_id] = r.n;
  }
  const enMora = activos.filter(c => (faltas[c.id] || 0) >= 1);
  const moraSaldo = enMora.reduce((s, c) => s + c.saldo_cents, 0);
  const saldoTotal = activos.reduce((s, c) => s + c.saldo_cents, 0);
  return {
    activos: activos.length,
    clientesMora: enMora.length,
    pctMora: saldoTotal > 0 ? (moraSaldo / saldoTotal) * 100 : 0,
  };
}

function guardarCorteMora(portfolioId, weekStart) {
  const m = moraAlDia(portfolioId, addDaysKey(weekStart, 6));
  db.prepare(`INSERT OR IGNORE INTO mora_semanal (portfolio_id, week_start, pct_mora, clientes_mora, activos)
              VALUES (?, ?, ?, ?, ?)`)
    .run(portfolioId, weekStart, m.pctMora, m.clientesMora, m.activos);
  return m;
}

// Mora de una semana (lunes a domingo): el corte guardado si existe; si no,
// se calcula al cierre del domingo de esa semana.
function moraSemana(portfolioId, weekStart) {
  const row = db.prepare('SELECT * FROM mora_semanal WHERE portfolio_id = ? AND week_start = ?').get(portfolioId, weekStart);
  if (row) return { weekStart, pctMora: row.pct_mora, clientesMora: row.clientes_mora, activos: row.activos };
  return { weekStart, ...moraAlDia(portfolioId, addDaysKey(weekStart, 6)) };
}

// Datos de la pantalla «Tu resumen de ayer» del asesor para el día que se
// cerró (cierreDay): clientes en mora y % de mora al cierre, su diferencia
// en puntos contra el cierre de la semana anterior, clientes activos y su
// diferencia, y el % de mora de las últimas 5 semanas (la del cierre es la
// última) para la gráfica de barras. Sin ningún monto en pesos.
function resumenAsesor(portfolioId, cierreDay) {
  const actual = moraAlDia(portfolioId, cierreDay);
  const semanaCierre = weekStartKey(cierreDay);
  const previa = moraSemana(portfolioId, addDaysKey(semanaCierre, -7));
  const semanas = [];
  for (let i = 4; i >= 0; i--) {
    const ws = addDaysKey(semanaCierre, -7 * i);
    if (ws === semanaCierre) semanas.push({ weekStart: ws, pctMora: actual.pctMora, esCierre: true });
    else semanas.push({ weekStart: ws, pctMora: moraSemana(portfolioId, ws).pctMora, esCierre: false });
  }
  return {
    cierreDay,
    clientesMora: actual.clientesMora,
    pctMora: actual.pctMora,
    difPuntos: actual.pctMora - previa.pctMora,
    activos: actual.activos,
    difActivos: actual.activos - previa.activos,
    semanas,
  };
}

// Las dos últimas semanas CERRADAS del corte de mora semanal (de
// mora_semanal, lunes a domingo como ya se guardan): la más reciente
// («actual») y la anterior («previa», null si aún no hay). Alimenta el
// comparativo semanal de mora que ve la cuenta maestra completo y cada
// asesor solo con su cartera. No calcula nada nuevo: lee los cortes.
function ultimasMoras() {
  const rows = db.prepare(`
    SELECT ms.portfolio_id, ms.week_start, ms.pct_mora, ms.clientes_mora
    FROM mora_semanal ms
    WHERE ms.week_start = (SELECT MAX(week_start) FROM mora_semanal)
       OR ms.week_start = (SELECT MAX(week_start) FROM mora_semanal
                            WHERE week_start < (SELECT MAX(week_start) FROM mora_semanal))
    ORDER BY ms.week_start DESC, ms.portfolio_id
  `).all();
  const porSemana = {};
  for (const r of rows) {
    if (!porSemana[r.week_start]) porSemana[r.week_start] = {};
    porSemana[r.week_start][r.portfolio_id] = { pctMora: r.pct_mora, clientesMora: r.clientes_mora };
  }
  const semanas = Object.keys(porSemana).sort().reverse();
  if (!semanas.length) return { actual: null, previa: null };
  return {
    actual: { weekStart: semanas[0], datos: porSemana[semanas[0]] },
    previa: semanas[1] ? { weekStart: semanas[1], datos: porSemana[semanas[1]] } : null,
  };
}

// Inicio de semana MIÉRCOLES (la semana de dinero de Red Valor corre de
// miércoles a martes: el miércoles es la primera cobranza, la de la ruta
// de Junior Miércoles, y el sábado cobran todas las carteras; así cada
// semana captura completas ambas cobranzas — Víctor, 2026-12-07). Es
// SOLO para el apartado semanal de dinero del Resumen de carteras: los
// cortes de mora siguen su semana lunes–domingo de siempre.
function weekStartMiercoles(ymd) {
  const lunes = weekStartKey(ymd);
  let n = 0;
  let d = lunes;
  while (d !== ymd && n < 7) { d = addDaysKey(d, 1); n++; }
  return n >= 2 ? addDaysKey(lunes, 2) : addDaysKey(lunes, -5);
}

// Flujo semanal de dinero para el «Resumen de carteras»: por semana
// (miércoles a martes), lo RECIBIDO (suma de los pagos registrados, por
// el día con que quedaron guardados) y lo DESEMBOLSADO (montos otorgados
// de los créditos cuya fecha de desembolso cae en la semana), por cartera
// y en total. Desembolsado: los créditos importados de Red Valor no
// tienen renglón en disbursements (su desembolso ES el alta del cliente),
// así que cuentan por clients.monto_otorgado_cents con su
// fecha_desembolso — el mismo criterio con el que el respaldo
// backfill-desembolsos.js reconstruye esos desembolsos — y los que sí
// tienen renglón cuentan por disbursements, sin duplicar. Devuelve la
// semana en curso y las semanas anteriores CON datos (al menos las
// últimas 4 con datos; se revisan hasta 30 semanas hacia atrás), de la
// más reciente a la más antigua.
function flujoSemanal() {
  const hoy = todayKey();
  const inicioActual = weekStartMiercoles(hoy);
  const carteras = db.prepare('SELECT id FROM portfolios ORDER BY id').all().map(r => r.id);
  const recibido = db.prepare(`
    SELECT day_key AS dia, portfolio_id, SUM(amount_cents) AS total
    FROM payments WHERE day_key >= ? AND day_key <= ? GROUP BY day_key, portfolio_id
  `).all(addDaysKey(inicioActual, -7 * 30), hoy);
  const desembolsado = db.prepare(`
    SELECT fecha, portfolio_id, SUM(monto) AS total FROM (
      SELECT d.fecha_desembolso AS fecha, d.portfolio_id, d.monto_cents AS monto FROM disbursements d
      UNION ALL
      SELECT c.fecha_desembolso, c.portfolio_id, c.monto_otorgado_cents
      FROM clients c
      WHERE c.monto_otorgado_cents IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM disbursements d WHERE d.client_id = c.id)
    ) WHERE fecha >= ? AND fecha <= ? GROUP BY fecha, portfolio_id
  `).all(addDaysKey(inicioActual, -7 * 30), hoy);
  const porSemana = new Map();
  function cubeta(inicio) {
    if (!porSemana.has(inicio)) {
      const vacio = {};
      for (const id of carteras) vacio[id] = { recibido: 0, desembolsado: 0 };
      porSemana.set(inicio, { weekStart: inicio, weekEnd: addDaysKey(inicio, 6), enCurso: inicio === inicioActual, porCartera: vacio, hayDatos: false });
    }
    return porSemana.get(inicio);
  }
  cubeta(inicioActual);
  for (const r of recibido) {
    const s = cubeta(weekStartMiercoles(r.dia));
    if (s.porCartera[r.portfolio_id]) { s.porCartera[r.portfolio_id].recibido += r.total; s.hayDatos = true; }
  }
  for (const r of desembolsado) {
    if (!r.fecha) continue;
    const s = cubeta(weekStartMiercoles(r.fecha));
    if (s.porCartera[r.portfolio_id]) { s.porCartera[r.portfolio_id].desembolsado += r.total; s.hayDatos = true; }
  }
  const semanas = [...porSemana.values()]
    .filter(s => s.enCurso || s.hayDatos)
    .sort((a, b) => (a.weekStart < b.weekStart ? 1 : -1));
  const conDatosPrevias = semanas.filter(s => !s.enCurso);
  const mostrar = semanas.filter(s => s.enCurso || conDatosPrevias.indexOf(s) < 4);
  for (const s of mostrar) {
    s.totalRecibido = carteras.reduce((t, id) => t + s.porCartera[id].recibido, 0);
    s.totalDesembolsado = carteras.reduce((t, id) => t + s.porCartera[id].desembolsado, 0);
  }
  return mostrar;
}

// Cortes de días anteriores de una cartera (Víctor, 2026-12-20): los
// días que tuvieron caja, del más reciente al más viejo, con lo cobrado
// y su reparto en capital e interés, cuántos pagos y no pagos hubo y lo
// desembolsado. Alimenta el apartado «Cortes de días anteriores» del
// Resumen de carteras; el detalle completo de cada día es su página de
// corte (/cartera/:id/corte?day=...).
function cortesAnteriores(portfolioId, limite = 8) {
  const cajas = db.prepare('SELECT day_key, closed_at FROM cajas WHERE portfolio_id = ? ORDER BY day_key DESC LIMIT ?').all(portfolioId, limite);
  return cajas.map(cj => {
    const pagos = db.prepare('SELECT amount_cents FROM payments WHERE portfolio_id = ? AND day_key = ?').all(portfolioId, cj.day_key);
    const cobrado = pagos.reduce((s, p) => s + p.amount_cents, 0);
    const capital = Math.round(pagos.reduce((s, p) => s + p.amount_cents / 1.44, 0));
    const nNoPagos = db.prepare("SELECT COUNT(*) AS n FROM no_payments WHERE portfolio_id = ? AND day_key = ? AND reason = 'sin_pago'").get(portfolioId, cj.day_key).n;
    const desemb = db.prepare('SELECT COALESCE(SUM(monto_cents), 0) AS t FROM disbursements WHERE portfolio_id = ? AND day_key = ?').get(portfolioId, cj.day_key).t;
    return { day: cj.day_key, abierta: !cj.closed_at, cobrado, capital, interes: cobrado - capital, nPagos: pagos.length, nNoPagos, desembolsado: desemb };
  });
}

// Resumen de la semana de lunes a lunes (Víctor, 2026-12-20): el
// concentrado de TODAS las carteras de la semana en curso — total
// recaudado con su desglose en capital e interés, y total
// desembolsado — para el Resumen de carteras.
function resumenSemanaLunes() {
  const lunes = weekStartKey(todayKey());
  const lunesSig = addDaysKey(lunes, 7);
  const pagos = db.prepare(
    `SELECT pay.amount_cents FROM payments pay
     WHERE pay.day_key >= ? AND pay.day_key < ?`
  ).all(lunes, lunesSig);
  const recaudado = pagos.reduce((s, p) => s + p.amount_cents, 0);
  const capital = Math.round(pagos.reduce((s, p) => s + p.amount_cents / 1.44, 0));
  const desembolsado = db.prepare(
    'SELECT COALESCE(SUM(monto_cents), 0) AS t FROM disbursements WHERE day_key >= ? AND day_key < ?'
  ).get(lunes, lunesSig).t;
  return { desde: lunes, hasta: lunesSig, recaudado, capital, interes: recaudado - capital, desembolsado, numPagos: pagos.length };
}

// Desembolsos de la semana de lunes a lunes de UNA cartera (Víctor,
// 2026-12-31): el mismo criterio del concentrado de Resumen
// (resumenSemanaLunes): renglones de disbursements por su day_key
// dentro de la semana en curso, con el número de créditos.
function desembolsosSemanaLunes(portfolioId) {
  const lunes = weekStartKey(todayKey());
  const lunesSig = addDaysKey(lunes, 7);
  const r = db.prepare(
    'SELECT COALESCE(SUM(monto_cents), 0) AS t, COUNT(*) AS n FROM disbursements WHERE portfolio_id = ? AND day_key >= ? AND day_key < ?'
  ).get(portfolioId, lunes, lunesSig);
  return { desde: lunes, hasta: lunesSig, total: r.t, n: r.n };
}

// Cobrado de la semana de lunes a lunes de UNA cartera (Víctor,
// 2027-01-01): el mismo criterio del concentrado global
// (resumenSemanaLunes) filtrado por cartera, para el detalle tocable
// del Reporte general. Capital = monto / 1.44, como el global.
function cobradoSemanaLunes(portfolioId) {
  const lunes = weekStartKey(todayKey());
  const lunesSig = addDaysKey(lunes, 7);
  const pagos = db.prepare(
    'SELECT amount_cents FROM payments WHERE portfolio_id = ? AND day_key >= ? AND day_key < ?'
  ).all(portfolioId, lunes, lunesSig);
  const recaudado = pagos.reduce((s, p) => s + p.amount_cents, 0);
  const capital = Math.round(pagos.reduce((s, p) => s + p.amount_cents / 1.44, 0));
  return { desde: lunes, hasta: lunesSig, recaudado, capital, interes: recaudado - capital, numPagos: pagos.length };
}

// Mora ahorita partida en parada y moviéndose (Víctor, 2026-12-31):
// sobre los MISMOS clientes del semáforo del indicador (enMora de
// statsCartera, saldo completo): «parada» = sin ningún pago en los
// últimos 30 días (la misma ventana de las faltas); «moviéndose» =
// con al menos un pago en ese lapso. El saldo real es el saldo total
// por recaudar menos la mora completa.
function moraDetalle(portfolio, dayKey) {
  const s = statsCartera(portfolio, dayKey);
  const desde = addDaysKey(dayKey, -30);
  const pagos = {};
  for (const r of db.prepare(
    'SELECT client_id, SUM(amount_cents) AS abono, MAX(day_key) AS ultimo FROM payments WHERE portfolio_id = ? AND day_key >= ? GROUP BY client_id'
  ).all(portfolio.id, desde)) pagos[r.client_id] = r;
  let parada = 0, paradaN = 0, mov = 0, movN = 0, crit = 0, critN = 0;
  const listas = { parada: [], mov: [], crit: [] };
  for (const c of s.enMora) {
    const item = { nombre: c.name, saldo: c.saldo_cents, faltas: c.faltas || 0 };
    if (pagos[c.id]) { mov += c.saldo_cents; movN++; listas.mov.push(item); }
    else { parada += c.saldo_cents; paradaN++; listas.parada.push(item); }
    if ((c.faltas || 0) >= 2) { crit += c.saldo_cents; critN++; listas.crit.push(item); }
  }
  for (const k of Object.keys(listas)) listas[k].sort((x, y) => y.saldo - x.saldo);
  return {
    moraSaldo: s.moraSaldoCents, moraClientes: s.moraClientes, pctMora: s.pctMoraSaldo,
    parada, paradaN, mov, movN, crit, critN, listas,
    saldoTotal: s.saldoPorRecaudar, saldoReal: s.saldoPorRecaudar - s.moraSaldoCents,
  };
}

module.exports = {
  clientesActivosAlInicio, clientesActivos, clientesTerminados,
  pagosDelDia, marcasDelDia, desembolsosDelDia, condonacionesDelDia,
  adelantosDelDia, diaCerrado,
  cajaAbierta, diaDeTrabajo, cajaDelDia, ultimaCaja, nombreUsuario, aperturaDelDia, cierreDelDia,
  statsCartera, resumenGeneral, cortesAnteriores, resumenSemanaLunes,
  desembolsosSemanaLunes, cobradoSemanaLunes, moraDetalle,
  conteosSemana, ensureWeeklySnapshots, semanaActual, historialSemanas,
  moraAlDia, moraSemana, resumenAsesor, ultimasMoras, flujoSemanal,
};
