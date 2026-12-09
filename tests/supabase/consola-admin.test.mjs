// Consola de administración: bloqueo, auditoría, listas, ficha, resumen y prueba aleatoria de 100 rondas.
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
    if (value && value.affectedRows === 0 && pattern === 'ROWS0') return results.push({ section, desc, pass: true });
    results.push({ section, desc, pass: false, info: `debía fallar y funcionó (${JSON.stringify(value?.rows ?? value?.affectedRows)?.slice(0, 120)})` });
  } catch (e) {
    if (pattern && pattern !== 'ROWS0' && !new RegExp(pattern, 'i').test(e.message)) return results.push({ section, desc, pass: false, info: `otro mensaje: ${e.message}` });
    results.push({ section, desc, pass: true });
  }
}
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];
const nuevoSinAprobar = (who, title = 'Hoyo en la calle principal', anon = false) => as(db, who,
  `insert into reports (title, description, category, latitude, longitude, province, municipality, sector, is_anonymous) values ($1, 'Un hoyo muy grande frente a la escuela', 'baches', 18.48, -69.93, 'Distrito Nacional', 'Distrito Nacional', 'Gazcue', $2) returning id`, [title, anon]).then((r) => r.rows[0].id);
// Flujo de aprobación: el reporte nace "En revisión" y la administración lo publica.
const nuevo = (...args) => nuevoSinAprobar(...args).then(async (res) => { await publish(db, typeof res === 'string' ? res : res.rows[0].id); return res; });
const audit = async () => (await db.query(`select action, target_type, target_label, details from admin_audit_log order by id`)).rows;

const admin = await makeUser(db, 'Ana Admin', { role: 'administrator' });
const admin2 = await makeUser(db, 'Beto Admin', { role: 'administrator' });
const malo = await makeUser(db, 'Mario Malo', { province: 'Distrito Nacional' });
const vecina = await makeUser(db, 'Berta Vecina', { province: 'Distrito Nacional' });
const volun = await makeUser(db, 'Victor Voluntario', { role: 'volunteer' });
const ong = await makeUser(db, 'Fundacion Limpia', { role: 'organization' });
const inst = await makeUser(db, 'Ayuntamiento DN', { role: 'institution', province: 'Distrito Nacional' });
await db.query(`update auth.users set last_sign_in_at = now() - interval '2 hours' where id = $1`, [vecina]);
const R = await nuevo(vecina);
const RM = await nuevoSinAprobar(malo, 'Reporte del usuario malo');

