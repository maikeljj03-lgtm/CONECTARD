// Módulos 6 y 7: asignación automática (RF-42), duplicados (RF-45), fotos sospechosas (RF-46),
// límite de IA (RF-44/47) y una prueba aleatoria con invariantes.
import { as, boot, makeUser, publish, stepTo } from './harness.mjs';

const db = await boot();
const results = [];
let section = '';
const sec = (name) => { section = name; };
async function ok(desc, fn, check) {
  try {
    const value = await fn();
    if (check) { const problem = await check(value); if (problem) return results.push({ section, desc, pass: false, info: problem }); }
    results.push({ section, desc, pass: true });
    return value;
  } catch (e) { results.push({ section, desc, pass: false, info: `error inesperado: ${e.message}` }); }
}
async function fails(desc, fn, pattern) {
  try {
    const value = await fn();
    results.push({ section, desc, pass: false, info: `debía fallar y funcionó (${JSON.stringify(value?.rows ?? value)?.slice(0, 160)})` });
  } catch (e) {
    if (pattern && !new RegExp(pattern, 'i').test(e.message)) return results.push({ section, desc, pass: false, info: `otro mensaje: ${e.message}` });
    results.push({ section, desc, pass: true });
  }
}
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const all = async (sql, params = []) => (await db.query(sql, params)).rows;
const reportSinAprobar = (who, o = {}) => as(db, who,
  `insert into reports (title, description, category, latitude, longitude, province, municipality, sector, is_anonymous)
   values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
  [o.title ?? 'Hoyo grande en la calle principal', o.description ?? 'Un hoyo muy grande frente a la escuela del barrio', o.category ?? 'baches',
   o.lat ?? 18.4700, o.lon ?? -69.9300, o.province ?? 'Distrito Nacional', o.municipality ?? 'Distrito Nacional', o.sector ?? 'Gazcue', o.anon ?? false],
).then((r) => r.rows[0].id);
// Flujo de aprobación: el reporte nace "En revisión" y la administración lo publica.
const report = (...args) => reportSinAprobar(...args).then(async (res) => { await publish(db, typeof res === 'string' ? res : res.rows[0].id); return res; });
const assigned = async (id) => (await one(`select assigned_institution_id a, assignment_mode m from reports where id=$1`, [id]));
const notes = async (who, kind = 'asignacion') => all(`select title, body, link from notifications where user_id=$1 and kind=$2 order by id`, [who, kind]);
// Las fotos se suben mientras el reporte espera aprobación. Para las pruebas de huellas se crean los
// reportes ya publicados, así que su foto se guarda como si se hubiera subido antes de aprobarlo
// (abriendo un momento el reporte a "En revisión" con permisos de la base).
const setStatusRaw = async (reportId, status) => {
  await db.query(`alter table reports disable trigger user`);
  try { await db.query(`update reports set status=$2 where id=$1`, [reportId, status]); }
  finally { await db.query(`alter table reports enable trigger user`); }
};
const whilePending = async (reportId, fn) => {
  const { status } = await one(`select status from reports where id=$1`, [reportId]);
  if (status === 'en_revision') return fn();
  await setStatusRaw(reportId, 'en_revision');
  try { return await fn(); } finally { await setStatusRaw(reportId, status); }
};
const media = (who, reportId, fp, camera = true, pos = 0) => whilePending(reportId, () => mediaUpload(who, reportId, fp, camera, pos));
const mediaUpload = (who, reportId, fp, camera = true, pos = 0) => as(db, who,
  `insert into report_media (report_id, path, kind, mime_type, size_bytes, position, fingerprint, camera_data)
   values ($1, $1 || '/' || $2 || '-' || gen_random_uuid() || '.webp', 'image', 'image/webp', 1000, $2, $3, $4) returning id`,
  [reportId, pos, fp, camera]).then((r) => r.rows[0].id);

const admin = await makeUser(db, 'Ana Admin', { role: 'administrator' });
const vecina = await makeUser(db, 'Berta Vecina', { province: 'Distrito Nacional' });
const vecino = await makeUser(db, 'Carlos Vecino', { province: 'Distrito Nacional' });
const tercera = await makeUser(db, 'Dora Tercera');
const ong = await makeUser(db, 'Fundacion Limpia', { role: 'organization' });
const volun = await makeUser(db, 'Victor Voluntario', { role: 'volunteer' });

// ================================================================ RF-42
sec('RF-42 · Asignación automática por ubicación y categoría');
const sinNadie = await report(vecina, { title: 'Farola apagada en la esquina', category: 'alumbrado', lat: 18.50, lon: -69.90 });
await ok('Sin institución en la zona, el reporte queda sin asignar', () => assigned(sinNadie), (a) => a.a === null && a.m === 'auto' ? null : JSON.stringify(a));

const adn = await makeUser(db, 'Ayuntamiento DN', { role: 'institution', province: 'Distrito Nacional' });
await ok('Al aparecer una institución en la provincia, recibe los reportes abiertos', () => assigned(sinNadie), (a) => a.a === adn ? null : JSON.stringify(a));
await ok('…con un solo aviso de resumen (no uno por reporte)', () => notes(adn), (n) => n.length === 1 && /asign/i.test(n[0].title) && n[0].link === '/gestion' ? null : JSON.stringify(n));

const r1 = await report(vecina);
await ok('Un reporte nuevo se asigna a la institución de su provincia', () => assigned(r1), (a) => a.a === adn ? null : JSON.stringify(a));
await ok('La institución recibe aviso con enlace al reporte', () => notes(adn), (n) => n.length === 2 && n[1].link === `/reporte/${r1}` && n[1].title.includes('Hoyo grande') ? null : JSON.stringify(n));
await ok('Se guarda la fecha de asignación', () => one(`select assigned_at is not null x from reports where id=$1`, [r1]), (r) => r.x ? null : 'sin fecha');

const caasd = await makeUser(db, 'CAASD', { role: 'institution', province: 'Santiago' });
await ok('El admin fija zona y categorías de una institución', () => as(db, admin, `select admin_set_institution_scope($1, 'Distrito Nacional', null, array['agua']) n`, [caasd]), (r) => r.rows[0].n === 0 ? null : JSON.stringify(r.rows));
const rAgua = await report(vecina, { title: 'Tubería rota inunda la calle', description: 'Sale agua limpia de una tubería rota desde ayer', category: 'agua', lat: 18.45, lon: -69.95 });
await ok('Agua en el DN va a la institución especializada (más específica que la general)', () => assigned(rAgua), (a) => a.a === caasd ? null : JSON.stringify(a));
const rBasura = await report(vecina, { title: 'Basura acumulada en la esquina', description: 'Hace una semana que no pasa el camión de la basura', category: 'basura', lat: 18.46, lon: -69.96 });
await ok('Basura en el DN sigue yendo al ayuntamiento', () => assigned(rBasura), (a) => a.a === adn ? null : JSON.stringify(a));

const junta = await makeUser(db, 'Junta Distrital', { role: 'institution', province: 'Santo Domingo', municipality: 'Santo Domingo Este' });
const asde = await makeUser(db, 'Ayuntamiento Santo Domingo', { role: 'institution', province: 'Santo Domingo' });
const rSde = await report(vecina, { province: 'Santo Domingo', municipality: 'santo domingo  este', lat: 18.49, lon: -69.85 });
await ok('El municipio gana a la provincia (sin importar mayúsculas ni espacios)', () => assigned(rSde), (a) => a.a === junta ? null : JSON.stringify(a));
const rSdn = await report(vecina, { province: 'Santo Domingo', municipality: 'Santo Domingo Norte', lat: 18.55, lon: -69.90 });
await ok('Otro municipio de la misma provincia va a la institución provincial', () => assigned(rSdn), (a) => a.a === asde ? null : JSON.stringify(a));
const rTilde = await report(vecina, { province: 'Santo Domingo', municipality: 'Sánto Dómingo Éste', lat: 18.491, lon: -69.851, title: 'Calle destruida por las lluvias' });
await ok('Las tildes no impiden reconocer el municipio', () => assigned(rTilde), (a) => a.a === junta ? null : JSON.stringify(a));

const antes = await all(`select id, assigned_institution_id a from reports where province='Distrito Nacional' and status='reportado' order by id`);
const adn2 = await makeUser(db, 'Obras Publicas DN', { role: 'institution', province: 'Distrito Nacional' });
await ok('Si llega otra institución igual de específica, los reportes ya asignados NO saltan a ella', () => all(`select id, assigned_institution_id a from reports where province='Distrito Nacional' and status='reportado' order by id`), (now) => JSON.stringify(now) === JSON.stringify(antes) ? null : JSON.stringify([antes, now]));
await ok('…ni recibe avisos de reasignación', () => notes(adn2), (n) => n.length === 0 ? null : JSON.stringify(n));
const rA = await report(vecino, { title: 'Bache en la avenida', lat: 18.40, lon: -69.99 });
await ok('Los nuevos van a la que tiene menos carga', () => assigned(rA), (a) => a.a === adn2 ? null : JSON.stringify(a));
const cargaAdn = (await one(`select count(*)::int n from reports where assigned_institution_id=$1 and status in ('reportado','en_revision','en_proceso')`, [adn])).n;
const extra = [];
for (let i = 0; i < cargaAdn + 1; i++) extra.push(await report(vecino, { title: 'Hoyo número ' + i + ' en la vía', lat: 18.30 + i * 0.01, lon: -70.05 }));
const rB = extra[0];
await ok('Al repartir varios, las dos quedan con carga pareja (diferencia ≤ 1)', () => all(`select assigned_institution_id a, count(*)::int n from reports where assigned_institution_id in ($1, $2) and status in ('reportado','en_revision','en_proceso') and category='baches' group by 1`, [adn, adn2]), async () => {
  const loads = await all(`select assigned_institution_id a, count(*)::int n from reports where assigned_institution_id in ($1, $2) and status in ('reportado','en_revision','en_proceso') group by 1`, [adn, adn2]);
  return loads.length === 2 && Math.abs(loads[0].n - loads[1].n) <= 1 ? null : JSON.stringify(loads);
});

sec('RF-42 · Solo la institución asignada gestiona');
const otra = (await assigned(rA)).a === adn ? adn2 : adn;
const duena = (await assigned(rA)).a;
// Flujo nuevo: la institución solo resuelve reportes aprobados; aquí se comprueba quién lo gestiona.
await fails('La otra institución de la misma provincia NO cambia el estado', () => as(db, otra, `select set_report_status($1, 'resuelto', null)`, [rA]), 'jurisdicción');
await ok('La institución asignada sí', () => as(db, duena, `select can_manage_report($1) x`, [rA]), (r) => r.rows[0].x === true ? null : 'no lo gestiona');
await ok('can_manage_report solo es verdadero para la asignada', async () => [
  (await as(db, duena, `select can_manage_report($1) x`, [rA])).rows[0].x,
  (await as(db, otra, `select can_manage_report($1) x`, [rA])).rows[0].x,
  (await as(db, vecino, `select can_manage_report($1) x`, [rA])).rows[0].x,
], (v) => JSON.stringify(v) === '[true,false,false]' ? null : JSON.stringify(v));
await fails('La institución NO puede cambiarse sola de zona', () => as(db, duena, `update profiles set province='Santiago' where id=$1`, [duena]), 'administración');
await fails('La institución NO puede cambiar sus categorías (columna protegida)', () => as(db, duena, `update profiles set service_categories=array['agua'] where id=$1`, [duena]), 'permission denied');
await fails('El autor NO puede asignarse una institución al crear', () => as(db, vecino, `insert into reports (title, description, category, latitude, longitude, province, assigned_institution_id) values ('Titulo valido', 'Descripcion valida larga', 'baches', 18.4, -69.9, 'Distrito Nacional', $1)`, [otra]), 'permission denied');
await fails('Nadie cambia la asignación directamente', () => as(db, duena, `update reports set assigned_institution_id=$2 where id=$1`, [rA, otra]), 'permission denied');

sec('RF-42 · Reasignación manual y cambios de zona');
await fails('Un no-admin NO reasigna', () => as(db, duena, `select admin_assign_report($1, $2)`, [rA, otra]), 'administrador');
await fails('No se asigna a quien no es institución', () => as(db, admin, `select admin_assign_report($1, $2)`, [rA, vecino]), 'institución activa');
await ok('El admin reasigna a mano', () => as(db, admin, `select admin_assign_report($1, $2) x`, [rA, otra]), (r) => r.rows[0].x === otra ? null : JSON.stringify(r.rows));
await ok('Queda en modo manual y la nueva institución gestiona', async () => [await assigned(rA), (await as(db, otra, `select can_manage_report($1) x`, [rA])).rows[0].x], ([a, c]) => a.m === 'manual' && a.a === otra && c ? null : JSON.stringify([a, c]));
await ok('La nueva institución recibe el aviso', () => notes(otra), (n) => n.some((x) => x.link === `/reporte/${rA}`) ? null : JSON.stringify(n));
await ok('Queda en la auditoría (antes → ahora)', () => one(`select details from admin_audit_log where action='asignar_reporte' order by id desc limit 1`), (r) => r.details.modo === 'manual' && r.details.ahora ? null : JSON.stringify(r));
await ok('Una reasignación manual NO se pierde cuando cambian las zonas', async () => {
  await as(db, admin, `select admin_set_institution_scope($1, 'Distrito Nacional', null, array['basura'])`, [otra]);
  const a = await assigned(rA);
  await as(db, admin, `select admin_set_institution_scope($1, 'Distrito Nacional', null, null)`, [otra]);
  return a;
}, (a) => a.a === otra && a.m === 'manual' ? null : JSON.stringify(a));
await ok('Volver a automática recalcula la institución', () => as(db, admin, `select admin_assign_report($1, null) x`, [rA]), async (r) => { const a = await assigned(rA); return a.m === 'auto' && a.a === r.rows[0].x && r.rows[0].x ? null : JSON.stringify([a, r.rows]); });

await ok('Al limitar categorías, los reportes abiertos que ya no le tocan se reasignan', async () => {
  await as(db, admin, `select admin_set_institution_scope($1, 'Distrito Nacional', null, array['agua','alumbrado'])`, [adn2]);
  return all(`select category, assigned_institution_id a from reports where province='Distrito Nacional' and status in ('reportado','en_revision','en_proceso') and assignment_mode='auto'`);
}, (rows) => rows.every((r) => r.a !== adn2 || ['agua', 'alumbrado'].includes(r.category)) ? null : JSON.stringify(rows));
await fails('Categorías inexistentes se rechazan', () => as(db, admin, `select admin_set_institution_scope($1, 'Distrito Nacional', null, array['inventada'])`, [adn2]), 'categoría');
await fails('La provincia es obligatoria', () => as(db, admin, `select admin_set_institution_scope($1, '  ', null, null)`, [adn2]), 'provincia');
await fails('Solo a instituciones', () => as(db, admin, `select admin_set_institution_scope($1, 'Distrito Nacional', null, null)`, [vecino]), 'no es una institución');
await ok('Marcar las 8 categorías equivale a "todas"', () => as(db, admin, `select admin_set_institution_scope($1, 'Distrito Nacional', null, array['basura','baches','alumbrado','agua','areas_verdes','seguridad','educacion','otros'])`, [adn2]), async () => { const r = await one(`select service_categories c from profiles where id=$1`, [adn2]); return r.c === null ? null : JSON.stringify(r); });
await ok('Queda en la auditoría el cambio de zona', () => one(`select details from admin_audit_log where action='zona_institucion' order by id desc limit 1`), (r) => r.details.categorias === 'Todas' && r.details.municipio === 'Toda la provincia' ? null : JSON.stringify(r));

await ok('Bloquear una institución pasa sus reportes abiertos a otra', async () => {
  await as(db, admin, `select admin_set_user_block($1, true, 'Cuenta comprometida')`, [junta]);
  return [await assigned(rSde), await assigned(rTilde)];
}, (list) => list.every((a) => a.a === asde) ? null : JSON.stringify(list));
await ok('Al desbloquearla vuelve a recibirlos (es la más específica)', async () => {
  await as(db, admin, `select admin_set_user_block($1, false, null)`, [junta]);
  return assigned(rSde);
}, (a) => a.a === junta ? null : JSON.stringify(a));
await ok('Quitarle el rol de institución también reasigna', async () => {
  await as(db, admin, `select admin_set_user_role($1, 'citizen', 'Ya no participa')`, [junta]);
  return assigned(rSde);
}, (a) => a.a === asde ? null : JSON.stringify(a));
await ok('Los reportes cerrados NO se reasignan (conservan su historial)', async () => {
  const closed = await report(vecina, { title: 'Arbol caido en la acera', category: 'areas_verdes', province: 'Santo Domingo', municipality: 'Santo Domingo Norte', lat: 18.60, lon: -69.80 });
  await as(db, admin, `select set_report_status($1, 'rechazado', 'Fuera de lugar')`, [closed]);
  const before = await assigned(closed);
  const nueva = await makeUser(db, 'Defensa Civil SD', { role: 'institution', province: 'Santo Domingo', municipality: 'Santo Domingo Norte' });
  return [before, await assigned(closed), nueva];
}, ([b, a]) => b.a === a.a ? null : JSON.stringify([b, a]));
await ok('El autor que cambia la categoría dentro de las 24 h reasigna su reporte', async () => {
  const r = await reportSinAprobar(vecino, { title: 'Agua sucia sale de la llave', description: 'Desde ayer sale agua sucia en todo el sector', category: 'otros', lat: 18.35, lon: -69.70 });
  const before = await assigned(r);
  await as(db, vecino, `select update_own_report($1, 'Agua sucia sale de la llave', 'Desde ayer sale agua sucia en todo el sector', 'agua', null, null, false)`, [r]);
  return [before, await assigned(r)];
}, ([b, a]) => b.a !== caasd && a.a === caasd ? null : JSON.stringify([b, a]));

sec('RF-42 · Vista pública y consola');
await ok('La vista pública muestra el nombre de la institución responsable', () => as(db, null, `select assigned_institution_name n, assigned_to_me m from public_reports where id=$1`, [rAgua]), (r) => r.rows[0].n === 'CAASD' && r.rows[0].m === false ? null : JSON.stringify(r.rows));
await ok('assigned_to_me es verdadero solo para la institución asignada', () => as(db, caasd, `select count(*)::int n from public_reports where assigned_to_me`), async (r) => {
  const real = await one(`select count(*)::int n from reports where assigned_institution_id=$1 and status in ('en_proceso', 'resuelto')`, [caasd]); // solo los publicados
  return r.rows[0].n === real.n && real.n > 0 ? null : JSON.stringify([r.rows, real]);
});
await ok('La vista pública NO expone ids internos de asignación', () => as(db, null, `select * from public_reports limit 1`), (r) => !('assigned_institution_id' in r.rows[0]) && !('author_id' in r.rows[0]) ? null : Object.keys(r.rows[0]).join(','));
await ok('admin_institutions lista zona, categorías y carga', () => as(db, admin, `select * from admin_institutions()`), (r) => r.rows.length >= 5 && r.rows.find((x) => x.id === caasd)?.service_categories?.[0] === 'agua' && r.rows.every((x) => Number.isInteger(x.open_reports)) ? null : JSON.stringify(r.rows.slice(0, 2)));
await fails('Un no-admin NO ve la lista de instituciones', () => as(db, caasd, `select * from admin_institutions()`), 'administrador');
await ok('Filtro "Sin asignar" en la consola', () => as(db, admin, `select id, assigned_institution_id from admin_reports_page(null,null,null,null,false,100,0,'sin_asignar',false,false)`), async (r) => {
  const real = await one(`select count(*)::int n from reports where assigned_institution_id is null`);
  return r.rows.length === real.n && r.rows.every((x) => x.assigned_institution_id === null) ? null : JSON.stringify([r.rows.length, real]);
});
await ok('Filtro por institución en la consola', () => as(db, admin, `select assigned_institution_id, assigned_institution_name from admin_reports_page(null,null,null,null,false,100,0,$1,false,false)`, [caasd]), (r) => r.rows.length > 0 && r.rows.every((x) => x.assigned_institution_id === caasd && x.assigned_institution_name === 'CAASD') ? null : JSON.stringify(r.rows));
await fails('Un filtro de responsable inválido da un mensaje claro', () => as(db, admin, `select * from admin_reports_page(null,null,null,null,false,10,0,'cualquier-cosa',false,false)`), 'no válido');
await ok('El resumen cuenta los reportes abiertos sin asignar', () => as(db, admin, `select admin_dashboard()->'queues' q`), async (r) => {
  const real = await one(`select count(*)::int n from reports where assigned_institution_id is null and status in ('reportado','en_revision','en_proceso')`);
  return r.rows[0].q.unassigned === real.n ? null : JSON.stringify([r.rows[0].q, real]);
});

// ================================================================ RF-45
sec('RF-45 · Reportes repetidos cerca');
const base = await report(vecina, { title: 'Hoyo enorme en la calle Duarte', description: 'Hay un hoyo enorme en la calle Duarte frente al colmado', lat: 18.4800, lon: -69.9100 });
await ok('El original no se marca como duplicado', () => one(`select possible_duplicate_of d from reports where id=$1`, [base]), (r) => r.d === null ? null : JSON.stringify(r));
await ok('Al escribir uno parecido a 60 m, se sugiere el existente', () => as(db, vecino, `select * from nearby_similar_reports(18.4805, -69.9100, 'baches', 'Hoyo en la calle Duarte', 'El hoyo de la calle Duarte sigue creciendo')`), (r) => r.rows[0]?.id === base && r.rows[0].distance_m > 40 && r.rows[0].distance_m < 70 && Number(r.rows[0].similarity) > 0.5 && r.rows[0].is_mine === false ? null : JSON.stringify(r.rows));
await ok('La sugerencia NO revela al autor', () => as(db, vecino, `select * from nearby_similar_reports(18.4805, -69.9100, 'baches', 'Hoyo', null)`), (r) => r.rows.length && !Object.keys(r.rows[0]).some((k) => k.includes('author')) ? null : Object.keys(r.rows[0] ?? {}).join(','));
await ok('Otra categoría NO se sugiere', () => as(db, vecino, `select * from nearby_similar_reports(18.4805, -69.9100, 'basura', 'Hoyo en la calle Duarte', null)`), (r) => r.rows.every((x) => x.id !== base) ? null : JSON.stringify(r.rows));
await ok('A más de 150 m NO se sugiere', () => as(db, vecino, `select * from nearby_similar_reports(18.4820, -69.9100, 'baches', 'Hoyo en la calle Duarte', null)`), (r) => r.rows.every((x) => x.id !== base) ? null : JSON.stringify(r.rows));
await fails('Sin sesión no se consulta', () => as(db, null, `select * from nearby_similar_reports(18.48, -69.91, 'baches', 'x', null)`), 'permission denied');
await ok('Con datos vacíos no falla (devuelve nada)', () => as(db, vecino, `select * from nearby_similar_reports(null, null, null, null, null)`), (r) => r.rows.length === 0 ? null : 'devolvió filas');

const dup = await report(vecino, { title: 'Hoyo en la calle Duarte', description: 'El hoyo de la calle Duarte sigue creciendo y es peligroso', lat: 18.4805, lon: -69.9100 });
await ok('Si lo envía igual, queda marcado como posible duplicado del original', () => one(`select possible_duplicate_of d from reports where id=$1`, [dup]), (r) => r.d === base ? null : JSON.stringify(r));
const near = await report(tercera, { title: 'Peligro para los niños', description: 'Los niños pasan por aquí todos los días', lat: 18.48001, lon: -69.91001 });
await ok('A menos de 30 m y misma categoría se marca aunque el texto sea distinto', () => one(`select possible_duplicate_of d from reports where id=$1`, [near]), (r) => r.d !== null ? null : JSON.stringify(r));
const far = await report(tercera, { title: 'Hoyo en la calle Duarte', description: 'Otro hoyo distinto en la calle Duarte', lat: 18.4813, lon: -69.9100 });
await ok('A 145 m con el mismo texto también se marca', () => one(`select possible_duplicate_of d from reports where id=$1`, [far]), (r) => r.d !== null ? null : JSON.stringify(r));
const diff = await report(tercera, { title: 'Semaforo dañado en el cruce', description: 'El semaforo no funciona desde la noche', category: 'seguridad', lat: 18.4805, lon: -69.9100 });
await ok('Otra categoría en el mismo punto NO se marca', () => one(`select possible_duplicate_of d from reports where id=$1`, [diff]), (r) => r.d === null ? null : JSON.stringify(r));
await ok('Un duplicado siempre apunta a un reporte MÁS ANTIGUO (no hay ciclos)', () => all(`select r.id from reports r join reports o on o.id = r.possible_duplicate_of where o.created_at >= r.created_at`), (rows) => rows.length === 0 ? null : JSON.stringify(rows));
await ok('La consola filtra los posibles duplicados con el título del original', () => as(db, admin, `select id, duplicate_title from admin_reports_page(null,null,null,null,false,100,0,null,true,false)`), (r) => r.rows.some((x) => x.id === dup && x.duplicate_title === 'Hoyo enorme en la calle Duarte') ? null : JSON.stringify(r.rows));
await ok('El resumen cuenta los duplicados pendientes', () => as(db, admin, `select (admin_dashboard()->'queues'->>'duplicates')::int n`), (r) => r.rows[0].n >= 3 ? null : JSON.stringify(r.rows));

sec('RF-45 · La moderación une o descarta');
await as(db, tercera, `select toggle_report_support($1)`, [dup]);
await as(db, volun, `select toggle_report_volunteer($1)`, [dup]);
await fails('Un no-admin NO une duplicados', () => as(db, vecino, `select admin_resolve_duplicate($1, true, null)`, [dup]), 'administrador');
await fails('No se une consigo mismo', () => as(db, admin, `select admin_resolve_duplicate($1, true, $1)`, [dup]), 'consigo mismo');
await ok('El admin une el duplicado con el original', () => as(db, admin, `select admin_resolve_duplicate($1, true, null)`, [dup]));
await ok('El duplicado queda rechazado con una nota que nombra al original', () => one(`select r.status, r.duplicate_review, (select note from report_status_history h where h.report_id=r.id order by id desc limit 1) note from reports r where id=$1`, [dup]), (r) => r.status === 'rechazado' && r.duplicate_review === 'unido' && r.note.includes('Hoyo enorme en la calle Duarte') ? null : JSON.stringify(r));
await ok('Los apoyos y voluntarios pasan al original, y su autor también lo apoya', () => all(`select 'apoyo' t, user_id from report_supports where report_id=$1 union all select 'vol', user_id from report_volunteers where report_id=$1`, [base]), (rows) => {
  const has = (t, u) => rows.some((x) => x.t === t && x.user_id === u);
  return has('apoyo', tercera) && has('apoyo', vecino) && has('vol', volun) ? null : JSON.stringify(rows);
});
await ok('El duplicado queda sin apoyos ni voluntarios (nadie cuenta doble)', () => one(`select (select count(*) from report_supports where report_id=$1)::int s, (select count(*) from report_volunteers where report_id=$1)::int v`, [dup]), (r) => r.s === 0 && r.v === 0 ? null : JSON.stringify(r));
await ok('Los puntos de apoyo no se duplican (uno por reporte apoyado)', () => all(`select ref_id, count(*)::int n from point_events where user_id=$1 and action='apoyo' group by ref_id`, [tercera]), (rows) => rows.every((x) => x.n === 1) && rows.some((x) => x.ref_id === base) && !rows.some((x) => x.ref_id === dup) ? null : JSON.stringify(rows));
// Flujo nuevo: un reporte rechazado (unido) solo lo ven su autor y la administración.
await ok('La vista pública dice a qué reporte se unió', () => as(db, vecino, `select merged_into from public_reports where id=$1`, [dup]), (r) => r.rows[0].merged_into === base ? null : JSON.stringify(r.rows));
await ok('El autor recibe el aviso del rechazo con el motivo', () => notes(vecino, 'estado'), (n) => n.some((x) => x.body?.includes('Hoyo enorme')) ? null : JSON.stringify(n));
await ok('Queda en la auditoría', () => one(`select details from admin_audit_log where action='unir_duplicado' order by id desc limit 1`), (r) => r.details.original_id === base ? null : JSON.stringify(r));
await fails('La institución NO puede reabrir un duplicado ya unido', async () => {
  const inst = (await assigned(dup)).a;
  return as(db, inst, `select set_report_status($1, 'en_proceso', null)`, [dup]);
}, 'se unió a otro|avanzar en orden|después de que administración');
await fails('No se une dos veces (ya está cerrado)', () => as(db, admin, `select admin_resolve_duplicate($1, true, null)`, [dup]), 'cerrado');
await ok('Si el administrador lo restaura, deja de contar como unido', async () => {
  const extraDup = await report(vecina, { title: 'Hoyo enorme calle Duarte', description: 'Repito el reporte del hoyo de la calle Duarte', lat: 18.48002, lon: -69.91002 });
  await as(db, admin, `select admin_resolve_duplicate($1, true, $2)`, [extraDup, base]);
  await as(db, admin, `select set_report_status($1, 'en_revision', null)`, [extraDup]);
  return one(`select status, duplicate_review, possible_duplicate_of from reports where id=$1`, [extraDup]);
}, (r) => r.status === 'en_revision' && r.duplicate_review === null && r.possible_duplicate_of === null ? null : JSON.stringify(r));
await ok('Descartar quita la marca y no vuelve a aparecer', async () => {
  await as(db, admin, `select admin_resolve_duplicate($1, false, null)`, [far]);
  return one(`select possible_duplicate_of d, duplicate_review r from reports where id=$1`, [far]);
}, (r) => r.d === null && r.r === 'descartado' ? null : JSON.stringify(r));
await ok('Aunque el autor lo edite después, NO se vuelve a marcar', async () => {
  await whilePending(far, () => as(db, tercera, `select update_own_report($1, 'Hoyo en la calle Duarte otra vez', 'Otro hoyo distinto en la calle Duarte', 'baches', null, null, false)`, [far]));
  return one(`select possible_duplicate_of d from reports where id=$1`, [far]);
}, (r) => r.d === null ? null : JSON.stringify(r));
await fails('No se une a un original cerrado', async () => {
  const closedOrig = await report(vecina, { title: 'Bache viejo de la avenida', lat: 18.30, lon: -70.10 });
  await as(db, admin, `select set_report_status($1, 'rechazado', 'Prueba')`, [closedOrig]);
  return as(db, admin, `select admin_resolve_duplicate($1, true, $2)`, [near, closedOrig]);
}, 'cerrado');
await ok('Un usuario apoya el original desde la sugerencia (flujo "Apóyalo")', () => as(db, ong, `select toggle_report_support($1) x`, [base]), (r) => r.rows[0].x === true ? null : 'no');
await ok('…y la sugerencia lo refleja como apoyado', () => as(db, ong, `select supported_by_me s from nearby_similar_reports(18.48, -69.91, 'baches', 'Hoyo enorme', null) where id=$1`, [base]), (r) => r.rows[0]?.s === true ? null : JSON.stringify(r.rows));

// ================================================================ RF-46
sec('RF-46 · Fotos repetidas o sin datos de cámara');
const fpA = 'a5b3c7d91e2f4860';
const flip = (hex, bits) => { let v = BigInt('0x' + hex); for (let i = 0; i < bits; i++) v ^= 1n << BigInt(i * 7 % 64); return v.toString(16).padStart(16, '0'); };
const m1 = await media(vecina, base, fpA, true);
await ok('La primera foto no se marca', () => all(`select reason from media_flags where media_id=$1`, [m1]), (r) => r.length === 0 ? null : JSON.stringify(r));
const rOtra = await report(tercera, { title: 'Contenedor lleno en el parque', category: 'basura', description: 'El contenedor del parque está lleno hace días', lat: 18.20, lon: -70.30 });
const m2 = await media(tercera, rOtra, flip(fpA, 3), true);
await ok('La misma foto (con 3 bits de diferencia) en el reporte de OTRA persona se marca como repetida', () => one(`select reason, matched_media_id, matched_report_id, distance from media_flags where media_id=$1`, [m2]), (r) => r?.reason === 'repetida' && r.matched_media_id === m1 && r.matched_report_id === base && r.distance === 3 ? null : JSON.stringify(r));
const m3 = await media(tercera, rOtra, flip(fpA, 12), true, 1);
await ok('Una foto distinta (12 bits) NO se marca', () => all(`select reason from media_flags where media_id=$1`, [m3]), (r) => r.length === 0 ? null : JSON.stringify(r));
const rPropio = await report(vecina, { title: 'Otro problema del mismo vecino', category: 'otros', description: 'Una descripción suficientemente larga', lat: 18.21, lon: -70.31 });
await media(vecina, base, 'c3c3a5a55a5a3c3c', true, 1);
const m4 = await media(vecina, rPropio, 'c3c3a5a55a5a3c3c', true);
await ok('Reusar MI propia foto en otro reporte NO se marca como repetida', () => all(`select reason from media_flags where media_id=$1`, [m4]), (r) => r.length === 0 ? null : JSON.stringify(r));
const m5 = await media(tercera, rOtra, '0000000000000000', true, 2);
const rLiso = await report(vecino, { title: 'Pared pintada con grafiti', category: 'otros', description: 'Pintaron toda la pared de la escuela', lat: 18.22, lon: -70.32 });
const m6 = await media(vecino, rLiso, '0000000000000001', true);
await ok('Fotos lisas (huella casi vacía) no se comparan entre sí', () => all(`select reason from media_flags where media_id in ($1, $2)`, [m5, m6]), (r) => r.length === 0 ? null : JSON.stringify(r));
const m7 = await media(tercera, far, 'ffff0000ffff0000', false, 1);
await ok('Una foto sin datos de cámara se marca como "sin_camara"', () => all(`select reason from media_flags where media_id=$1`, [m7]), (r) => r.length === 1 && r[0].reason === 'sin_camara' ? null : JSON.stringify(r));
const m8 = await media(tercera, far, null, null, 2);
await ok('Si no se pudo saber (null), no se marca', () => all(`select reason from media_flags where media_id=$1`, [m8]), (r) => r.length === 0 ? null : JSON.stringify(r));
await fails('Una huella con formato inválido se rechaza', () => media(tercera, far, 'XYZ', true, 3), 'fingerprint_valid');
await fails('Solo el admin lee las marcas (otros no ven nada)', async () => { const r = await as(db, tercera, `select count(*)::int n from media_flags`); if (r.rows[0].n === 0) throw new Error('vacio ok'); return r; }, 'vacio ok');
await fails('Sin sesión tampoco', () => as(db, null, `select * from media_flags`), 'permission denied');
await ok('El admin las ve y la consola cuenta las fotos sospechosas', () => as(db, admin, `select id, suspicious_media from admin_reports_page(null,null,null,null,false,100,0,null,false,true)`), (r) => r.rows.some((x) => x.id === rOtra && x.suspicious_media === 1) && r.rows.some((x) => x.id === far) && r.rows.every((x) => x.suspicious_media > 0) ? null : JSON.stringify(r.rows));
await fails('Nadie inserta marcas a mano', () => as(db, tercera, `insert into media_flags (media_id, report_id, reason) values ($1, $2, 'repetida')`, [m3, rOtra]), 'permission denied');
await ok('Al borrar la foto se borra su marca', async () => { await whilePending(rOtra, () => as(db, tercera, `delete from report_media where id=$1`, [m2])); return all(`select * from media_flags where media_id=$1`, [m2]); }, (r) => r.length === 0 ? null : 'quedó');

// ================================================================ RF-44 / RF-47
sec('RF-44 / RF-47 · Límite diario de la IA');
await fails('Sin sesión no se usa', () => as(db, null, `select consume_ai_quota('chat')`), 'permission denied');
await ok('El primer uso devuelve cuántos quedan', () => as(db, vecina, `select consume_ai_quota('chat') n`), (r) => r.rows[0].n === 39 ? null : JSON.stringify(r.rows));
await fails('Una función inventada se rechaza', () => as(db, vecina, `select consume_ai_quota('otra')`), 'no válida');
await ok('Cada función tiene su propio límite', () => as(db, vecina, `select consume_ai_quota('foto') n`), (r) => r.rows[0].n === 29 ? null : JSON.stringify(r.rows));
await ok('Se llega al límite exacto de 30 fotos', async () => { let last; for (let i = 0; i < 29; i++) last = (await as(db, vecina, `select consume_ai_quota('foto') n`)).rows[0].n; return last; }, (n) => n === 0 ? null : String(n));
await fails('El uso 31 del día se rechaza con mensaje claro', () => as(db, vecina, `select consume_ai_quota('foto')`), 'límite de hoy');
await ok('Pasadas 24 h se libera', async () => { await db.query(`update ai_usage set created_at = now() - interval '25 hours' where user_id=$1`, [vecina]); return as(db, vecina, `select consume_ai_quota('foto') n`); }, (r) => r.rows[0].n === 29 ? null : JSON.stringify(r.rows));
await fails('Nadie lee la tabla de uso', () => as(db, vecina, `select * from ai_usage`), 'permission denied');
await ok('Un bloqueado no puede usar la IA', async () => {
  await as(db, admin, `select admin_set_user_block($1, true, 'Spam')`, [tercera]);
  try { await as(db, tercera, `select consume_ai_quota('chat')`); return 'pudo'; } catch (e) { return /bloqueada/.test(e.message) ? null : e.message; } finally { await as(db, admin, `select admin_set_user_block($1, false, null)`, [tercera]); }
}, (v) => v);

// ================================================================ Prueba aleatoria
sec('Prueba aleatoria: 60 rondas con invariantes');
{
  let seed = 4242;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const cats = ['basura', 'baches', 'alumbrado', 'agua', 'areas_verdes', 'seguridad'];
  const places = [
    { province: 'Distrito Nacional', municipality: 'Distrito Nacional', lat: 18.4700, lon: -69.9300 },
    { province: 'Santo Domingo', municipality: 'Santo Domingo Este', lat: 18.4900, lon: -69.8500 },
    { province: 'Santo Domingo', municipality: 'Santo Domingo Norte', lat: 18.5500, lon: -69.9000 },
    { province: 'Santiago', municipality: 'Santiago de los Caballeros', lat: 19.4500, lon: -70.7000 },
    { province: 'La Vega', municipality: 'La Vega', lat: 19.2200, lon: -70.5300 },
  ];
  const titles = ['Hoyo en la calle principal', 'Basura acumulada en la esquina', 'Farola apagada frente al parque', 'Tubería rota en la acera', 'Árbol caído bloquea el paso', 'Hoyo peligroso cerca de la escuela'];
  const people = [vecina, vecino, tercera, ong, volun];
  for (let i = 0; i < 4; i++) people.push(await makeUser(db, `Persona Azar ${i}`));
  const insts = [adn, adn2, caasd, asde];
  for (let i = 0; i < 3; i++) insts.push(await makeUser(db, `Institucion Azar ${i}`, { role: 'institution', province: pick(places).province }));
  const fps = Array.from({ length: 6 }, (_, i) => (BigInt('0x9e3779b97f4a7c15') * BigInt(i + 3) % (1n << 64n)).toString(16).padStart(16, '0'));
  const myReports = [];
  const problems = [];
  let actions = 0, expectedErrors = 0;
  const expected = /avanzar en orden|se unió a otro|row-level security|jurisdicción|cerrado|ya está en ese estado|institución activa|consigo mismo|apoyar tu propio|período|editar|evidencia|Indica con qué|no se pueden sumar|ya se unió|organización|Solo|máximo|bloqueada|publicado|después de que administración|aprobación administrativa/i;

  for (let round = 0; round < 60; round++) {
    for (let step = 0; step < 15; step++) {
      actions++;
      const roll = rnd();
      try {
        if (roll < 0.30) {
          const place = pick(places);
          const jitter = () => (rnd() - 0.5) * 0.0024;
          const id = await report(pick(people), { title: pick(titles), description: 'Descripción del problema número ' + round + ' en la zona', category: pick(cats), province: place.province, municipality: place.municipality, lat: place.lat + jitter(), lon: place.lon + jitter() });
          myReports.push(id);
        } else if (roll < 0.40 && myReports.length) {
          const id = pick(myReports);
          const owner = (await one(`select author_id from reports where id=$1`, [id])).author_id;
          await media(owner, id, pick(fps), rnd() < 0.7 ? true : rnd() < 0.5 ? false : null, Math.floor(rnd() * 5));
        } else if (roll < 0.50) {
          const inst = pick(insts);
          const cs = rnd() < 0.4 ? null : cats.filter(() => rnd() < 0.4);
          await as(db, admin, `select admin_set_institution_scope($1, $2, $3, $4::text[])`, [inst, pick(places).province, rnd() < 0.5 ? null : pick(places).municipality, cs && cs.length ? `{${cs.join(',')}}` : null]);
        } else if (roll < 0.56) {
          const inst = pick(insts);
          const blocked = (await one(`select is_blocked b from profiles where id=$1`, [inst])).b;
          await as(db, admin, `select admin_set_user_block($1, $2, $3)`, [inst, !blocked, blocked ? null : 'Prueba aleatoria']);
        } else if (roll < 0.64 && myReports.length) {
          await as(db, admin, `select admin_assign_report($1, $2)`, [pick(myReports), rnd() < 0.4 ? null : pick(insts)]);
        } else if (roll < 0.74 && myReports.length) {
          const id = pick(myReports);
          await as(db, pick(insts), `select set_report_status($1, $2, $3)`, [id, pick(['en_revision', 'en_proceso', 'rechazado']), 'Nota de prueba']);
        } else if (roll < 0.82 && myReports.length) {
          const flagged = await one(`select id from reports where possible_duplicate_of is not null and duplicate_review is null order by random() limit 1`);
          if (flagged) await as(db, admin, `select admin_resolve_duplicate($1, $2, null)`, [flagged.id, rnd() < 0.6]);
        } else if (roll < 0.92 && myReports.length) {
          await as(db, pick(people), `select toggle_report_support($1)`, [pick(myReports)]);
        } else if (myReports.length) {
          const id = pick(myReports);
          const r = await one(`select author_id, title, description from reports where id=$1`, [id]);
          await as(db, r.author_id, `select update_own_report($1, $2, $3, $4, null, null, false)`, [id, r.title, r.description, pick(cats)]);
        }
      } catch (e) {
        if (expected.test(e.message)) expectedErrors++;
        else problems.push(`ronda ${round}: ${e.message}`);
      }
    }

    // Invariantes después de cada ronda.
    const wrongAssign = await all(`select id from reports r where r.assignment_mode='auto' and r.status in ('reportado','en_revision','en_proceso') and (
        (r.assigned_institution_id is null) <> (pick_institution(r.province, r.municipality, r.category) is null)
        or institution_rank(r.assigned_institution_id, r.province, r.municipality, r.category) is distinct from institution_rank(pick_institution(r.province, r.municipality, r.category), r.province, r.municipality, r.category))`);
    if (wrongAssign.length) problems.push(`ronda ${round}: ${wrongAssign.length} reportes automáticos con institución equivocada`);
    const badAssignee = await all(`select r.id from reports r join profiles p on p.id=r.assigned_institution_id where p.role <> 'institution'`);
    if (badAssignee.length) problems.push(`ronda ${round}: asignado a quien no es institución`);
    const blockedOpen = await all(`select r.id from reports r join profiles p on p.id=r.assigned_institution_id where p.is_blocked and r.assignment_mode='auto' and r.status in ('reportado','en_revision','en_proceso')`);
    if (blockedOpen.length) problems.push(`ronda ${round}: reportes abiertos en una institución bloqueada`);
    const cycles = await all(`select r.id from reports r join reports o on o.id = r.possible_duplicate_of where o.created_at >= r.created_at or r.id = o.id`);
    if (cycles.length) problems.push(`ronda ${round}: duplicado que apunta a uno más nuevo o a sí mismo`);
    const merged = await all(`select r.id from reports r where r.duplicate_review='unido' and (r.status <> 'rechazado' or exists (select 1 from report_supports s where s.report_id=r.id) or exists (select 1 from report_volunteers v where v.report_id=r.id))`);
    if (merged.length) problems.push(`ronda ${round}: duplicado unido que sigue abierto o con apoyos`);
    const sameAuthor = await all(`select f.id from media_flags f join reports a on a.id=f.report_id join reports b on b.id=f.matched_report_id where f.reason='repetida' and a.author_id=b.author_id`);
    if (sameAuthor.length) problems.push(`ronda ${round}: foto marcada como repetida del mismo autor`);
    const farMatch = await all(`select f.id from media_flags f join report_media a on a.id=f.media_id join report_media b on b.id=f.matched_media_id where f.reason='repetida' and fingerprint_distance(a.fingerprint, b.fingerprint) > 6`);
    if (farMatch.length) problems.push(`ronda ${round}: foto marcada como repetida sin parecerse`);
    const noteToNonInst = await all(`select n.id from notifications n join profiles p on p.id=n.user_id where n.kind='asignacion' and p.role <> 'institution' and n.created_at > now() - interval '1 minute' and not exists (select 1 from admin_audit_log a where a.action='cambiar_rol' and a.target_id=p.id)`);
    if (noteToNonInst.length) problems.push(`ronda ${round}: aviso de asignación a quien no es institución`);
    const selfSupport = await all(`select s.report_id from report_supports s join reports r on r.id=s.report_id where r.author_id=s.user_id`);
    if (selfSupport.length) problems.push(`ronda ${round}: alguien apoya su propio reporte`);
    const manageMismatch = await all(`select r.id from reports r cross join lateral (select p.id from profiles p where p.role='institution' limit 3) i where (r.assigned_institution_id = i.id) is distinct from true and false`);
    if (manageMismatch.length) problems.push('imposible');
    const pts = await all(`select user_id, action, ref_id, count(*) from point_events group by 1,2,3 having count(*) > 1`);
    if (pts.length) problems.push(`ronda ${round}: puntos duplicados`);
    if (problems.length > 5) break;
  }

  // Verificación final de quién gestiona: para una muestra de reportes, solo la institución asignada.
  const sample = await all(`select id, assigned_institution_id from reports order by random() limit 25`);
  for (const r of sample) {
    for (const inst of insts) {
      const can = (await as(db, inst, `select can_manage_report($1) x`, [r.id])).rows[0].x;
      if (can !== (r.assigned_institution_id === inst)) problems.push(`can_manage_report incoherente en ${r.id}`);
    }
  }
  const stats = await one(`select (select count(*) from reports)::int reports, (select count(*) from reports where possible_duplicate_of is not null)::int dups, (select count(*) from reports where duplicate_review='unido')::int merged, (select count(*) from media_flags)::int flags, (select count(*) from notifications where kind='asignacion')::int notices`);
  await ok(`60 rondas, ${actions} acciones (${expectedErrors} rechazos esperados): asignación, duplicados y fotos siempre coherentes · ${JSON.stringify(stats)}`, async () => problems, (p) => p.length ? p.slice(0, 6).join(' | ') : null);
}

// ================================================================ Resultado
let current = '';
for (const r of results) {
  if (r.section !== current) { current = r.section; console.log(`\n### ${current}`); }
  console.log(`  ${r.pass ? 'OK ' : 'MAL'} ${r.desc}${r.pass ? '' : '  →  ' + r.info}`);
}
const bad = results.filter((r) => !r.pass).length;
console.log(`\nTOTAL MÓDULOS 6 Y 7: ${results.length} casos · ${results.length - bad} bien · ${bad} con problema`);
