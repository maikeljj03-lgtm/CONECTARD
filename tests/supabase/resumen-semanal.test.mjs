// RF-35: resumen semanal — secreto en Vault, dirección del proyecto, tarea programada y datos del resumen.
import { as, boot, makeUser } from './harness.mjs';

const db = await boot({ setupTwice: true });
const results = [];
async function ok(desc, fn, check) {
  try {
    const value = await fn();
    if (check) { const problem = await check(value); if (problem) return results.push({ desc, pass: false, info: problem }); }
    results.push({ desc, pass: true });
    return value;
  } catch (e) { results.push({ desc, pass: false, info: `error inesperado: ${e.message}` }); }
}
async function fails(desc, fn, pattern) {
  try { await fn(); results.push({ desc, pass: false, info: 'debía fallar y funcionó' }); }
  catch (e) {
    if (pattern && !new RegExp(pattern, 'i').test(e.message)) return results.push({ desc, pass: false, info: `otro mensaje: ${e.message}` });
    results.push({ desc, pass: true });
  }
}
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const asService = async (sql, params = []) => {
  await db.exec('set role service_role;');
  try { return await db.query(sql, params); } finally { await db.exec('reset role;'); }
};

// Secreto de la tarea
const secret = await one(`select decrypted_secret as s from vault.decrypted_secrets where name = 'digest_cron_secret'`);
await ok('Crea solo un secreto al azar de 64 caracteres en Vault', async () => secret, (v) => v?.s?.length === 64 ? null : JSON.stringify(v));
await ok('Ejecutar la configuración dos veces no lo cambia ni lo duplica', () => one(`select count(*)::int n from vault.secrets where name = 'digest_cron_secret'`), (v) => v.n === 1 ? null : `hay ${v.n}`);
await ok('digest_secret_matches acepta el secreto correcto', () => asService(`select public.digest_secret_matches($1) v`, [secret.s]), (r) => r.rows[0].v === true ? null : 'dio false');
await ok('…y rechaza uno distinto, vacío o nulo', () => asService(`select public.digest_secret_matches('x') a, public.digest_secret_matches('') b, public.digest_secret_matches(null) c, public.digest_secret_matches($1) d`, [secret.s.slice(0, 63) + 'z']),
  (r) => Object.values(r.rows[0]).every((v) => v === false) ? null : JSON.stringify(r.rows[0]));

// Permisos: nadie de la app puede usar estas funciones
const citizen = await makeUser(db, 'Rosa Vecina');
const admin = await makeUser(db, 'Ana Admin', { role: 'administrator' });
for (const [who, label] of [[null, 'anónimo'], [citizen, 'ciudadano'], [admin, 'administrador']]) {
  await fails(`${label}: no puede comprobar el secreto`, () => as(db, who, `select public.digest_secret_matches('x')`), 'permission denied');
  await fails(`${label}: no puede cambiar la dirección del proyecto`, () => as(db, who, `select public.remember_project_url('https://malo.supabase.co')`), 'permission denied');
  await fails(`${label}: no puede disparar el envío`, () => as(db, who, `select public.run_weekly_digest()`), 'permission denied');
  await fails(`${label}: no puede leer los correos del resumen`, () => as(db, who, `select * from public.weekly_digest_rows()`), 'permission denied');
}

// Sin dirección del proyecto la tarea no hace nada (y no falla)
await ok('Sin dirección guardada, la tarea avisa y no llama a nada', () => one(`select public.run_weekly_digest() v`), (v) => v.v === null ? null : JSON.stringify(v));

// remember_project_url
await fails('Rechaza direcciones que no son de Supabase', () => asService(`select public.remember_project_url('https://evil.com')`), 'no válida');
await fails('Rechaza http sin cifrar', () => asService(`select public.remember_project_url('http://abc.supabase.co')`), 'no válida');
await fails('Rechaza rutas extra', () => asService(`select public.remember_project_url('https://abc.supabase.co/otra')`), 'no válida');
await ok('Guarda la dirección del proyecto', () => asService(`select public.remember_project_url('https://kzggjnvmcosqdwgrkrya.supabase.co')`));
await ok('Volver a guardarla la actualiza, sin duplicar', async () => {
  await asService(`select public.remember_project_url('https://otro123.supabase.co')`);
  return one(`select count(*)::int n, max(decrypted_secret) url from vault.decrypted_secrets where name = 'conectard_project_url'`);
}, (v) => v.n === 1 && v.url === 'https://otro123.supabase.co' ? null : JSON.stringify(v));

// Tarea: con pg_net imitado, comprueba a quién llama y con qué
await db.exec(`create schema if not exists net;
create table net.calls (url text, headers jsonb, body jsonb, timeout int);
create or replace function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb, timeout_milliseconds int default 5000) returns bigint
language sql as $$ insert into net.calls values (url, headers, body, timeout_milliseconds); select 7::bigint; $$;`);
await ok('La tarea llama a la función weekly-digest del proyecto con el secreto', async () => {
  const v = await one(`select public.run_weekly_digest() v`);
  const call = await one(`select * from net.calls`);
  return { v, call };
}, ({ v, call }) => {
  if (String(v.v) !== '7') return `devolvió ${v.v}`;
  if (call.url !== 'https://otro123.supabase.co/functions/v1/weekly-digest') return call.url;
  if (call.headers['x-cron-secret'] !== secret.s) return 'no mandó el secreto';
  return call.timeout >= 60000 ? null : `timeout corto ${call.timeout}`;
});

// Datos del resumen
await db.query(`update public.profiles set province = 'Santiago' where id = $1`, [citizen]);
const noEmail = await makeUser(db, 'Sin Confirmar');
await db.query(`update auth.users set email_confirmed_at = null where id = $1`, [noEmail]);
const off = await makeUser(db, 'No Quiere');
await as(db, off, `update profiles set weekly_digest = false where id = $1`, [off]);
await ok('Cada persona puede apagar su resumen desde su perfil', () => one(`select weekly_digest from profiles where id = $1`, [off]), (v) => v.weekly_digest === false ? null : 'sigue activo');
await as(db, citizen, `insert into reports (title, description, category, latitude, longitude, province, municipality, sector) values ('Hoyo grande en la avenida', 'Un hoyo enorme frente al colmado', 'baches', 19.45, -70.69, 'Santiago', 'Santiago de los Caballeros', 'Centro')`);
const rows = (await asService(`select * from public.weekly_digest_rows()`)).rows;
await ok('El resumen trae a quien lo aceptó con correo confirmado', async () => rows, (r) => r.some((x) => x.user_id === citizen) && r.some((x) => x.user_id === admin) ? null : 'faltan personas');
await ok('…no trae a quien lo apagó ni a quien no confirmó el correo', async () => rows, (r) => !r.some((x) => x.user_id === off || x.user_id === noEmail) ? null : 'trae de más');
await ok('…cuenta los reportes nuevos de su provincia y sus puntos', async () => rows.find((x) => x.user_id === citizen), (x) => x.new_reports === 1 && x.points_week >= 10 && x.email === 'rosa.vecina@test.do' ? null : JSON.stringify(x));

const fails_ = results.filter((x) => !x.pass);
for (const x of results) console.log(x.pass ? 'OK ' : 'FALLA', x.desc, x.pass ? '' : x.info);
console.log(`\n${results.length - fails_.length}/${results.length} pasan`);
process.exit(fails_.length ? 1 : 0);