// ================================================================ RF-39 bloqueo
sec('RF-39 · Bloqueo de cuentas');
await fails('Un no-administrador NO puede bloquear', () => as(db, vecina, `select admin_set_user_block($1, true, 'x')`, [malo]), 'administrador');
await fails('Bloquear sin motivo no se permite', () => as(db, admin, `select admin_set_user_block($1, true, null)`, [malo]), 'motivo');
await fails('Nadie se bloquea a sí mismo', () => as(db, admin, `select admin_set_user_block($1, true, 'x')`, [admin]), 'propia');
await fails('No se bloquea a otro administrador', () => as(db, admin, `select admin_set_user_block($1, true, 'x')`, [admin2]), 'otro administrador');
await ok('El administrador bloquea con motivo', () => as(db, admin, `select admin_set_user_block($1, true, 'Spam repetido')`, [malo]));
await ok('Queda marcado con motivo, fecha y quién lo bloqueó', () => one(`select is_blocked, blocked_reason, blocked_at is not null f, blocked_by from profiles where id=$1`, [malo]), (r) => r.is_blocked && r.blocked_reason === 'Spam repetido' && r.f && r.blocked_by === admin ? null : JSON.stringify(r));
await ok('Se cierra también el inicio de sesión (banned_until)', () => one(`select banned_until from auth.users where id=$1`, [malo]), (r) => r.banned_until ? null : 'sin ban');
const block = 'bloqueada';
await fails('Bloqueado: NO crea reportes', () => nuevo(malo, 'Otro reporte de spam'), block);
await fails('Bloqueado: NO comenta', () => as(db, malo, `select add_report_comment($1, 'hola', null)`, [R]), block);
await fails('Bloqueado: NO apoya', () => as(db, malo, `select toggle_report_support($1)`, [R]), block);
await fails('Bloqueado: NO denuncia', () => as(db, malo, `select flag_content('report', $1, 'spam', null)`, [R]), block);
await fails('Bloqueado: NO edita su perfil', () => as(db, malo, `update profiles set bio='hola' where id=$1`, [malo]), block);
await fails('Bloqueado: NO edita su reporte', () => as(db, malo, `select update_own_report($1, 'Titulo nuevo valido', 'Descripcion nueva valida', 'baches', null, null, null)`, [RM]), block);
await fails('Bloqueado: NO elimina su reporte (no puede borrar evidencia de moderación)', () => as(db, malo, `select delete_own_report($1)`, [RM]), block);
await fails('Bloqueado: NO puede activar voluntariado', () => as(db, malo, `select activate_volunteer_role()`), block);
await fails('Bloqueado: NO envía verificación de ONG', () => as(db, malo, `insert into verification_requests (requested_role, organization_name, organization_type, contact_name, contact_phone, coverage_area, document_paths) values ('organization','X','ong','Pepe','809-555-1234','SD', array[$1 || '/d.pdf'])`, [malo]), block);
await ok('Bloqueado: SÍ puede leer los reportes públicos', () => as(db, malo, `select count(*)::int n from public_reports`), (r) => r.rows[0].n >= 2 ? null : 'no');
await ok('Bloqueado: SÍ puede leer y marcar sus notificaciones', () => as(db, malo, `select mark_all_notifications_read() n`));
await ok('La app sabe que está bloqueado (current_user_blocked)', () => as(db, malo, `select current_user_blocked() b`), (r) => r.rows[0].b === true ? null : 'false');
await ok('Desbloquear devuelve el acceso', async () => { await as(db, admin, `select admin_set_user_block($1, false, null)`, [malo]); return [await one(`select is_blocked, blocked_reason from profiles where id=$1`, [malo]), await one(`select banned_until from auth.users where id=$1`, [malo])]; }, ([p, u]) => !p.is_blocked && !p.blocked_reason && !u.banned_until ? null : JSON.stringify([p, u]));
await ok('Ya desbloqueado, vuelve a poder comentar', () => as(db, malo, `select add_report_comment($1, 'Ya me porto bien', null)`, [R]));
await fails('Nadie cambia su propio bloqueo (columna protegida)', () => as(db, malo, `update profiles set is_blocked=false where id=$1`, [malo]), 'permission denied');

