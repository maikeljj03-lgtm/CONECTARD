// Arreglos de datos (2026-12-06): mes en hora de RD, cifras de Inicio en el servidor y texto vacío → null.
import { readFileSync } from 'node:fs';
import { as, boot, makeUser, stepTo } from './harness.mjs';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '');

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
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

const ana = await makeUser(db, 'Ana Vecina', { province: 'Santiago' });
const inst = await makeUser(db, 'Ayuntamiento Santiago', { role: 'institution', province: 'Santiago' });
const report = async (who, o = {}) => (await as(db, who, `insert into reports (title, description, category, latitude, longitude, province, municipality, sector, address) values ($1, 'Descripción del problema de prueba', 'baches', 19.45, -70.69, $2, $3, $4, $5) returning id`,
  [o.title ?? 'Hoyo en la avenida principal', o.province ?? 'Santiago', o.municipality ?? 'Santiago de los Caballeros', o.sector ?? 'Centro', o.address ?? null])).rows[0].id;

// 1) Inicio del mes en hora de RD
await ok('rd_period_start("month") es el día 1 a las 00:00 de RD (04:00 UTC)', () => one(`select to_char(public.rd_period_start('month') at time zone 'UTC', 'DD HH24:MI') v, to_char(public.rd_period_start('month') at time zone 'America/Santo_Domingo', 'DD HH24:MI') rd`),
  (v) => v.rd === '01 00:00' && v.v === '01 04:00' ? null : JSON.stringify(v));
await ok('rd_period_start("year") es el 1 de enero en RD', () => one(`select to_char(public.rd_period_start('year') at time zone 'America/Santo_Domingo', 'MM-DD HH24:MI') v`), (v) => v.v === '01-01 00:00' ? null : v.v);
// Puntos ganados a las 9:00 p. m. del último día del mes pasado (hora RD) no cuentan en "este mes".
await ok('Puntos de la noche del último día del mes pasado (RD) no cuentan como de este mes', async () => {
  await report(ana);
  await db.query(`update point_events set created_at = public.rd_period_start('month') - interval '3 hours' where user_id = $1`, [ana]);
  return as(db, ana, `select my_progress() p`);
}, (r) => r.rows[0].p.month_points === 0 && r.rows[0].p.points === 10 ? null : JSON.stringify(r.rows[0].p));
await ok('…y al ranking mensual tampoco', () => as(db, ana, `select * from leaderboard('mes', 'personas', null, 10)`), (r) => r.rows.length === 0 ? null : JSON.stringify(r.rows));
await ok('…pero sí al histórico', () => as(db, ana, `select * from leaderboard('todo', 'personas', null, 10)`), (r) => r.rows.length === 1 && r.rows[0].points === 10 ? null : JSON.stringify(r.rows));

// 2) Cifras de Inicio
const r2 = await report(ana, { title: 'Basura acumulada en la esquina' });
const r3 = await report(ana, { title: 'Poste caído frente a la escuela', province: 'La Vega', municipality: 'La Vega' });
await stepTo(db, inst, r2, 'en_proceso');
await as(db, inst, `insert into report_evidence (report_id, path, mime_type, size_bytes) values ($1, $1 || '/evidencia/e.webp', 'image/webp', 100)`, [r2]);
await stepTo(db, inst, r2, 'resuelto', 'Listo');
const pulse = async (who, province) => (await as(db, who, `select community_pulse($1) p`, [province])).rows[0].p;
await ok('Inicio (Santiago): nuevos de hoy, resueltos en 7 días y 14 días', () => pulse(ana, 'Santiago'), (p) => p.new_today === 2 && p.resolved_7d === 1 && p.daily_14.length === 14 && p.daily_14[13] === 2 ? null : JSON.stringify(p));
await ok('Inicio (todo el país) cuenta todas las provincias', () => pulse(ana, null), (p) => p.new_today === 3 ? null : JSON.stringify(p));
await ok('Los rechazados no cuentan', async () => { const admin = await makeUser(db, 'Ada Admin', { role: 'administrator' }); await as(db, admin, `select set_report_status($1, 'rechazado', 'Duplicado')`, [r3]); return pulse(ana, 'La Vega'); }, (p) => p.new_today === 0 ? null : JSON.stringify(p));
await ok('Un reporte de ayer en hora RD (11:30 p. m.) no cuenta como de hoy', async () => {
  const id = await report(ana, { title: 'Fuga de agua en la calle 3' });
  await db.query(`update reports set created_at = ((now() at time zone 'America/Santo_Domingo')::date - 1 + time '23:30') at time zone 'America/Santo_Domingo' where id = $1`, [id]);
  return pulse(ana, 'Santiago');
}, (p) => p.new_today === 2 && p.daily_14[12] === 1 ? null : JSON.stringify(p));
await ok('Funciona sin sesión (página pública)', () => pulse(null, 'Santiago'), (p) => typeof p.new_today === 'number' ? null : JSON.stringify(p));

// 3) Texto vacío → null
await ok('Reporte con municipio, sector y dirección vacíos se guarda sin dato', async () => {
  const id = await report(ana, { title: 'Árbol caído sobre la acera', municipality: '  ', sector: '', address: '' });
  return one(`select municipality, sector, address from reports where id = $1`, [id]);
}, (v) => v.municipality === null && v.sector === null && v.address === null ? null : JSON.stringify(v));
await ok('Perfil con sector y biografía vacíos se guarda sin dato', async () => {
  await as(db, ana, `update profiles set sector = '', bio = '   ', municipality = '' where id = $1`, [ana]);
  return one(`select municipality, sector, bio from profiles where id = $1`, [ana]);
}, (v) => v.municipality === null && v.sector === null && v.bio === null ? null : JSON.stringify(v));
await ok('Se recortan los espacios de los bordes', async () => {
  const id = await report(ana, { title: 'Bache grande en el puente', sector: '  Los Jardines  ' });
  return one(`select sector from reports where id = $1`, [id]);
}, (v) => v.sector === 'Los Jardines' ? null : JSON.stringify(v));

// La corrección de datos viejos funciona aunque haya filas antiguas de otros autores y reportes cerrados
await ok('Volver a aplicar la migración corrige datos viejos sin chocar con otros disparadores', async () => {
  await db.exec(`alter table reports disable trigger a_blank_report_fields; alter table profiles disable trigger a_blank_profile_fields;`);
  await db.query(`update reports set sector = '', municipality = '' where id = $1`, [r2]); // r2 está resuelto
  await db.query(`update profiles set sector = '' where id = $1`, [inst]);
  await db.exec(`alter table reports enable trigger a_blank_report_fields; alter table profiles enable trigger a_blank_profile_fields;`);
  await db.exec(readFileSync(ROOT + '/supabase/migrations/20261206020000_data_fixes.sql', 'utf8'));
  return { r: await one(`select sector, municipality, status from reports where id = $1`, [r2]), p: await one(`select sector from profiles where id = $1`, [inst]) };
}, (v) => v.r.sector === null && v.r.municipality === null && v.r.status === 'resuelto' && v.p.sector === null ? null : JSON.stringify(v));

const bad = results.filter((x) => !x.pass);
for (const x of results) console.log(x.pass ? 'OK ' : 'FALLA', x.desc, x.pass ? '' : x.info);
console.log(`\n${results.length - bad.length}/${results.length} pasan`);
process.exit(bad.length ? 1 : 0);
