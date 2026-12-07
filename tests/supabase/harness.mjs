// Arranca un Postgres en memoria con la imitación de Supabase y aplica setup-completo.sql.
import { PGlite } from '@electric-sql/pglite';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '');

const SETUP = ROOT + '/supabase/setup-completo.sql';
const SHIM = new URL('./supabase-shim.sql', import.meta.url);

export async function boot({ runSetup = true, setupTwice = false } = {}) {
  const db = await PGlite.create({ extensions: { unaccent, pgcrypto } });
  await db.exec(readFileSync(SHIM, 'utf8'));
  if (runSetup) {
    await db.exec(readFileSync(SETUP, 'utf8'));
    if (setupTwice) await db.exec(readFileSync(SETUP, 'utf8'));
  }
  return db;
}

/** Ejecuta como un usuario (o anónimo si id = null), igual que PostgREST: SET ROLE + claims del JWT. */
export async function as(db, userId, sql, params = []) {
  const role = userId ? 'authenticated' : 'anon';
  const aal = globalThis.__aal?.[userId] ?? 'aal1';
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${userId ?? ''}', false); select set_config('request.jwt.claim.role', '${role}', false); select set_config('request.jwt.claims', '${userId ? JSON.stringify({ sub: userId, role, aal }) : ''}', false); set role ${role};`);
  // Valores en línea como literales sin tipo (Postgres los adapta a uuid o text según el uso).
  const lit = (v) => v === null || v === undefined ? 'null' : typeof v === 'boolean' || typeof v === 'number' ? String(v) : "'" + String(v).replace(/'/g, "''") + "'";
  const inlined = sql.replace(/\$(\d+)/g, (_, n) => lit(params[Number(n) - 1]));
  try {
    return await db.query(inlined);
  } finally {
    await db.exec('reset role;');
  }
}

/** Crea un usuario de auth (dispara handle_new_user) y opcionalmente le asigna rol y zona. */
export async function makeUser(db, name, { role = 'citizen', requested = 'citizen', province = null, municipality = null } = {}) {
  const { rows } = await db.query(
    `insert into auth.users (email, raw_user_meta_data, email_confirmed_at) values ($1, $2, now()) returning id`,
    [`${name.toLowerCase().replace(/\s+/g, '.')}@test.do`, JSON.stringify({ full_name: name, requested_role: requested })],
  );
  const id = rows[0].id;
  await db.query(
    `update public.profiles set role = $2, verification_status = case when $2 = 'citizen' then verification_status else 'approved' end, province = $3, municipality = $4 where id = $1`,
    [id, role, province, municipality],
  );
  return id;
}

/** Avanza un reporte por cada estado del ciclo hasta el objetivo (la base exige ir en orden). */
export async function stepTo(db, userId, reportId, target, note = null) {
  const order = ['reportado', 'en_revision', 'en_proceso', 'resuelto'];
  const current = (await db.query(`select status from public.reports where id = $1`, [reportId])).rows[0].status;
  let last;
  for (let i = order.indexOf(current) + 1; i <= order.indexOf(target); i++) {
    last = await as(db, userId, `select set_report_status($1, $2, $3)`, [reportId, order[i], order[i] === target ? note : null]);
  }
  return last;
}