// ================================================================ RF-52 auditoría
sec('RF-52 · Registro de auditoría');
await db.query(`delete from admin_audit_log`);
await as(db, admin, `select admin_set_user_block($1, true, 'Insultos')`, [malo]);
await as(db, admin, `select admin_set_user_block($1, false, null)`, [malo]);
await ok('Registra bloquear y desbloquear con el motivo', () => audit(), (a) => a.length === 2 && a[0].action === 'bloquear' && a[0].details.motivo === 'Insultos' && a[1].action === 'desbloquear' && a[0].target_label === 'Mario Malo' ? null : JSON.stringify(a));
await as(db, admin, `select admin_set_user_role($1, 'volunteer', 'Ayuda mucho')`, [vecina]);
await ok('Registra el cambio de rol (de → a)', () => audit(), (a) => a.some((x) => x.action === 'cambiar_rol' && x.details.de === 'citizen' && x.details.a === 'volunteer') ? null : JSON.stringify(a));
await as(db, ong, `select toggle_report_volunteer($1)`, [R]);
// Flujo nuevo: la institución solo puede resolver un reporte ya aprobado.
await as(db, inst, `insert into report_evidence (report_id, path, mime_type, size_bytes) values ($1, $1 || '/evidencia/e.webp', 'image/webp', 100)`, [R]);
await as(db, inst, `select set_report_status($1, 'resuelto', 'Listo')`, [R]);
const before = (await audit()).length;
await ok('Lo que hace una institución NO se registra (solo administradores)', async () => (await audit()).length === before, (v) => v ? null : 'se registró');
await as(db, admin, `select set_report_status($1, 'rechazado', 'Duplicado')`, [RM]);
await ok('Registra el rechazo de un reporte por el administrador', () => audit(), (a) => a.some((x) => x.action === 'estado_reporte' && x.details.a === 'rechazado' && x.details.nota === 'Duplicado' && x.target_label === 'Reporte del usuario malo') ? null : JSON.stringify(a));
const C = (await as(db, vecina, `select add_report_comment($1, 'Comentario que se va a moderar', null) id`, [R])).rows[0].id;
await as(db, admin, `select delete_report_comment($1)`, [C]);
await ok('Registra el comentario eliminado por moderación', () => audit(), (a) => a.some((x) => x.action === 'eliminar_comentario' && x.target_label.startsWith('Comentario que')) ? null : JSON.stringify(a));
const C2 = (await as(db, vecina, `select add_report_comment($1, 'Lo borro yo misma', null) id`, [R])).rows[0].id;
const b2 = (await audit()).length;
await as(db, vecina, `select delete_report_comment($1)`, [C2]);
await ok('Si la persona borra su propio comentario, NO se registra', async () => (await audit()).length === b2, (v) => v ? null : 'se registró');
const RF = await nuevo(malo, 'Reporte denunciado tres veces');
for (const who of [vecina, volun, ong]) await as(db, who, `select flag_content('report', $1, 'spam', null)`, [RF]);
await as(db, admin, `select resolve_flags('report', $1, true, 'Spam')`, [RF]);
await ok('Resolver 3 denuncias deja UN registro (con el número de denuncias)', () => audit(), (a) => { const r = a.filter((x) => x.action === 'resolver_denuncias'); return r.length === 1 && r[0].details.denuncias === 3 && r[0].details.resultado === 'retirado' ? null : JSON.stringify(r); });
const E = (await as(db, ong, `insert into community_events (title, description, starts_at, ends_at, location_name) values ('Jornada de prueba', 'Descripcion de prueba', now() + interval '2 days', now() + interval '2 days 2 hours', 'Lugar') returning id`)).rows[0].id;
await as(db, vecina, `select flag_content('event', $1, 'falso', null)`, [E]);
await as(db, admin, `select resolve_flags('event', $1, true, 'Falsa')`, [E]);
await ok('Registra la jornada cancelada por moderación', () => audit(), (a) => a.some((x) => x.action === 'cancelar_jornada' && x.target_label === 'Jornada de prueba') ? null : JSON.stringify(a));
const pide = (await db.query(`insert into auth.users (email, raw_user_meta_data) values ('pide@x.do', '{"full_name":"Pide ONG","requested_role":"organization"}') returning id`)).rows[0].id;
await as(db, pide, `insert into verification_requests (requested_role, organization_name, organization_type, contact_name, contact_phone, coverage_area, document_paths) values ('organization','Club Verde','ong','Pepe','809-555-1234','SD', array[$1 || '/d.pdf'])`, [pide]);
const VR = (await one(`select id from verification_requests where user_id=$1`, [pide])).id;
await ok('Al llegar una solicitud, el administrador recibe un aviso con enlace a Verificaciones', () => one(`select title, body, link, kind from notifications where user_id=$1 and kind='verificacion' order by created_at desc limit 1`, [admin]), (n) => n && n.title === 'Nueva solicitud de verificación' && n.body.includes('Club Verde') && n.body.includes('organización') && n.link === '/admin/verificaciones' ? null : JSON.stringify(n));
await ok('Quien pide la verificación no recibe el aviso de administración', () => one(`select count(*)::int c from notifications where user_id=$1 and title='Nueva solicitud de verificación'`, [pide]), (r) => r.c === 0 ? null : JSON.stringify(r));
await fails('Nadie llama la función interna del aviso', () => as(db, pide, `select notify_admins_verification_request()`), 'permission denied|trigger');
await as(db, admin, `select review_verification_request($1, false, 'Documento ilegible')`, [VR]);
await ok('Registra la revisión de una verificación', () => audit(), (a) => a.some((x) => x.action === 'revisar_verificacion' && x.target_label === 'Club Verde' && x.details.resultado === 'rejected') ? null : JSON.stringify(a));
await ok('El voluntariado se activa sin crear una revisión administrativa', async () => { await as(db, malo, `select activate_volunteer_role()`); return [await one(`select role, verification_status from profiles where id=$1`, [malo]), await audit()]; }, ([p, a]) => p.role === 'volunteer' && p.verification_status === 'not_required' && !a.some((x) => x.action === 'revisar_voluntario') ? null : JSON.stringify([p, a]));
await fails('Nadie lee la tabla de auditoría directamente (ni el admin)', () => as(db, admin, `select * from admin_audit_log`), 'permission denied');
await fails('Nadie la modifica', () => as(db, admin, `delete from admin_audit_log`), 'permission denied');
await fails('Nadie la falsifica', () => as(db, admin, `insert into admin_audit_log (action, target_type) values ('bloquear', 'usuario')`), 'permission denied');
await fails('Nadie llama la función interna de registro', () => as(db, admin, `select log_admin_action('bloquear', 'usuario', null, 'x', '{}')`), 'permission denied');
await fails('Un no-administrador NO ve la auditoría', () => as(db, vecina, `select * from admin_audit_entries(null, null, 10, 0)`), 'administrador');
await ok('El administrador la consulta con total, filtros y orden', () => as(db, admin, `select * from admin_audit_entries('bloquear', null, 10, 0)`), (r) => r.rows.length === 1 && Number(r.rows[0].total_count) === 1 && r.rows[0].actor_name === 'Ana Admin' ? null : JSON.stringify(r.rows));
await ok('…y por persona afectada', () => as(db, admin, `select * from admin_audit_entries(null, $1, 50, 0)`, [malo]), (r) => r.rows.length >= 2 && r.rows.every((x) => x.target_id === malo) ? null : JSON.stringify(r.rows.length));

