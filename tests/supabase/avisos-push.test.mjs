// RF-34: avisos con la app cerrada — tabla de dispositivos, permisos, secreto y disparador.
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
  try { const v = await fn(); results.push({ desc, pass: false, info: `debía fallar y funcionó ${JSON.stringify(v?.rows ?? '').slice(0, 100)}` }); }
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
const P256 = 'B' + 'A'.repeat(86); // 87 caracteres base64url
const AUTH = 'A'.repeat(22);

const ana = await makeUser(db, 'Ana Vecina');
const luis = await makeUser(db, 'Luis Vecino');
const admin = await makeUser(db, 'Ada Admin', { role: 'administrator' });

// Pg_net imitado para ver lo que pide el disparador
await db.exec(`create schema if not exists net;
create table net.calls (url text, headers jsonb, body jsonb);
create or replace function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb, timeout_milliseconds int default 5000) returns bigint
language sql as $$ insert into net.calls values (url, headers, body); select 1::bigint; $$;`);
const calls = async () => (await db.query(`select * from net.calls`)).rows;
const clearCalls = () => db.exec(`delete from net.calls where true`);
const notify = (who, title = 'Tu reporte cambió') => db.query(`select public.notify_user($1, 'estado', $2, 'Pasó a En proceso', '/reportes/abc')`, [who, title]);

// Secreto
const secret = await one(`select decrypted_secret s from vault.decrypted_secrets where name = 'push_trigger_secret'`);
await ok('Crea solo el secreto del disparador (64 caracteres)', async () => secret, (v) => v?.s?.length === 64 ? null : JSON.stringify(v));
await ok('push_secret_matches: correcto sí, otros no', () => asService(`select public.push_secret_matches($1) a, public.push_secret_matches('x') b, public.push_secret_matches(null) c`, [secret.s]),
  (r) => r.rows[0].a === true && r.rows[0].b === false && r.rows[0].c === false ? null : JSON.stringify(r.rows[0]));

// Sin dispositivos no se pide nada
await notify(ana);
await ok('Sin dispositivos suscritos no llama a la función', calls, (r) => r.length === 0 ? null : `${r.length} llamadas`);

// La app no puede escribir directo en la tabla (solo la función, que valida)
await fails('Una persona no puede insertar suscripciones directo', () => as(db, ana, `insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, 'https://fcm.googleapis.com/x', $2, $3)`, [ana, P256, AUTH]), 'permission denied');
await fails('Anónimo tampoco', () => as(db, null, `select * from push_subscriptions`), 'permission denied');

// La función (service_role) guarda los dispositivos
await ok('La función guarda dos dispositivos de Ana y uno de Luis', () => asService(`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values
  ($1, 'https://fcm.googleapis.com/fcm/send/ana-movil', $3, $4), ($1, 'https://updates.push.services.mozilla.com/ana-pc', $3, $4), ($2, 'https://fcm.googleapis.com/fcm/send/luis', $3, $4)`, [ana, luis, P256, AUTH]));
await fails('Rechaza endpoints sin https', () => asService(`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, 'http://x.com/a', $2, $3)`, [ana, P256, AUTH]), 'check');
await fails('Rechaza claves con formato raro', () => asService(`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, 'https://x.com/b', 'corta', $2)`, [ana, AUTH]), 'check');
await fails('Un mismo dispositivo no se repite', () => asService(`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values ($1, 'https://fcm.googleapis.com/fcm/send/luis', $2, $3)`, [ana, P256, AUTH]), 'duplicate|unique');

// RLS: cada quien ve y borra solo lo suyo, y nunca las claves
await ok('Ana ve solo sus 2 dispositivos', () => as(db, ana, `select id, endpoint from push_subscriptions`), (r) => r.rows.length === 2 ? null : `${r.rows.length}`);
await fails('Nadie puede leer las claves de cifrado de su suscripción desde la app', () => as(db, ana, `select p256dh, auth from push_subscriptions`), 'permission denied');
await ok('Luis no puede borrar los de Ana', async () => { await as(db, luis, `delete from push_subscriptions where user_id = $1`, [ana]); return one(`select count(*)::int n from push_subscriptions where user_id = $1`, [ana]); }, (v) => v.n === 2 ? null : `quedaron ${v.n}`);
await fails('Luis no puede cambiar el dueño de una suscripción', () => as(db, luis, `update push_subscriptions set user_id = $1 where user_id = $1`, [luis]), 'permission denied');
await ok('Ni el administrador ve los dispositivos de otros', () => as(db, admin, `select id from push_subscriptions`), (r) => r.rows.length === 0 ? null : `${r.rows.length}`);

