// Módulo 5: pruebas de cada flujo (RF-32 a RF-38) y prueba aleatoria de 100 rondas con invariantes.
import { as, boot, makeUser, publish, stepTo } from './harness.mjs';

const db = await boot();
const results = [];
let section = '';
const sec = (name) => { section = name; };
async function ok(desc, fn, check) {
  try {
    const value = await fn();
    if (check) {
      const problem = await check(value);
      if (problem) return results.push({ section, desc, pass: false, info: problem });
    }
    results.push({ section, desc, pass: true });
    return value;
  } catch (e) {
    results.push({ section, desc, pass: false, info: `error inesperado: ${e.message}` });
  }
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
const points = async (user, action) => (await one(`select coalesce(sum(points),0)::int n from point_events where user_id=$1 ${action ? 'and action=$2' : ''}`, action ? [user, action] : [user])).n;
const notes = async (user) => (await db.query(`select kind, title, body, link from notifications where user_id=$1 order by id`, [user])).rows;
const nuevoSinAprobar = (who, title = 'Hoyo en la calle principal', anon = false, province = 'Distrito Nacional') => as(db, who,
  `insert into reports (title, description, category, latitude, longitude, province, municipality, sector, is_anonymous) values ($1, 'Un hoyo muy grande frente a la escuela', 'baches', 18.48, -69.93, $2, 'Distrito Nacional', 'Gazcue', $3) returning id`, [title, province, anon]).then((r) => r.rows[0].id);
// Flujo de aprobación: el reporte nace "En revisión" y la administración lo publica.
const nuevo = (...args) => nuevoSinAprobar(...args).then(async (res) => { await publish(db, typeof res === 'string' ? res : res.rows[0].id); return res; });

const admin = await makeUser(db, 'Ana Admin', { role: 'administrator' });
const autor = await makeUser(db, 'Carlos Autor', { province: 'Distrito Nacional' });
const vecina = await makeUser(db, 'Berta Vecina', { province: 'Distrito Nacional' });
const otra = await makeUser(db, 'Diana Otra', { province: 'Santiago' });
const volun = await makeUser(db, 'Victor Voluntario', { role: 'volunteer', province: 'Distrito Nacional' });
const ong = await makeUser(db, 'Fundacion Limpia', { role: 'organization', province: 'Distrito Nacional' });
const inst = await makeUser(db, 'Ayuntamiento DN', { role: 'institution', province: 'Distrito Nacional' });

// ================================================================ RF-33 filtro
sec('RF-33 · Filtro de lenguaje ofensivo');
const R = await nuevo(autor);
const comentar = (who, text, report = R) => as(db, who, `select add_report_comment($1, $2, null) id`, [report, text]);
await fails('Bloquea "mierda" en un comentario', () => comentar(vecina, 'Esto es una mierda'), 'lenguaje ofensivo');
await fails('Bloquea mayúsculas: "COÑO"', () => comentar(vecina, 'COÑO, otra vez sin luz'), 'lenguaje ofensivo');
await fails('Bloquea trucos con números: "put4"', () => comentar(vecina, 'que put4 vaina'), 'lenguaje ofensivo');
await fails('Bloquea letras repetidas: "mieeeerda"', () => comentar(vecina, 'mieeeerda de calle'), 'lenguaje ofensivo');
await fails('Bloquea frases: "hijo de puta"', () => comentar(vecina, 'el hijo de puta que tiró eso'), 'lenguaje ofensivo');
await fails('Bloquea abreviaturas: "mmg"', () => comentar(vecina, 'ese mmg no hace nada'), 'lenguaje ofensivo');
await ok('Permite "perra callejera" (uso normal)', () => comentar(vecina, 'Hay una perra callejera con cachorros'));
await ok('Permite "cálculo" y "ridículo" (contienen "culo" dentro)', () => comentar(vecina, 'El cálculo del presupuesto es ridículo'));
await ok('Permite "computadora", "disputa" y "laptop HP"', () => comentar(volun, 'Se dañó la computadora HP en la disputa'));
await ok('Permite números y direcciones: "calle 5 #10"', () => comentar(ong, 'Calle 5 #10, esquina 4'));
await fails('Bloquea groserías en el título del reporte', () => nuevo(vecina, 'Carajo, otra vez este hoyo'), 'lenguaje ofensivo');
// Se edita uno que aún espera aprobación (uno publicado ya no se puede editar).
await fails('Bloquea groserías al editar el reporte', async () => as(db, autor, `select update_own_report($1, 'Hoyo en la calle', 'Esa verga de hoyo', 'baches', null, null, null)`, [await nuevoSinAprobar(autor, 'Reporte para editar')]), 'lenguaje ofensivo');
const C1 = (await comentar(vecina, 'Comentario normal')).rows[0].id;
await fails('Bloquea groserías al editar un comentario', () => as(db, vecina, `select edit_report_comment($1, 'pendejo')`, [C1]), 'lenguaje ofensivo');
await fails('Bloquea groserías en la biografía', () => as(db, vecina, `update profiles set bio='soy un cabron' where id=$1`, [vecina]), 'lenguaje ofensivo');
await fails('Bloquea groserías en el nombre del perfil', () => as(db, vecina, `update profiles set full_name='Pendeja Total' where id=$1`, [vecina]), 'lenguaje ofensivo');
await ok('El registro NO falla por el nombre que trae Google', () => db.query(`insert into auth.users (email, raw_user_meta_data) values ('g@x.do', '{"full_name":"Pinga Perez"}') returning id`));
await fails('Bloquea groserías en una jornada', () => as(db, ong, `insert into community_events (title, description, starts_at, ends_at, location_name) values ('Limpieza de la cañada', 'Vengan carajo', now() + interval '1 day', now() + interval '1 day 2 hours', 'Play')`), 'lenguaje ofensivo');
await fails('Bloquea groserías al pedir insumos', () => as(db, ong, `insert into resource_requests (report_id, item, quantity, unit) values ($1, 'Mierda de cemento', 1, 'sacos')`, [R]), 'lenguaje ofensivo');
await ok('find_offensive_term sirve para revisar antes de enviar', () => as(db, vecina, `select find_offensive_term('que pendejada') t, find_offensive_term('todo bien') n`), (r) => r.rows[0].t === null && r.rows[0].n === null ? null : JSON.stringify(r.rows[0]));
await ok('…y detecta la palabra exacta', () => as(db, vecina, `select find_offensive_term('ese pendejo') t`), (r) => r.rows[0].t === 'pendejo' ? null : r.rows[0].t);
await fails('Sin sesión no se puede usar el revisor', () => as(db, null, `select find_offensive_term('x')`), 'permission denied');

// ================================================================ RF-36 notificaciones
sec('RF-36 · Centro de notificaciones');
// Flujo nuevo: la institución cambia el estado al resolver un reporte ya aprobado (se usa uno aparte para no cerrar R).
const RN = await nuevo(autor, 'Farola apagada en la esquina');
await as(db, vecina, `select toggle_report_support($1)`, [RN]);
await as(db, volun, `select toggle_report_volunteer($1)`, [RN]);
await as(db, inst, `insert into report_evidence (report_id, path, mime_type, size_bytes) values ($1, $1 || '/evidencia/n.webp', 'image/webp', 100)`, [RN]);
await db.query(`delete from notifications`);
await stepTo(db, inst, RN, 'resuelto', 'Brigada asignada');
await ok('El autor recibe aviso del cambio de estado (con la nota)', () => notes(autor), (n) => n.some((x) => x.kind === 'estado' && /resuelto/i.test(x.title) && x.body.includes('Brigada asignada') && x.link === `/reporte/${RN}`) ? null : JSON.stringify(n));
await ok('Quien apoyó recibe "Un reporte que sigues…"', () => notes(vecina), (n) => n.some((x) => x.title.startsWith('Un reporte que sigues')) ? null : JSON.stringify(n));
await ok('Quien se sumó también recibe el aviso', () => notes(volun), (n) => n.some((x) => x.title.startsWith('Un reporte que sigues')) ? null : JSON.stringify(n));
await ok('La institución que hizo el cambio NO se avisa a sí misma', () => notes(inst), (n) => n.length === 0 ? null : JSON.stringify(n));
await db.query(`delete from notifications`);
await as(db, ong, `select add_report_comment($1, 'Vamos el sábado', null)`, [R]);
await ok('Comentario nuevo → aviso al autor con el nombre de quien comentó', () => notes(autor), (n) => n.some((x) => x.kind === 'comentario' && x.title === 'Fundacion Limpia comentó en tu reporte') ? null : JSON.stringify(n));
await as(db, autor, `select add_report_comment($1, 'Gracias por avisar', null)`, [R]);
await ok('El autor que comenta en su propio reporte NO se avisa', () => notes(autor), (n) => n.filter((x) => x.kind === 'comentario').length === 1 ? null : JSON.stringify(n));
await as(db, volun, `select add_report_comment($1, 'Yo llevo palas', $2)`, [R, C1]);
await ok('Respuesta → aviso a quien escribió el comentario original', () => notes(vecina), (n) => n.some((x) => x.kind === 'respuesta' && x.title === 'Victor Voluntario respondió tu comentario') ? null : JSON.stringify(n));
const RA = await nuevo(autor, 'Basura en el solar baldio', true);
const CA = (await comentar(vecina, 'Esto huele mal', RA)).rows[0].id;
await as(db, autor, `select add_report_comment($1, 'Ya lo reporté a la alcaldía', $2)`, [RA, CA]);
await ok('Si responde el autor de un reporte ANÓNIMO, el aviso NO dice su nombre', () => notes(vecina), (n) => { const x = n.find((y) => y.kind === 'respuesta' && y.link === `/reporte/${RA}`); return x && x.title.startsWith('El autor del reporte') && !JSON.stringify(n).includes('Carlos Autor') ? null : JSON.stringify(n); });
await db.query(`delete from notifications`);
await as(db, ong, `select toggle_report_volunteer($1)`, [R]);
await ok('Alguien se suma → aviso al autor', () => notes(autor), (n) => n.some((x) => x.kind === 'voluntario' && x.title.includes('Fundacion Limpia se sumó')) ? null : JSON.stringify(n));
const E = (await as(db, ong, `insert into community_events (title, description, starts_at, ends_at, location_name, province, capacity) values ('Limpieza de la calle', 'Traer guantes y agua', now() + interval '2 days', now() + interval '2 days 3 hours', 'Play', 'Distrito Nacional', 10) returning id`)).rows[0].id;
await as(db, ong, `insert into event_reports (event_id, report_id) values ($1, $2)`, [E, R]);
await ok('Jornada para tu reporte → aviso al autor con fecha y enlace', () => notes(autor), (n) => n.some((x) => x.kind === 'jornada' && x.link === `/jornadas/${E}` && /\d{2}\/\d{2}\/\d{4}/.test(x.body)) ? null : JSON.stringify(n));
await as(db, volun, `select toggle_event_registration($1)`, [E]);
await as(db, ong, `update community_events set status='cancelado' where id=$1`, [E]);
await ok('Jornada cancelada → aviso a los inscritos', () => notes(volun), (n) => n.some((x) => x.kind === 'jornada_cancelada') ? null : JSON.stringify(n));
const pide = (await db.query(`insert into auth.users (email, raw_user_meta_data) values ('pide@x.do', '{"full_name":"Pide ONG","requested_role":"organization"}') returning id`)).rows[0].id;
await as(db, pide, `insert into verification_requests (requested_role, organization_name, organization_type, contact_name, contact_phone, coverage_area, document_paths) values ('organization','Pide ONG','ong','Pepe','809-555-1234','SD', array[$1 || '/d.pdf'])`, [pide]);
const VR = (await one(`select id from verification_requests where user_id=$1`, [pide])).id;
await as(db, admin, `select review_verification_request($1, true, null)`, [VR]);
await ok('Verificación aprobada → UN solo aviso (sin duplicar con el cambio de rol)', () => notes(pide), (n) => n.length === 1 && n[0].kind === 'verificacion' ? null : JSON.stringify(n));
await ok('Activar voluntariado → rol inmediato sin solicitud de revisión', async () => { await as(db, vecina, `select activate_volunteer_role()`); return one(`select role, verification_status from profiles where id=$1`, [vecina]); }, (p) => p.role === 'volunteer' && p.verification_status === 'not_required' ? null : JSON.stringify(p));
await fails('La revisión administrativa de voluntariado fue retirada', () => as(db, admin, `select review_volunteer_request($1, false, 'x')`, [vecina]), 'does not exist');
await as(db, admin, `select admin_set_user_role($1, 'volunteer', null)`, [otra]);
await ok('Cambio de rol por el administrador → aviso', () => notes(otra), (n) => n.some((x) => x.title === 'Tu cuenta ahora es: Voluntario') ? null : JSON.stringify(n));
await ok('Cada quien lee SOLO sus notificaciones', () => as(db, vecina, `select user_id from notifications`), (r) => r.rows.length > 0 && r.rows.every((x) => x.user_id === vecina) ? null : 've ajenas');
await fails('Sin sesión no se leen notificaciones', () => as(db, null, `select * from notifications`), 'permission denied');
const N1 = (await one(`select id from notifications where user_id=$1 limit 1`, [vecina])).id;
await ok('Marco una como leída', () => as(db, vecina, `update notifications set read_at=now() where id=$1 returning id`, [N1]), (r) => r.rows.length === 1 ? null : '0');
await fails('NO puedo marcar las de otro (0 filas)', () => as(db, autor, `update notifications set read_at=now() where id=$1`, [N1]), 'ROWS0');
await fails('NO puedo cambiar el texto de una notificación', () => as(db, vecina, `update notifications set title='hack' where id=$1`, [N1]), 'permission denied');
await fails('NO puedo crear notificaciones falsas', () => as(db, vecina, `insert into notifications (user_id, kind, title) values ($1, 'rol', 'Eres admin')`, [autor]), 'permission denied');
await fails('NO puedo usar la función interna para notificar', () => as(db, vecina, `select notify_user($1, 'rol', 'x', null, null)`, [autor]), 'permission denied');
await ok('"Marcar todas como leídas" devuelve cuántas cambió', () => as(db, autor, `select mark_all_notifications_read() n`), (r) => r.rows[0].n > 0 ? null : '0');
await ok('…y ya no quedan sin leer', () => as(db, autor, `select count(*)::int n from notifications where read_at is null`), (r) => r.rows[0].n === 0 ? null : r.rows[0].n);
await ok('Borro una notificación mía', () => as(db, vecina, `delete from notifications where id=$1 returning id`, [N1]), (r) => r.rows.length === 1 ? null : '0');
await ok('Todos los enlaces de las notificaciones son rutas internas válidas', () => one(`select count(*)::int n from notifications where link is not null and link !~ '^/(reporte|jornadas|perfil|admin)'`), (r) => r.n === 0 ? null : `${r.n} raros`);
await ok('Las notificaciones están en la publicación de Realtime', () => one(`select count(*)::int n from pg_publication_tables where pubname='supabase_realtime' and tablename='notifications'`), (r) => r.n === 1 ? null : 'no');

// ================================================================ RF-37 puntos
sec('RF-37 · Puntos, niveles y medallas');
const P = await makeUser(db, 'Paula Puntos', { province: 'Distrito Nacional' });
const RP = await nuevo(P, 'Poste caido en la avenida');
await ok('Crear un reporte da 10 puntos', () => points(P), (n) => n === 10 ? null : n);
await ok('…y la medalla "Primer reporte" con su aviso', async () => [await one(`select count(*)::int n from user_badges where user_id=$1 and badge='primer_reporte'`, [P]), await notes(P)], ([b, n]) => b.n === 1 && n.some((x) => x.kind === 'medalla' && x.title.includes('Primer reporte')) ? null : JSON.stringify([b, n]));
await as(db, P, `select toggle_report_support($1)`, [R]);
await ok('Apoyar da 1 punto', () => points(P, 'apoyo'), (n) => n === 1 ? null : n);
for (let i = 0; i < 6; i++) await as(db, P, `select toggle_report_support($1)`, [R]);
await ok('Apoyar y quitar 6 veces NO acumula (sigue en 1)', () => points(P, 'apoyo'), (n) => n === 1 ? null : n);
await as(db, P, `select toggle_report_support($1)`, [R]);
await ok('Quitar el apoyo quita el punto', () => points(P, 'apoyo'), (n) => n === 0 ? null : n);
for (let i = 0; i < 3; i++) await comentar(P, `Comentario número ${i}`);
await ok('Comentar 3 veces en el mismo reporte da 2 puntos (una sola vez)', () => points(P, 'comentario'), (n) => n === 2 ? null : n);
await db.query(`update profiles set role='volunteer' where id=$1`, [P]);
await as(db, P, `select toggle_report_volunteer($1)`, [R]);
await ok('Sumarse como voluntario da 5', () => points(P, 'voluntariado'), (n) => n === 5 ? null : n);
await as(db, P, `select toggle_report_volunteer($1)`, [R]);
await ok('Retirarse quita los 5', () => points(P, 'voluntariado'), (n) => n === 0 ? null : n);
await as(db, admin, `select set_report_status($1, 'rechazado', 'Duplicado')`, [RP]);
await ok('Si su reporte es rechazado, pierde los 10 (contra reportes falsos)', () => points(P, 'reporte'), (n) => n === 0 ? null : n);
await as(db, admin, `select set_report_status($1, 'en_revision', 'Error')`, [RP]);
await ok('Si se restaura, los recupera', () => points(P, 'reporte'), (n) => n === 10 ? null : n);
await as(db, inst, `insert into report_evidence (report_id, path, mime_type, size_bytes) values ($1, $1 || '/evidencia/e.webp', 'image/webp', 100)`, [RP]);
await stepTo(db, inst, RP, 'resuelto', 'Arreglado');
await ok('Reporte resuelto: +20 al autor', () => points(P, 'reporte_resuelto'), (n) => n === 20 ? null : n);
// 30 = 15 por este reporte + 15 por el de la sección de notificaciones, que también resolvió.
await ok('…y +15 a la institución que lo resolvió', () => points(inst, 'solucion'), (n) => n === 30 ? null : n);
await ok('…y la medalla "Problema resuelto"', () => one(`select count(*)::int n from user_badges where user_id=$1 and badge='problema_resuelto'`, [P]), (r) => r.n === 1 ? null : 'no');
const E2 = (await as(db, ong, `insert into community_events (title, description, starts_at, ends_at, location_name, capacity) values ('Siembra de arboles', 'Traer agua y gorra', now() + interval '1 hour', now() + interval '4 hours', 'Parque', 10) returning id`)).rows[0].id;
await as(db, P, `select toggle_event_registration($1)`, [E2]);
await db.query(`update community_events set starts_at = now() - interval '10 minutes' where id=$1`, [E2]);
const code = (await as(db, ong, `select event_checkin_code($1, false) c`, [E2])).rows[0].c;
await as(db, P, `select check_in_event($1, $2)`, [E2, code]);
await ok('Asistir a una jornada (QR) da 25', () => points(P, 'asistencia'), (n) => n === 25 ? null : n);
await ok('…y 15 a quien la organizó', () => points(ong, 'jornada_organizada'), (n) => n === 15 ? null : n);
await as(db, P, `select check_in_event($1, $2)`, [E2, code]);
await ok('Escanear dos veces NO duplica', () => points(P, 'asistencia'), (n) => n === 25 ? null : n);
await as(db, ong, `select set_event_attendance($1, $2, false)`, [E2, P]);
await ok('Si quien organiza lo marca ausente, pierde los 25', () => points(P, 'asistencia'), (n) => n === 0 ? null : n);
await as(db, ong, `select set_event_attendance($1, $2, true)`, [E2, P]);
await ok('Mi progreso: total, nivel, acciones y medallas', () => as(db, P, `select my_progress() p`), (r) => { const p = r.rows[0].p; return p.points === 57 && p.level_name === 'Colaborador' && p.next_level_points === 150 && p.badges.length >= 3 && p.actions.reporte === 1 ? null : JSON.stringify(p); });
await fails('Sin sesión no hay "mi progreso"', () => as(db, null, `select my_progress()`), 'permission denied');
await fails('Nadie lee la tabla de puntos directamente', () => as(db, P, `select * from point_events`), 'permission denied');
await fails('Nadie se regala puntos', () => as(db, P, `select award_points($1, 'reporte', 100, gen_random_uuid())`, [P]), 'permission denied');
const R10 = [];
for (let i = 0; i < 10; i++) R10.push(await nuevo(vecina, `Reporte numero ${i} de prueba`));
await ok('10 reportes → medalla "Reportero comunitario"', () => one(`select count(*)::int n from user_badges where user_id=$1 and badge='reportero'`, [vecina]), (r) => r.n === 1 ? null : 'no');
await ok('Niveles: 0 Vecino, 50 Colaborador, 150 Activista, 400 Líder, 1000 Héroe', () => as(db, null, `select (select name from level_info(0)) a, (select name from level_info(149)) b, (select name from level_info(150)) c, (select name from level_info(999)) d, (select name from level_info(5000)) e`), (r) => { const x = r.rows[0]; return x.a === 'Vecino' && x.b === 'Colaborador' && x.c === 'Activista' && x.d === 'Líder comunitario' && x.e === 'Héroe del barrio' ? null : JSON.stringify(x); });
// Flujo nuevo: el autor solo puede borrar mientras espera aprobación (todavía nadie lo puede apoyar).
const RD = await nuevoSinAprobar(otra, 'Reporte que se va a borrar');
const before = await points(otra, 'reporte');
await as(db, otra, `select delete_own_report($1)`, [RD]);
await ok('Eliminar un reporte quita sus puntos al autor', async () => [await points(otra, 'reporte'), before], ([a, b]) => a === b - 10 ? null : JSON.stringify([a, b]));
await fails('Un reporte ya publicado no lo puede borrar el autor', async () => { const id = await nuevo(otra, 'Reporte publicado que no se borra'); return as(db, otra, `select delete_own_report($1)`, [id]); }, 'Ya no puedes eliminar');

// ================================================================ RF-38 ranking
sec('RF-38 · Ranking');
await ok('El ranking de personas es público (sin sesión)', () => as(db, null, `select * from leaderboard('mes', 'personas', null, 50)`), (r) => r.rows.length > 0 ? null : 'vacío');
await ok('Personas: solo ciudadanos y voluntarios (sin ONG, instituciones ni admins)', () => as(db, null, `select role from leaderboard('todo', 'personas', null, 100)`), (r) => r.rows.every((x) => ['citizen', 'volunteer'].includes(x.role)) ? null : JSON.stringify(r.rows));
await ok('Organizaciones: solo ONG e instituciones', () => as(db, null, `select name, role from leaderboard('todo', 'organizaciones', null, 100)`), (r) => r.rows.length >= 2 && r.rows.every((x) => ['organization', 'institution'].includes(x.role)) ? null : JSON.stringify(r.rows));
await ok('Ordenado de mayor a menor con su posición', () => as(db, null, `select rank_position, points from leaderboard('todo', 'personas', null, 100)`), (r) => r.rows.every((x, i, a) => i === 0 || (a[i - 1].points >= x.points && a[i - 1].rank_position <= x.rank_position)) ? null : JSON.stringify(r.rows));
await ok('Filtra por provincia', () => as(db, null, `select province from leaderboard('todo', 'personas', 'Santiago', 100)`), (r) => r.rows.every((x) => x.province === 'Santiago') ? null : JSON.stringify(r.rows));
await ok('Marca "is_me" para quien lo consulta', () => as(db, P, `select is_me, name from leaderboard('todo', 'personas', null, 100)`), (r) => r.rows.some((x) => x.is_me && x.name === 'Paula Puntos') ? null : JSON.stringify(r.rows));
await as(db, P, `update profiles set show_in_ranking=false where id=$1`, [P]);
await ok('Quien desactiva "Aparecer en el ranking" no sale', () => as(db, null, `select name from leaderboard('todo', 'personas', null, 100)`), (r) => r.rows.every((x) => x.name !== 'Paula Puntos') ? null : 'sale');
await fails('Período no válido se rechaza', () => as(db, null, `select * from leaderboard('siglo', 'personas', null, 10)`), 'no v');
await ok('El máximo de filas está limitado a 100', () => as(db, null, `select count(*)::int n from leaderboard('todo', 'personas', null, 100000)`), (r) => r.rows[0].n <= 100 ? null : r.rows[0].n);
await ok('El ranking no expone correos ni ids', () => as(db, null, `select * from leaderboard('todo', 'personas', null, 5)`), (r) => r.fields.every((f) => !['email', 'id', 'user_id'].includes(f.name)) ? null : JSON.stringify(r.fields.map((f) => f.name)));

// ================================================================ RF-32 denuncias
sec('RF-32 · Denuncias y moderación');
await db.query(`delete from notifications`);
const RF = await nuevo(autor, 'Reporte sospechoso de spam');
await ok('Denunciar un reporte ajeno', () => as(db, vecina, `select flag_content('report', $1, 'spam', 'Es publicidad')`, [RF]));
await ok('Los administradores reciben UN aviso por la primera denuncia', () => notes(admin), (n) => n.filter((x) => x.kind === 'denuncia').length === 1 && n[0].link === '/admin/denuncias' ? null : JSON.stringify(n));
await as(db, volun, `select flag_content('report', $1, 'falso', null)`, [RF]);
await ok('Una segunda denuncia NO vuelve a avisar a los admins', () => notes(admin), (n) => n.filter((x) => x.kind === 'denuncia').length === 1 ? null : JSON.stringify(n));
await fails('No puedo denunciar mi propio contenido', () => as(db, autor, `select flag_content('report', $1, 'spam', null)`, [RF]), 'propio');
await fails('No puedo denunciar dos veces lo mismo', () => as(db, vecina, `select flag_content('report', $1, 'spam', null)`, [RF]), 'Ya denunciaste');
await fails('Sin sesión no se denuncia', () => as(db, null, `select flag_content('report', $1, 'spam', null)`, [RF]), 'permission denied');
await fails('Motivo no válido se rechaza', () => as(db, otra, `select flag_content('report', $1, 'meh', null)`, [RF]), 'check');
await fails('Contenido inexistente se rechaza', () => as(db, otra, `select flag_content('report', gen_random_uuid(), 'spam', null)`), 'no existe');
await fails('Tipo no válido se rechaza', () => as(db, otra, `select flag_content('perfil', $1, 'spam', null)`, [RF]), 'no v');
await fails('Groserías en el detalle de la denuncia se rechazan', () => as(db, otra, `select flag_content('report', $1, 'otro', 'este pendejo')`, [RF]), 'lenguaje ofensivo');
const CF = (await comentar(autor, 'Visiten mi tienda en la esquina, precios bajos')).rows[0].id;
await as(db, vecina, `select flag_content('comment', $1, 'spam', null)`, [CF]);
await as(db, volun, `select flag_content('comment', $1, 'spam', null)`, [CF]);
await ok('Con 2 denuncias el comentario sigue visible', () => as(db, null, `select body, is_hidden from public_report_comments where id=$1`, [CF]), (r) => r.rows[0].body && !r.rows[0].is_hidden ? null : JSON.stringify(r.rows[0]));
await as(db, ong, `select flag_content('comment', $1, 'spam', null)`, [CF]);
await ok('Con 3 denuncias de personas distintas se oculta hasta revisarlo', () => as(db, null, `select body, is_hidden from public_report_comments where id=$1`, [CF]), (r) => r.rows[0].body === null && r.rows[0].is_hidden ? null : JSON.stringify(r.rows[0]));
await fails('Un no-administrador NO ve la bandeja', () => as(db, vecina, `select * from admin_flag_queue('pendiente')`), 'administrador');
await ok('La bandeja agrupa por contenido con número, motivos y vista previa', () => as(db, admin, `select * from admin_flag_queue('pendiente')`), (r) => { const c = r.rows.find((x) => x.target_id === CF); const rep = r.rows.find((x) => x.target_id === RF); return c && c.flags === 3 && c.report_id === R && c.preview.includes('Visiten') && rep && rep.flags === 2 && rep.reasons.length === 2 ? null : JSON.stringify(r.rows); });
await fails('Atender sin motivo no se permite', () => as(db, admin, `select resolve_flags('comment', $1, true, null)`, [CF]), 'motivo');
await db.query(`delete from notifications`);
await ok('Atender: el comentario se retira y avisa a su autor', async () => { await as(db, admin, `select resolve_flags('comment', $1, true, 'Publicidad no permitida')`, [CF]); return [await one(`select deleted_at is not null d from report_comments where id=$1`, [CF]), await notes(autor)]; }, ([c, n]) => c.d && n.some((x) => x.kind === 'moderacion' && x.body === 'Publicidad no permitida') ? null : JSON.stringify([c, n]));
await ok('Atender un reporte: queda rechazado con la nota en el historial y avisa al autor', async () => { await as(db, admin, `select resolve_flags('report', $1, true, 'Spam')`, [RF]); return [await one(`select status from reports where id=$1`, [RF]), await one(`select note from report_status_history where report_id=$1 order by id desc limit 1`, [RF]), await notes(autor)]; }, ([r, h, n]) => r.status === 'rechazado' && h.note === 'Spam' && n.some((x) => x.title === 'Tu reporte fue rechazado') ? null : JSON.stringify([r, h, n]));
await ok('…y el autor pierde los puntos de ese reporte', async () => (await one(`select count(*)::int n from point_events where ref_id=$1 and action='reporte'`, [RF])).n, (n) => n === 0 ? null : n);
await fails('No se puede resolver dos veces', () => as(db, admin, `select resolve_flags('report', $1, false, null)`, [RF]), 'No hay denuncias pendientes');
const RG = await nuevo(autor, 'Reporte bueno denunciado por error');
await as(db, otra, `select flag_content('report', $1, 'falso', null)`, [RG]);
await ok('Descartar: el contenido queda intacto', async () => { await as(db, admin, `select resolve_flags('report', $1, false, null)`, [RG]); return [await one(`select status from reports where id=$1`, [RG]), await one(`select status from content_flags where target_id=$1`, [RG])]; }, ([r, f]) => r.status === 'en_proceso' && f.status === 'descartada' ? null : JSON.stringify([r, f]));
const E3 = (await as(db, ong, `insert into community_events (title, description, starts_at, ends_at, location_name) values ('Jornada sospechosa', 'Detalles por WhatsApp', now() + interval '3 days', now() + interval '3 days 2 hours', 'Lugar') returning id`)).rows[0].id;
await as(db, vecina, `select flag_content('event', $1, 'falso', null)`, [E3]);
await ok('Atender una jornada: se cancela y avisa a quien la organizó', async () => { await as(db, admin, `select resolve_flags('event', $1, true, 'Información falsa')`, [E3]); return [await one(`select status from community_events where id=$1`, [E3]), await notes(ong)]; }, ([e, n]) => e.status === 'cancelado' && n.some((x) => x.kind === 'moderacion') ? null : JSON.stringify([e, n]));
await fails('Nadie lee las denuncias directamente (protege a quien denuncia)', () => as(db, admin, `select * from content_flags`), 'permission denied');
await fails('Límite: máximo 20 denuncias por día', async () => { for (let i = 0; i < 21; i++) { const x = await nuevo(autor, `Reporte de prueba ${i}`); await as(db, otra, `select flag_content('report', $1, 'spam', null)`, [x]); } }, 'límite');

// ================================================================ RF-35 resumen semanal y preferencias
sec('RF-35 · Resumen semanal y preferencias');
await ok('El usuario cambia sus preferencias (ranking y resumen)', () => as(db, vecina, `update profiles set show_in_ranking=false, weekly_digest=false where id=$1 returning id`, [vecina]), (r) => r.rows.length === 1 ? null : '0');
await fails('No puede cambiar las preferencias de otro (0 filas)', () => as(db, vecina, `update profiles set weekly_digest=false where id=$1`, [autor]), 'ROWS0');
await fails('La app NO puede leer el resumen (incluye correos)', () => as(db, autor, `select * from weekly_digest_rows()`), 'permission denied');
await fails('Sin sesión tampoco', () => as(db, null, `select * from weekly_digest_rows()`), 'permission denied');
await ok('El servidor (service_role) obtiene el resumen de quien lo aceptó', async () => { await db.exec(`set role service_role`); try { return (await db.query(`select * from weekly_digest_rows()`)).rows; } finally { await db.exec('reset role'); } }, (rows) => rows.length > 0 && rows.every((x) => x.email && x.user_id !== vecina) && rows.some((x) => x.new_reports > 0) ? null : JSON.stringify(rows.slice(0, 3)));

// ================================================================ prueba aleatoria (100 rondas)
sec('Prueba aleatoria: 100 rondas con invariantes');
let seed = 20261118;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const people = [autor, vecina, otra, volun, ong, inst, P, await makeUser(db, 'Zoe Zeta', { role: 'volunteer', province: 'Distrito Nacional' })];
const pool = [R, RA];
const okErrors = /Ya no puedes|propio|cerrado|voluntario|Ya denunciaste|límite|muy r|jurisdicci|Solo|ya está|resuelto|foto|participa|no existe|motivo|organizaci|administrador|No puedes|lenguaje ofensivo|permission denied|row-level security|No hay denuncias|publicado|aprob|flujo|resolver/i;
let unexpected = [];
const errorStats = new Map();
let actions = 0;
const words = ['Hoyo', 'Basura', 'Poste', 'Agua', 'Árbol', 'Cañada', 'Escuela', 'Semáforo'];
for (let round = 1; round <= 100; round++) {
  for (let step = 0; step < 15; step++) {
    const who = pick(people);
    const target = pick(pool);
    const action = Math.floor(rnd() * 10);
    actions++;
    try {
      if (action === 0) pool.push(await nuevo(who, `${pick(words)} ronda ${round} paso ${step}`, rnd() < 0.3));
      else if (action === 1) await as(db, who, `select toggle_report_support($1)`, [target]);
      else if (action === 2) await as(db, who, `select add_report_comment($1, $2, null)`, [target, rnd() < 0.1 ? 'que mierda' : `Comentario ${round}-${step}`]);
      else if (action === 3) await as(db, who, `select toggle_report_volunteer($1)`, [target]);
      else if (action === 4) await as(db, who, `select set_report_status($1, $2, 'nota')`, [target, pick(['en_revision', 'en_proceso', 'rechazado', 'reportado'])]);
      else if (action === 5) await as(db, who, `select flag_content('report', $1, 'spam', null)`, [target]);
      else if (action === 6) { await as(db, who, `select delete_own_report($1)`, [target]); pool.splice(pool.indexOf(target), 1); if (!pool.length) pool.push(await nuevo(autor)); }
      else if (action === 7) await as(db, who, `select mark_all_notifications_read()`);
      else if (action === 8) await as(db, who, `select my_progress()`);
      else await as(db, null, `select * from leaderboard('mes', 'personas', null, 20)`);
    } catch (e) {
      const key = `acción ${action}: ${e.message.replace(/[0-9a-f-]{36}/g, 'ID')}`;
      errorStats.set(key, (errorStats.get(key) ?? 0) + 1);
      if (!okErrors.test(e.message)) unexpected.push(`ronda ${round}: acción ${action}: ${e.message}`);
    }
  }
  // Invariantes después de cada ronda.
  const bad = await db.query(`
    with p as (select id from profiles)
    select 'apoyo' what, p.id from p where (select count(*) from point_events e where e.user_id=p.id and e.action='apoyo') <> (select count(*) from report_supports s where s.user_id=p.id)
    union all select 'voluntariado', p.id from p where (select count(*) from point_events e where e.user_id=p.id and e.action='voluntariado') <> (select count(*) from report_volunteers v where v.user_id=p.id)
    union all select 'reporte', p.id from p where (select count(*) from point_events e where e.user_id=p.id and e.action='reporte') <> (select count(*) from reports r where r.author_id=p.id and r.status <> 'rechazado')
    union all select 'comentario', p.id from p where (select count(*) from point_events e where e.user_id=p.id and e.action='comentario') <> (select count(distinct c.report_id) from report_comments c where c.author_id=p.id)
    union all select 'resuelto', p.id from p where (select count(*) from point_events e where e.user_id=p.id and e.action='reporte_resuelto') <> (select count(*) from reports r where r.author_id=p.id and r.status='resuelto')
    union all select 'puntos huérfanos', null from point_events e where e.action in ('reporte','apoyo','comentario','voluntariado','reporte_resuelto') and not exists (select 1 from reports r where r.id=e.ref_id)
    union all select 'anónimo expuesto en notificación', n.user_id from notifications n join reports r on n.link = '/reporte/' || r.id join profiles a on a.id = r.author_id
      where r.is_anonymous and n.user_id <> r.author_id and a.full_name <> '' and (n.title like '%' || a.full_name || '%' or coalesce(n.body,'') like '%' || a.full_name || '%')
    union all select 'anónimo expuesto en comentarios', null from public_report_comments c join reports r on r.id=c.report_id join profiles a on a.id=r.author_id where r.is_anonymous and c.author_name = a.full_name
    union all select 'anónimo expuesto en voluntarios', null from public_report_volunteers v join reports r on r.id=v.report_id join profiles a on a.id=r.author_id where r.is_anonymous and v.name = a.full_name
    union all select 'groserías publicadas', null from report_comments c where find_offensive_term(c.body) is not null
    union all select 'notificación de otro', null from notifications n where not exists (select 1 from profiles p where p.id = n.user_id)
  `);
  if (bad.rows.length) unexpected.push(`ronda ${round}: invariantes rotas: ${JSON.stringify(bad.rows.slice(0, 5))}`);
}
results.push({ section, desc: `100 rondas, ${actions} acciones al azar de 8 usuarios: sin errores inesperados ni datos incoherentes`, pass: unexpected.length === 0, info: unexpected.slice(0, 8).join(' | ') });

console.log("ERRORES DE NEGOCIO EN LA PRUEBA ALEATORIA:"); for (const [k, n] of [...errorStats].sort((a, b) => b[1] - a[1])) console.log(String(n).padStart(4), k);
let current = '';
let failed = 0;
for (const r of results) {
  if (r.section !== current) { current = r.section; console.log(`\n### ${current}`); }
  if (!r.pass) failed++;
  console.log(`${r.pass ? '  OK ' : '  XX '} ${r.desc}${r.pass ? '' : `  →  ${r.info}`}`);
}
console.log(`\nTOTAL MÓDULO 5: ${results.length} casos · ${results.length - failed} bien · ${failed} con problema`);
