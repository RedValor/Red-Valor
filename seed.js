'use strict';
// Siembra la base de datos con los usuarios iniciales y los datos migrados
// del dashboard (seed.json, generado desde el estado real del artifact
// dashboard-red-valor del 2026-11-30). Es idempotente: borra y vuelve a crear
// las tablas de datos. Uso: npm run seed
const fs = require('fs');
const path = require('path');
const db = require('./src/db');
const { hashPassword } = require('./src/auth');

const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed.json'), 'utf8'));
const { weekStartKey, addDaysKey } = require('./src/util');

// Con --if-empty (arranque en Docker) no se toca una base que ya tiene usuarios.
if (process.argv.includes('--if-empty')) {
  const n = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (n > 0) { console.log('La base ya tiene datos; no se vuelve a sembrar.'); process.exit(0); }
}

const USERS = [
  { username: 'victor', displayName: 'Víctor', role: 'admin', password: 'victor2026', portfolios: 'all' },
  { username: 'junior', displayName: 'Junior', role: 'asesor', password: 'junior2026', portfolios: [1, 2] },
  { username: 'sury', displayName: 'Sury', role: 'asesor', password: 'sury2026', portfolios: [3] },
  { username: 'fani', displayName: 'Fani', role: 'asesor', password: 'fani2026', portfolios: [4] },
  { username: 'jorge', displayName: 'Jorge', role: 'asesor', password: 'jorge2026', portfolios: [5] },
];

db.tx(() => {
  for (const t of ['sessions', 'payments', 'no_payments', 'disbursements', 'day_closes', 'weekly_snapshots', 'clients', 'user_portfolios', 'portfolios', 'users']) {
    db.exec(`DELETE FROM ${t}`);
  }
  const insP = db.prepare('INSERT INTO portfolios (id, name) VALUES (?, ?)');
  for (const p of seed.portfolios) insP.run(p.id, p.name);

  const insU = db.prepare('INSERT INTO users (username, display_name, role, password_hash, active) VALUES (?, ?, ?, ?, 1)');
  const insUP = db.prepare('INSERT INTO user_portfolios (user_id, portfolio_id) VALUES (?, ?)');
  for (const u of USERS) {
    const info = insU.run(u.username, u.displayName, u.role, hashPassword(u.password));
    const ids = u.portfolios === 'all' ? seed.portfolios.map(p => p.id) : u.portfolios;
    if (u.role !== 'admin') for (const pid of ids) insUP.run(info.lastInsertRowid, pid);
  }

  // created_at = fecha de alta en la cartera; en la migración se usa la fecha
  // de desembolso como referencia del alta.
  const insC = db.prepare(`INSERT INTO clients (id, portfolio_id, name, phone, fecha_desembolso, cuotas_restantes, saldo_cents, cuota_cents, termino_day_key, created_at)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const c of seed.clients) {
    insC.run(c.id, c.portfolioId, c.name, c.phone || null, c.fechaDesembolso, c.cuotasRestantes, c.saldoRestanteCents, c.cuotaCents, c.terminoDayKey || null, c.fechaDesembolso);
  }
  const insPay = db.prepare('INSERT INTO payments (id, client_id, portfolio_id, day_key, amount_cents, applied) VALUES (?, ?, ?, ?, ?, ?)');
  for (const p of seed.payments) insPay.run(p.id, p.clientId, p.portfolioId, seed.dayKey, p.amountCents, p.applied ? 1 : 0);

  const insNo = db.prepare('INSERT INTO no_payments (id, client_id, portfolio_id, day_key, reason) VALUES (?, ?, ?, ?, ?)');
  for (const n of seed.noPayments) insNo.run(n.id, n.clientId, n.portfolioId, seed.dayKey, n.reason);

  const insD = db.prepare(`INSERT INTO disbursements (id, client_id, portfolio_id, day_key, monto_cents, saldo_cents, cuota_cents, cuotas, fecha_desembolso, prev_cuota_cents, prev_saldo_cents)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const d of seed.disbursements) {
    insD.run(d.id, d.clientId, d.portfolioId, seed.dayKey, d.montoDesembolsadoCents, d.saldoCents, d.cuotaCents, d.cuotas, d.fechaDesembolso, d.prevCuotaCents, d.prevSaldoCents);
  }
  const insClose = db.prepare('INSERT OR IGNORE INTO day_closes (portfolio_id, day_key) VALUES (?, ?)');
  for (const pid of seed.closedPortfolios || []) insClose.run(pid, seed.dayKey);

  // Línea base de «Clientes por semana»: corte inicial de la semana del día
  // sembrado (lunes 2026-11-30 a domingo 2026-12-06), marcado como inicial
  // (sin semana anterior con qué comparar).
  const baseStart = weekStartKey(seed.dayKey);
  const baseEnd = addDaysKey(baseStart, 6);
  const insSnap = db.prepare(`INSERT INTO weekly_snapshots (portfolio_id, week_start, activos, nuevos, terminados, es_inicial)
                              VALUES (?, ?, ?, ?, ?, 1)`);
  for (const p of seed.portfolios) {
    const activos = db.prepare('SELECT COUNT(*) AS n FROM clients WHERE portfolio_id = ? AND termino_day_key IS NULL').get(p.id).n;
    const nuevos = db.prepare('SELECT COUNT(*) AS n FROM clients WHERE portfolio_id = ? AND created_at >= ? AND created_at <= ?').get(p.id, baseStart, baseEnd).n;
    const terminados = db.prepare('SELECT COUNT(*) AS n FROM clients WHERE portfolio_id = ? AND termino_day_key >= ? AND termino_day_key <= ?').get(p.id, baseStart, baseEnd).n;
    insSnap.run(p.id, baseStart, activos, nuevos, terminados);
  }
});

const totalClientes = db.prepare('SELECT COUNT(*) AS n FROM clients').get().n;
const saldo = db.prepare('SELECT COALESCE(SUM(saldo_cents),0) AS s FROM clients WHERE termino_day_key IS NULL').get().s;
console.log(`Siembra completa: ${totalClientes} clientes, saldo por recaudar $${(saldo / 100).toLocaleString('es-MX')} (día ${seed.dayKey}).`);
console.log('Usuarios: victor (maestra), junior, sury, fani, jorge — contraseñas temporales en el README.');
