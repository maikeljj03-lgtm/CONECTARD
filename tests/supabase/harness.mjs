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

const reviewers = new WeakMap();
/** Administrador de apoyo (uno por base) que aprueba los reportes en las pruebas. */
async function reviewer(db) {
  if (!reviewers.has(db)) reviewers.set(db, await makeUser(db, 'Admin Revisor Pruebas', { role: 'administrator' }));
  return reviewers.get(db);
}

/**
 * Flujo de aprobación: un reporte nuevo queda "En revisión" (privado) y solo la administración
 * lo publica pasándolo a "En proceso". Lo aprueba el administrador de apoyo.
 */
export async function publish(db, reportId, note = null) {
  return as(db, await reviewer(db), `select set_report_status($1, 'en_proceso', $2)`, [reportId, note]);
}

/**
 * Lleva un reporte hasta el estado objetivo siguiendo el flujo: En revisión → (administración aprueba)
 * En proceso → (institución, organización o autor) Resuelto. Si userId es administrador, aprueba él mismo.
 */
export async function stepTo(db, userId, reportId, target, note = null) {
  const order = ['reportado', 'en_revision', 'en_proceso', 'resuelto'];
  const current = (await db.query(`select status from public.reports where id = $1`, [reportId])).rows[0].status;
  const actorRole = userId ? (await db.query(`select role from public.profiles where id = $1`, [userId])).rows[0]?.role : null;
  let last;
  for (let i = order.indexOf(current) + 1; i <= order.indexOf(target); i++) {
    const step = order[i];
    const stepNote = step === target ? note : null;
    if (step === 'en_revision') continue; // ya nace en revisión
    if (step === 'en_proceso' && actorRole !== 'administrator') last = await publish(db, reportId, stepNote);
    else last = await as(db, userId, `select set_report_status($1, $2, $3)`, [reportId, step, stepNote]);
  }
  return last;
}