// ================================================================ Listas y ficha
sec('Usuarios: lista paginada y ficha');
await fails('Un no-administrador NO lista usuarios', () => as(db, vecina, `select * from admin_users_page(null, null, null, 'recientes', 25, 0)`), 'administrador');
await ok('Lista con correo, total y paginación', () => as(db, admin, `select * from admin_users_page(null, null, null, 'recientes', 3, 0)`), (r) => r.rows.length === 3 && Number(r.rows[0].total_count) >= 8 && r.rows.every((x) => x.email) ? null : JSON.stringify(r.rows.length));
await ok('La segunda página trae otras personas', async () => { const a = await as(db, admin, `select id from admin_users_page(null, null, null, 'recientes', 3, 0)`); const b = await as(db, admin, `select id from admin_users_page(null, null, null, 'recientes', 3, 3)`); return a.rows.every((x) => !b.rows.some((y) => y.id === x.id)); }, (v) => v ? null : 'repite');
await ok('Busca por correo', () => as(db, admin, `select full_name from admin_users_page('berta.vecina', null, null, 'recientes', 25, 0)`), (r) => r.rows.length === 1 && r.rows[0].full_name === 'Berta Vecina' ? null : JSON.stringify(r.rows));
// 3 administradores: los dos de esta prueba y el que aprueba reportes (harness).
await ok('Filtra por rol', () => as(db, admin, `select role from admin_users_page(null, 'administrator', null, 'recientes', 25, 0)`), (r) => r.rows.length === 3 && r.rows.every((x) => x.role === 'administrator') ? null : JSON.stringify(r.rows));
await as(db, admin, `select admin_set_user_block($1, true, 'Spam')`, [malo]);
await ok('Filtra bloqueados', () => as(db, admin, `select full_name from admin_users_page(null, null, 'bloqueados', 'recientes', 25, 0)`), (r) => r.rows.length === 1 && r.rows[0].full_name === 'Mario Malo' ? null : JSON.stringify(r.rows));
await ok('Ordena por reportes (y cuenta sus reportes)', () => as(db, admin, `select full_name, reports_count from admin_users_page(null, null, null, 'reportes', 25, 0)`), (r) => r.rows[0].full_name === 'Mario Malo' && r.rows[0].reports_count === 2 ? null : JSON.stringify(r.rows.slice(0, 2)));
await ok('Muestra el último inicio de sesión', () => as(db, admin, `select last_sign_in_at from admin_users_page('berta', null, null, 'recientes', 25, 0)`), (r) => r.rows[0].last_sign_in_at ? null : 'null');
await fails('Filtro no válido se rechaza', () => as(db, admin, `select * from admin_users_page(null, null, 'raros', 'recientes', 25, 0)`), 'no v');
await ok('Ficha completa con estadísticas y reportes recientes', () => as(db, admin, `select admin_user_detail($1) d`, [malo]), (r) => { const d = r.rows[0].d; return d.email === 'mario.malo@test.do' && d.is_blocked && d.stats.reports === 2 && d.stats.rejected === 2 && d.stats.flags_received === 3 && d.recent_reports.length === 2 ? null : JSON.stringify(d.stats); });
await fails('Un no-administrador NO ve fichas', () => as(db, vecina, `select admin_user_detail($1)`, [malo]), 'administrador');
await fails('Ficha de una cuenta inexistente', () => as(db, admin, `select admin_user_detail(gen_random_uuid())`), 'no existe');

