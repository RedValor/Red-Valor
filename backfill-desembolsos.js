'use strict';
// Reposición única (30/11/2026): las altas de cliente con crédito nuevo
// hechas desde la aplicación ANTES de este arreglo no generaron su registro
// en disbursements, así que su monto no contaba en «Desembolsado hoy» ni
// aparecía en el corte del día. Este script crea ese registro para cada
// alta de ese periodo, con los datos del crédito (44% fijo, 8 cuotas).
// - Solo altas desde la app: created_at es el día del alta y coincide con
//   la fecha de desembolso capturada; los clientes del Excel traen otras
//   fechas y quedan fuera (además se exige monto otorgado registrado).
// - Si el cliente ya tiene cualquier desembolso registrado, se omite.
// - Se aplica una sola vez: la marca queda en la tabla import_marks.
const db = require('./src/db');
const { creditoDesdeMonto } = require('./src/util');

const KEY = 'backfill-desembolsos-altas-2026-11-30';
db.exec('CREATE TABLE IF NOT EXISTS import_marks (key TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime(\'now\')))');
if (db.prepare('SELECT 1 AS ok FROM import_marks WHERE key = ?').get(KEY)) {
  console.log('Reposición de desembolsos de altas ya aplicada; se omite.');
  process.exit(0);
}

const candidatos = db.prepare(
  `SELECT * FROM clients
   WHERE created_at >= '2026-11-30'
     AND created_at = fecha_desembolso
     AND monto_otorgado_cents IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM disbursements d WHERE d.client_id = clients.id)
   ORDER BY id`
).all();

const ins = db.prepare(
  `INSERT INTO disbursements (client_id, portfolio_id, day_key, monto_cents, saldo_cents, cuota_cents, cuotas, fecha_desembolso, prev_cuota_cents, prev_saldo_cents)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`
);
db.tx(() => {
  for (const c of candidatos) {
    const cr = creditoDesdeMonto(c.monto_otorgado_cents);
    ins.run(c.id, c.portfolio_id, c.fecha_desembolso, c.monto_otorgado_cents, cr.saldoCents, cr.cuotaCents, cr.cuotas, c.fecha_desembolso);
  }
  db.prepare('INSERT INTO import_marks (key) VALUES (?)').run(KEY);
  db.prepare("INSERT INTO actividad (user_id, username, accion, detalle) VALUES (NULL, 'sistema', 'Reposición de desembolsos de altas', ?)")
    .run(`${candidatos.length} cliente(s): ${candidatos.map(c => c.name).join(', ') || 'ninguno'}`);
});
console.log(`Reposición aplicada: ${candidatos.length} desembolso(s) de altas registrados.`);
