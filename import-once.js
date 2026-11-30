'use strict';
// Importación única del Excel de Víctor (30/11/2026): reemplaza los clientes
// y todo su historial (pagos y no pagos con sus fechas reales) en las seis
// carteras, porque la información anterior ya no estaba actualizada.
// - Conserva usuarios, contraseñas, asignaciones y la bitácora.
// - La cartera 1 pasa a llamarse «Junior Sábado» (la ruta sabatina de Junior
//   Moisés; la de miércoles sigue «Junior Miércoles»).
// - Crea el usuario de Adriel Coronado si no existe y le asigna su cartera.
// - Se aplica una sola vez: la marca queda en la tabla import_marks y los
//   arranques siguientes la omiten. Todo va en una sola transacción.
const fs = require('fs');
const path = require('path');
const db = require('./src/db');
const { hashPassword } = require('./src/auth');

const KEY = 'import-excel-2026-11-30';
db.exec('CREATE TABLE IF NOT EXISTS import_marks (key TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
if (db.prepare('SELECT 1 AS ok FROM import_marks WHERE key = ?').get(KEY)) {
  console.log('Importación del Excel ya aplicada; se omite.');
  process.exit(0);
}

const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'import-data.json'), 'utf8'));

db.tx(() => {
  db.prepare("UPDATE portfolios SET name = 'Junior Sábado' WHERE id = 1 AND name = 'Junior Viernes'").run();
  for (const pid of [1, 2, 3, 4, 5, 6]) {
    db.prepare('DELETE FROM payments WHERE portfolio_id = ?').run(pid);
    db.prepare('DELETE FROM no_payments WHERE portfolio_id = ?').run(pid);
    db.prepare('DELETE FROM disbursements WHERE portfolio_id = ?').run(pid);
    db.prepare('DELETE FROM day_closes WHERE portfolio_id = ?').run(pid);
    db.prepare('DELETE FROM clients WHERE portfolio_id = ?').run(pid);
  }
  // Las fotos y datos de directorio de los clientes anteriores se pierden
  // con el reemplazo (estaban vacíos). Los cortes semanales se regeneran
  // con los conteos nuevos en el siguiente arranque.
  db.prepare('DELETE FROM weekly_snapshots').run();

  const insC = db.prepare(`INSERT INTO clients (portfolio_id, name, phone, fecha_desembolso, cuotas_restantes, saldo_cents, cuota_cents, monto_otorgado_cents, termino_day_key, created_at)
                           VALUES (?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?)`);
  const insP = db.prepare(`INSERT INTO payments (client_id, portfolio_id, day_key, amount_cents, applied, created_at)
                           VALUES (?, ?, ?, ?, 1, ?)`);
  const insN = db.prepare(`INSERT OR IGNORE INTO no_payments (client_id, portfolio_id, day_key, reason)
                           VALUES (?, ?, ?, 'sin_pago')`);
  for (const c of data.clientes) {
    const info = insC.run(c.portfolioId, c.nombre, c.fechaDesembolso, c.cuotasRestantes, c.saldoCents, c.cuotaCents, c.montoCents, c.fechaDesembolso);
    const cid = Number(info.lastInsertRowid);
    const diasPago = new Set();
    for (const e of c.eventos) {
      if (e.tipo === 'pago') {
        insP.run(cid, c.portfolioId, e.fecha, e.montoCents, e.fecha + ' 12:00:00');
        diasPago.add(e.fecha);
      }
    }
    for (const e of c.eventos) {
      if (e.tipo === 'no_pago' && !diasPago.has(e.fecha)) insN.run(cid, c.portfolioId, e.fecha);
    }
  }

  // Usuario de Adriel Coronado con su cartera asignada (si aún no existe).
  if (!db.prepare("SELECT 1 AS ok FROM users WHERE username = 'adriel'").get()) {
    const info = db.prepare("INSERT INTO users (username, display_name, role, password_hash) VALUES ('adriel', 'Adriel Coronado', 'asesor', ?)")
      .run(hashPassword('adriel2026'));
    db.prepare('INSERT OR IGNORE INTO user_portfolios (user_id, portfolio_id) VALUES (?, 6)').run(Number(info.lastInsertRowid));
  }

  db.prepare('INSERT INTO import_marks (key) VALUES (?)').run(KEY);
  db.prepare("INSERT INTO actividad (user_id, username, accion, detalle) VALUES (NULL, 'sistema', 'Importación de datos (Excel)', ?)")
    .run(`Se cargaron ${data.clientes.length} clientes con su historial de pagos y no pagos desde el Excel de Víctor.`);
});
console.log(`Importación del Excel aplicada: ${data.clientes.length} clientes.`);