sec('Reportes: lista del administrador');
const RA = await nuevo(vecina, 'Reporte anonimo de Berta', true);
await ok('Muestra al autor REAL de un reporte anónimo (solo al administrador)', () => as(db, admin, `select author_name, author_email, is_anonymous from admin_reports_page('anonimo', null, null, null, false, 25, 0)`), (r) => r.rows[0]?.author_name === 'Berta Vecina' && r.rows[0].is_anonymous ? null : JSON.stringify(r.rows));
await fails('Un no-administrador NO puede usarla', () => as(db, vecina, `select * from admin_reports_page(null, null, null, null, false, 25, 0)`), 'administrador');
await ok('Filtra por estado con total', () => as(db, admin, `select status, total_count from admin_reports_page(null, 'rechazado', null, null, false, 25, 0)`), (r) => r.rows.length === 2 && r.rows.every((x) => x.status === 'rechazado') && Number(r.rows[0].total_count) === 2 ? null : JSON.stringify(r.rows));
const RF2 = await nuevo(vecina, 'Reporte con denuncia pendiente');
await as(db, volun, `select flag_content('report', $1, 'falso', null)`, [RF2]);
await ok('"Solo con denuncias" muestra únicamente los denunciados', () => as(db, admin, `select title, pending_flags from admin_reports_page(null, null, null, null, true, 25, 0)`), (r) => r.rows.length === 1 && r.rows[0].pending_flags === 1 ? null : JSON.stringify(r.rows));
await ok('Para exportar trae todos de una vez (hasta 5000)', () => as(db, admin, `select count(*)::int n from admin_reports_page(null, null, null, null, false, 5000, 0)`), (r) => r.rows[0].n === Number(1 + 0) + 4 || r.rows[0].n >= 5 ? null : r.rows[0].n);

// ================================================================ RF-40 / RF-43 resumen
sec('RF-40 / RF-43 · Resumen de la consola');
await fails('Un no-administrador NO ve el resumen', () => as(db, vecina, `select admin_dashboard()`), 'administrador');
const dash = await ok('El administrador obtiene el resumen completo', () => as(db, admin, `select admin_dashboard() d`), (r) => { const d = r.rows[0].d; return d.users && d.reports && d.queues && !('volunteers' in d.queues) && d.community && Array.isArray(d.sla) && Array.isArray(d.recent_audit) ? null : JSON.stringify(d.queues); });
const D = dash.rows[0].d;
const real = await one(`select (select count(*) from profiles)::int u, (select count(*) from reports)::int r, (select count(*) from reports where status='rechazado')::int rech, (select count(*) from profiles where is_blocked)::int b`);
await ok('Las cifras coinciden con la base de datos', async () => [D, real], ([d, x]) => d.users.total === x.u && d.reports.total === x.r && d.reports.by_status.rechazado === x.rech && d.users.blocked === x.b ? null : JSON.stringify({ d: [d.users.total, d.reports.total, d.reports.by_status, d.users.blocked], x }));
await ok('Serie diaria de 30 días con creados y resueltos', async () => D.reports.daily, (s) => s.length === 30 && s.reduce((a, x) => a + x.created, 0) === real.r && s.reduce((a, x) => a + x.resolved, 0) === 1 ? null : JSON.stringify(s.slice(-2)));
await ok('Por categoría y top de provincias', async () => [D.reports.by_category, D.reports.top_provinces], ([c, p]) => c[0].category === 'baches' && p[0].province === 'Distrito Nacional' && p[0].resolved === 1 ? null : JSON.stringify([c, p]));
await ok('Colas pendientes sin revisión de voluntariado', async () => D.queues, (q) => q.flags === 1 && !('volunteers' in q) ? null : JSON.stringify(q));
await ok('SLA de la institución: tiempo a primera respuesta y a resolución', async () => D.sla, (s) => s.length === 1 && s[0].institution === 'Ayuntamiento DN' && s[0].resolved === 1 && s[0].first_response_hours >= 0 && s[0].resolution_hours >= 0 ? null : JSON.stringify(s));
await ok('Tiempo medio de resolución calculado', async () => D.reports.avg_resolution_hours, (h) => h !== null && Number(h) >= 0 ? null : String(h));
await ok('Voluntarios activos (30 días)', async () => D.users.active_volunteers_30d, (n) => n >= 1 ? null : String(n));
await ok('Actividad reciente de la auditoría incluida', async () => D.recent_audit, (a) => a.length > 0 && a[0].action ? null : 'vacía');