// Sin dirección del proyecto todavía: no llama, pero la notificación se crea igual
await clearCalls();
await ok('Sin dirección del proyecto la notificación se crea igual y no llama', async () => { await notify(ana); return { calls: await calls(), n: await one(`select count(*)::int n from notifications where user_id = $1`, [ana]) }; },
  (v) => v.calls.length === 0 && v.n.n === 2 ? null : JSON.stringify(v));

// Con dirección: pide el envío con el id y el secreto
await asService(`select public.remember_project_url('https://kzggjnvmcosqdwgrkrya.supabase.co')`);
await clearCalls();
await notify(ana, 'Nuevo comentario');
const last = await one(`select id from notifications where user_id = $1 order by id desc limit 1`, [ana]);
await ok('Al crear una notificación pide el envío a send-push con su id y el secreto', calls, (r) => {
  if (r.length !== 1) return `${r.length} llamadas`;
  if (r[0].url !== 'https://kzggjnvmcosqdwgrkrya.supabase.co/functions/v1/send-push') return r[0].url;
  if (r[0].headers['x-push-secret'] !== secret.s) return 'sin secreto';
  return Number(r[0].body.notification_id) === Number(last.id) ? null : JSON.stringify(r[0].body);
});
await clearCalls();
await notify(admin);
await ok('No llama por quien no tiene dispositivos', calls, (r) => r.length === 0 ? null : `${r.length}`);

// Los avisos reales del sistema también disparan el envío (ej. un cambio de estado)
await clearCalls();
await as(db, ana, `insert into reports (title, description, category, latitude, longitude, province, municipality, sector) values ('Poste caído en la esquina', 'Un poste de luz se cayó sobre la acera', 'alumbrado', 18.47, -69.93, 'Distrito Nacional', 'Santo Domingo de Guzmán', 'Gazcue')`);
const report = await one(`select id from reports where author_id = $1`, [ana]);
await as(db, admin, `select set_report_status($1, 'rechazado', 'Prueba de moderación')`, [report.id]);
await ok('Un cambio de estado real le llega como aviso a la autora', calls, (r) => r.length >= 1 ? null : 'no llamó');

// Si pg_net falla, la notificación no se pierde
await db.exec(`create or replace function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb, timeout_milliseconds int default 5000) returns bigint language plpgsql as $$ begin raise exception 'pg_net caído'; end; $$;`);
await ok('Si el envío falla, la notificación se guarda igual', async () => { await notify(luis, 'Aviso con red caída'); return one(`select count(*)::int n from notifications where user_id = $1 and title = 'Aviso con red caída'`, [luis]); }, (v) => v.n === 1 ? null : 'se perdió');

// Al borrar la cuenta se borran sus dispositivos
await ok('Borrar la cuenta borra sus dispositivos', async () => { await db.query(`delete from auth.users where id = $1`, [luis]); return one(`select count(*)::int n from push_subscriptions where user_id = $1`, [luis]); }, (v) => v.n === 0 ? null : `${v.n}`);

// Permisos de las funciones internas
for (const [who, label] of [[null, 'anónimo'], [ana, 'ciudadana'], [admin, 'administrador']]) {
  await fails(`${label}: no puede comprobar el secreto`, () => as(db, who, `select public.push_secret_matches('x')`), 'permission denied');
}

const bad = results.filter((x) => !x.pass);
for (const x of results) console.log(x.pass ? 'OK ' : 'FALLA', x.desc, x.pass ? '' : x.info);
console.log(`\n${results.length - bad.length}/${results.length} pasan`);
process.exit(bad.length ? 1 : 0);