// ================================================================ prueba aleatoria
sec('Prueba aleatoria: 100 rondas de bloqueos y escrituras');
let seed = 4242;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const people = [malo, vecina, volun, ong, inst];
const blocked = new Set((await db.query(`select id from profiles where is_blocked`)).rows.map((x) => x.id));
const pool = [R, RA, RF2];
const unexpected = [];
let actions = 0;
let adminActions = 0;
const auditStart = Number((await one(`select count(*) n from admin_audit_log where action in ('bloquear', 'desbloquear')`)).n);
for (let round = 1; round <= 100; round++) {
  for (let step = 0; step < 12; step++) {
    actions++;
    const who = pick(people);
    const action = Math.floor(rnd() * 7);
    if (action === 0) {
      const target = pick(people);
      const block = !blocked.has(target);
      try { await as(db, admin, `select admin_set_user_block($1, $2, 'Prueba')`, [target, block]); adminActions++; block ? blocked.add(target) : blocked.delete(target); }
      catch (e) { unexpected.push(`bloqueo: ${e.message}`); }
      continue;
    }
    const write = [
      () => nuevo(who, `Reporte aleatorio ${round}-${step}`).then((id) => pool.push(id)),
      () => as(db, who, `select add_report_comment($1, 'Comentario aleatorio', null)`, [pick(pool)]),
      () => as(db, who, `select toggle_report_support($1)`, [pick(pool)]),
      () => as(db, who, `select flag_content('report', $1, 'spam', null)`, [pick(pool)]),
      () => as(db, who, `update profiles set bio='Bio ${round}' where id=$1`, [who]),
      () => as(db, who, `select toggle_report_volunteer($1)`, [pick(pool)]),
    ][action - 1];
    try {
      await write();
      if (blocked.has(who)) unexpected.push(`ronda ${round}: un usuario BLOQUEADO logró escribir (acción ${action})`);
    } catch (e) {
      if (!blocked.has(who) && /bloqueada/.test(e.message)) unexpected.push(`ronda ${round}: usuario NO bloqueado recibió "bloqueada"`);
      if (!/bloqueada|propio|Ya denunciaste|límite|muy r|voluntario|cerrado|lenguaje/.test(e.message)) unexpected.push(`ronda ${round}: ${e.message}`);
    }
  }
  const state = await db.query(`select id from profiles where is_blocked`);
  const dbBlocked = new Set(state.rows.map((x) => x.id));
  if ([...blocked].some((id) => !dbBlocked.has(id)) || [...dbBlocked].some((id) => !blocked.has(id))) unexpected.push(`ronda ${round}: el estado de bloqueo no coincide`);
  const bans = await one(`select count(*)::int n from auth.users u join profiles p on p.id = u.id where (u.banned_until is not null) <> p.is_blocked`);
  if (bans.n) unexpected.push(`ronda ${round}: banned_until no coincide con el bloqueo (${bans.n})`);
}
const auditEnd = Number((await one(`select count(*) n from admin_audit_log where action in ('bloquear', 'desbloquear')`)).n);
if (auditEnd - auditStart !== adminActions) unexpected.push(`auditoría: ${auditEnd - auditStart} registros para ${adminActions} bloqueos/desbloqueos`);
results.push({ section, desc: `100 rondas, ${actions} acciones (${adminActions} bloqueos/desbloqueos): ningún bloqueado escribió, estados y auditoría coherentes`, pass: unexpected.length === 0, info: [...new Set(unexpected)].slice(0, 6).join(' | ') });

let current = '';
let failed = 0;
for (const r of results) {
  if (r.section !== current) { current = r.section; console.log(`\n### ${current}`); }
  if (!r.pass) failed++;
  console.log(`${r.pass ? '  OK ' : '  XX '} ${r.desc}${r.pass ? '' : `  →  ${r.info}`}`);
}
console.log(`\nTOTAL CONSOLA: ${results.length} casos · ${results.length - failed} bien · ${failed} con problema`);
