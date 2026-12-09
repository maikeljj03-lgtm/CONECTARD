// Prueba de TODOS los flujos de ConectaRD contra la base de datos real (setup-completo.sql),
// con un usuario de cada rol. Cada caso indica si debe funcionar (ok) o bloquearse (falla).
import { as, boot, makeUser, publish } from './harness.mjs';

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
    const rows = value?.rows;
    // Para UPDATE/DELETE bajo RLS, "bloqueado" = 0 filas afectadas.
    if (value && value.affectedRows === 0 && pattern === 'ROWS0') return results.push({ section, desc, pass: true });
    results.push({ section, desc, pass: false, info: `debía fallar y funcionó (${JSON.stringify(rows ?? value?.affectedRows)?.slice(0, 120)})` });
  } catch (e) {
    if (pattern && pattern !== 'ROWS0' && !new RegExp(pattern, 'i').test(e.message)) {
      return results.push({ section, desc, pass: false, info: `falló, pero con otro mensaje: ${e.message}` });
    }
    results.push({ section, desc, pass: true, info: e.message });
  }
}

const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

// ------------------------------------------------------------------ usuarios
sec('Registro y perfiles (RF-01, RF-03, RF-05)');
const admin = await makeUser(db, 'Ana Admin', { role: 'administrator' });
const autor = await makeUser(db, 'Carlos Ciudadano');
const vecina = await makeUser(db, 'Berta Vecina');
const emailVolunteer = (await db.query(`insert into auth.users (email, raw_user_meta_data) values ('email-volunteer@x.do', '{"full_name":"Email Volunteer","requested_role":"volunteer"}') returning id`)).rows[0].id;
await ok('El registro por correo como voluntario activa el rol sin revisión', () => one(`select role, verification_status from profiles where id=$1`, [emailVolunteer]), (p) => p.role === 'volunteer' && p.verification_status === 'not_required' ? null : JSON.stringify(p));
const volun = await makeUser(db, 'Victor Voluntario', { role: 'volunteer' });
const ong = await makeUser(db, 'Fundacion Limpia', { role: 'organization', province: 'Distrito Nacional' });
const ong2 = await makeUser(db, 'Otra ONG', { role: 'organization' });
const inst = await makeUser(db, 'Ayuntamiento DN', { role: 'institution', province: 'Distrito Nacional' });
const instSantiago = await makeUser(db, 'Ayuntamiento Santiago', { role: 'institution', province: 'Santiago', municipality: 'Santiago de los Caballeros' });

const hacker = (await db.query(`insert into auth.users (email, raw_user_meta_data) values ('h@x.do', '{"full_name":"H","requested_role":"administrator"}') returning id`)).rows[0].id;
await ok('Al registrarse con requested_role=administrator queda como ciudadano', () => one(`select role, requested_role, verification_status from profiles where id=$1`, [hacker]),
  (p) => p.role === 'citizen' && p.requested_role === 'citizen' ? null : JSON.stringify(p));
const pidiendoOng = (await db.query(`insert into auth.users (email, raw_user_meta_data) values ('o@x.do', '{"full_name":"Pide ONG","requested_role":"organization"}') returning id`)).rows[0].id;
await ok('Quien pide ser ONG queda ciudadano con verificación pendiente', () => one(`select role, verification_status from profiles where id=$1`, [pidiendoOng]),
  (p) => p.role === 'citizen' && p.verification_status === 'pending' ? null : JSON.stringify(p));
await ok('Cada usuario lee su propio perfil', () => as(db, autor, `select * from profiles where id=$1`, [autor]), (r) => r.rows.length === 1 ? null : 'no lo ve');
await ok('Un usuario NO ve el perfil de otro', () => as(db, autor, `select * from profiles where id=$1`, [vecina]), (r) => r.rows.length === 0 ? null : 'lo ve');
await ok('El administrador ve todos los perfiles', () => as(db, admin, `select count(*)::int n from profiles`), (r) => r.rows[0].n >= 9 ? null : `ve ${r.rows[0].n}`);
await ok('Editar su nombre, provincia y biografía', () => as(db, autor, `update profiles set full_name='Carlos C.', province='Distrito Nacional', bio='Hola' where id=$1 returning *`, [autor]), (r) => r.rows.length === 1 ? null : '0 filas');
await fails('NO puede cambiarse el rol a sí mismo', () => as(db, autor, `update profiles set role='administrator' where id=$1`, [autor]), 'permission denied');
await fails('NO puede editar el perfil de otro (0 filas)', () => as(db, autor, `update profiles set full_name='X' where id=$1`, [vecina]), 'ROWS0');
await fails('Biografía de más de 280 caracteres se rechaza', () => as(db, autor, `update profiles set bio=repeat('a',281) where id=$1`, [autor]), 'check');
await fails('Foto de perfil con URL que no es https se rechaza', () => as(db, autor, `update profiles set avatar_url='http://x.com/a.png' where id=$1`, [autor]), 'check');
await fails('Institución NO puede cambiar su propia provincia', () => as(db, inst, `update profiles set province='Santiago' where id=$1`, [inst]), 'jurisdicci|provincia');
await fails('Sin sesión no se ve ningún perfil', () => as(db, null, `select * from profiles`), 'permission denied');

// ------------------------------------------------------------------ verificación
sec('Verificación de ONG e instituciones (RF-06)');
await ok('Enviar solicitud con documentos en su carpeta', () => as(db, pidiendoOng, `insert into verification_requests (requested_role, organization_name, organization_type, contact_name, contact_phone, coverage_area, document_paths) values ('organization','Pide ONG','ong','Pepe','809-555-1234','Santo Domingo', array[$1 || '/doc.pdf']) returning *`, [pidiendoOng]),
  (r) => r.rows[0]?.status === 'pending' ? null : 'sin fila');
await fails('Una segunda solicitud pendiente se rechaza', () => as(db, pidiendoOng, `insert into verification_requests (requested_role, organization_name, organization_type, contact_name, contact_phone, coverage_area, document_paths) values ('organization','Pide ONG','ong','Pepe','809-555-1234','SD', array[$1 || '/doc2.pdf'])`, [pidiendoOng]), 'duplicate|unique');
await fails('Documento en la carpeta de OTRO usuario se rechaza', () => as(db, vecina, `insert into verification_requests (requested_role, organization_name, organization_type, contact_name, contact_phone, coverage_area, document_paths) values ('organization','X','ong','Pepe','809-555-1234','SD', array[$1 || '/doc.pdf'])`, [autor]), 'Documento no v');
await fails('Solicitud con RNC inválido se rechaza', () => as(db, vecina, `insert into verification_requests (requested_role, organization_name, organization_type, rnc, contact_name, contact_phone, coverage_area, document_paths) values ('organization','X','ong','123','Pepe','809-555-1234','SD', array[$1 || '/d.pdf'])`, [vecina]), 'check');
const vr = await one(`select id from verification_requests where user_id=$1`, [pidiendoOng]);
await fails('Un ciudadano NO puede aprobar solicitudes', () => as(db, autor, `select review_verification_request($1, true, null)`, [vr.id]), 'administrador');
await ok('El administrador ve la solicitud con el perfil (embed del panel)', () => as(db, admin, `select r.*, p.full_name from verification_requests r join profiles p on p.id = r.user_id where r.status='pending'`), (r) => r.rows.length === 1 ? null : `filas ${r.rows.length}`);
await ok('Existe la llave verification_requests_user_id_fkey que usa el panel', () => one(`select count(*)::int n from pg_constraint where conname='verification_requests_user_id_fkey'`), (r) => r.n === 1 ? null : 'no existe');
await ok('El administrador aprueba y la cuenta pasa a ONG', async () => { await as(db, admin, `select review_verification_request($1, true, 'ok')`, [vr.id]); return one(`select role, verification_status from profiles where id=$1`, [pidiendoOng]); },
  (p) => p.role === 'organization' && p.verification_status === 'approved' ? null : JSON.stringify(p));
await fails('No se puede revisar dos veces la misma solicitud', () => as(db, admin, `select review_verification_request($1, false, 'x')`, [vr.id]), 'ya fue revisada');

// ------------------------------------------------------------------ roles
sec('Roles y voluntariado (RF-03)');
await ok('Un ciudadano activa voluntariado sin verificación', async () => { await as(db, vecina, `select activate_volunteer_role()`); return one(`select role, verification_status from profiles where id=$1`, [vecina]); }, (p) => p.role === 'volunteer' && p.verification_status === 'not_required' ? null : JSON.stringify(p));
await fails('La función de aprobación de voluntariado ya no existe', () => as(db, admin, `select review_volunteer_request($1, true, null)`, [vecina]), 'does not exist');
await db.query(`update profiles set role='citizen', requested_role='citizen', verification_status='not_required' where id=$1`, [vecina]);
const googleVolunteer = (await db.query(`insert into auth.users (email, raw_app_meta_data, raw_user_meta_data) values ('google-volunteer@x.do', '{"provider":"google"}', '{"full_name":"Google Volunteer"}') returning id`)).rows[0].id;
await ok('Google crea un perfil que espera la elección de rol', () => one(`select oauth_role_pending from profiles where id=$1`, [googleVolunteer]), (p) => p.oauth_role_pending ? null : 'no está pendiente');
await ok('La selección previa al OAuth activa voluntariado en cuenta nueva', async () => { await as(db, googleVolunteer, `select choose_google_signup_role('volunteer')`); return one(`select role, requested_role, verification_status, oauth_role_pending from profiles where id=$1`, [googleVolunteer]); }, (p) => p.role === 'volunteer' && p.requested_role === 'volunteer' && p.verification_status === 'not_required' && !p.oauth_role_pending ? null : JSON.stringify(p));
await ok('Un perfil Google nuevo que elige institución conserva la revisión documental', async () => { const id = (await db.query(`insert into auth.users (email, raw_app_meta_data, raw_user_meta_data) values ('google-institution@x.do', '{"provider":"google"}', '{"full_name":"Google Institution"}') returning id`)).rows[0].id; await as(db, id, `select choose_google_signup_role('institution')`); return one(`select role, requested_role, verification_status, oauth_role_pending from profiles where id=$1`, [id]); }, (p) => p.role === 'citizen' && p.requested_role === 'institution' && p.verification_status === 'pending' && !p.oauth_role_pending ? null : JSON.stringify(p));
await ok('Una cuenta existente no puede cambiar su rol con la elección de Google', async () => { await as(db, vecina, `select choose_google_signup_role('organization')`); return one(`select role, requested_role, verification_status from profiles where id=$1`, [vecina]); }, (p) => p.role === 'citizen' && p.requested_role === 'citizen' && p.verification_status === 'not_required' ? null : JSON.stringify(p));
await fails('El administrador NO puede cambiarse su propio rol', () => as(db, admin, `select admin_set_user_role($1, 'citizen', null)`, [admin]), 'propio rol');
await fails('Un ciudadano NO puede listar usuarios', () => as(db, autor, `select * from admin_list_users(null, null, 10)`), 'administrador');
await ok('El administrador lista usuarios con su correo', () => as(db, admin, `select * from admin_list_users('carlos', null, 10)`), (r) => r.rows[0]?.email?.includes('@') ? null : 'sin correo');

// ------------------------------------------------------------------ reportes
sec('Reportes (RF-07 a RF-15)');
const nuevo = (who, extra = '') => as(db, who, `insert into reports (title, description, category, latitude, longitude, province, municipality, sector, is_anonymous) values ('Hoyo en la calle principal', 'Un hoyo muy grande frente a la escuela', 'baches', 18.48, -69.93, 'Distrito Nacional', 'Distrito Nacional', 'Gazcue', ${extra || 'false'}) returning *`);
const rep = await ok('Ciudadano crea un reporte', () => nuevo(autor), (r) => r.rows[0]?.status === 'en_revision' ? null : 'estado raro');
const R = rep.rows[0].id;
const anonRep = (await nuevo(autor, 'true')).rows[0].id;
await fails('Sin sesión no se pueden crear reportes', () => nuevo(null), 'permission denied');
await fails('No se puede crear un reporte ya "resuelto"', () => as(db, autor, `insert into reports (title, description, category, latitude, longitude, status) values ('Titulo valido', 'Descripcion valida', 'otros', 18.5, -69.9, 'resuelto')`), 'permission denied');
await fails('Coordenadas fuera de RD se rechazan', () => as(db, autor, `insert into reports (title, description, category, latitude, longitude) values ('Titulo valido', 'Descripcion valida', 'otros', 40, -3)`), 'check');
await fails('Categoría inexistente se rechaza', () => as(db, autor, `insert into reports (title, description, category, latitude, longitude) values ('Titulo valido', 'Descripcion valida', 'drogas', 18.5, -69.9)`), 'check');
// Flujo de aprobación: el reporte nace "En revisión" y es privado hasta que la administración lo acepta.
await ok('Mientras espera aprobación NO es público', () => as(db, null, `select * from public_reports`), (r) => r.rows.length === 0 ? null : `ve ${r.rows.length}`);
await ok('Otro usuario tampoco lo ve', () => as(db, vecina, `select id from public_reports where id=$1`, [R]), (r) => r.rows.length === 0 ? null : 'lo ve');
await ok('El autor sí ve su reporte pendiente', () => as(db, autor, `select is_mine, status from public_reports where id=$1`, [R]), (r) => r.rows[0]?.is_mine === true && r.rows[0]?.status === 'en_revision' ? null : JSON.stringify(r.rows));
await fails('Nadie lo apoya antes de aprobarlo', () => as(db, vecina, `select toggle_report_support($1)`, [R]), 'aún no está publicado');
await fails('Nadie lo comenta antes de aprobarlo', () => as(db, vecina, `select add_report_comment($1, 'hola', null)`, [R]), 'aún no está publicado');
await ok('El autor edita su reporte (RF-15)', () => as(db, autor, `select * from update_own_report($1, 'Hoyo enorme en la calle', 'Un hoyo muy grande frente a la escuela', 'baches', 'Frente al colmado', 'Gazcue', false)`, [R]), (r) => r.rows[0].title === 'Hoyo enorme en la calle' ? null : 'no cambió');
await fails('Otro usuario NO puede editarlo', () => as(db, vecina, `select update_own_report($1, 'Titulo cambiado', 'Descripcion cambiada', 'baches', null, null, null)`, [R]), 'Ya no puedes editar');
await fails('Editar con título corto se rechaza', () => as(db, autor, `select update_own_report($1, 'Hoy', 'Descripcion valida', 'baches', null, null, null)`, [R]), 'check');

sec('Fotos y videos (RF-10 a RF-12)');
await ok('El autor registra una foto de su reporte', () => as(db, autor, `insert into report_media (report_id, path, kind, mime_type, size_bytes, position) values ($1, $1 || '/0-a.webp', 'image', 'image/webp', 1000, 0) returning *`, [R]), (r) => r.rows.length === 1 ? null : 'sin fila');
await fails('NO puede poner la foto en la carpeta de evidencia', () => as(db, autor, `insert into report_media (report_id, path, kind, mime_type, size_bytes) values ($1, $1 || '/evidencia/a.webp', 'image', 'image/webp', 1000)`, [R]), 'row-level security');
await fails('Otro usuario NO puede subir fotos a ese reporte', () => as(db, vecina, `insert into report_media (report_id, path, kind, mime_type, size_bytes) values ($1, $1 || '/1-b.webp', 'image', 'image/webp', 1000)`, [R]), 'row-level security');
await ok('Subida al almacenamiento: el autor en la carpeta del reporte', () => as(db, autor, `insert into storage.objects (bucket_id, name) values ('report-media', $1 || '/0-a.webp') returning id`, [R]), (r) => r.rows.length ? null : 'no');
await fails('Subida al almacenamiento: otro usuario no', () => as(db, vecina, `insert into storage.objects (bucket_id, name) values ('report-media', $1 || '/x.webp')`, [R]), 'row-level security');
for (let i = 1; i < 5; i++) await as(db, autor, `insert into report_media (report_id, path, kind, mime_type, size_bytes, position) values ($1, $1 || '/${i}-x.webp', 'image', 'image/webp', 1000, ${i})`, [R]);
await fails('Máximo 5 archivos por reporte', () => as(db, autor, `insert into report_media (report_id, path, kind, mime_type, size_bytes, position) values ($1, $1 || '/9-x.webp', 'image', 'image/webp', 1000, 4)`, [R]), 'como m');
await fails('Video de más de 60 s se rechaza', () => as(db, autor, `insert into report_media (report_id, path, kind, mime_type, size_bytes, duration_seconds) values ($1, $1 || '/v.mp4', 'video', 'video/mp4', 1000, 90)`, [anonRep]), 'check');

sec('Aprobación de la administración');
await fails('Un ciudadano NO aprueba reportes', () => as(db, vecina, `select set_report_status($1, 'en_proceso', null)`, [R]), 'Solo administraci');
await fails('El autor NO aprueba su propio reporte', () => as(db, autor, `select set_report_status($1, 'en_proceso', null)`, [R]), 'Solo puedes confirmar');
await fails('Una institución NO aprueba reportes', () => as(db, inst, `select set_report_status($1, 'en_proceso', null)`, [R]), 'después de que administración');
await ok('La administración lo acepta y lo publica (pasa a "En proceso")', () => as(db, admin, `select set_report_status($1, 'en_proceso', 'Aprobado')`, [R]));
await publish(db, anonRep);
await ok('El autor recibe el aviso de que fue aprobado', () => one(`select count(*)::int n from notifications where user_id=$1 and kind='estado' and link=$2`, [autor, `/reporte/${R}`]), (r) => r.n >= 1 ? null : 'sin aviso');
await fails('Ya publicado, el autor NO lo puede editar', () => as(db, autor, `select update_own_report($1, 'Titulo cambiado', 'Descripcion cambiada', 'baches', null, null, null)`, [R]), 'Ya no puedes editar');
await fails('Ya publicado, el autor NO sube más fotos', () => as(db, autor, `insert into report_media (report_id, path, kind, mime_type, size_bytes, position) values ($1, $1 || '/8-x.webp', 'image', 'image/webp', 1000, 3)`, [anonRep]), 'row-level security');
await ok('Sin sesión SÍ se ven los reportes públicos', () => as(db, null, `select * from public_reports`), (r) => r.rows.length === 2 ? null : `ve ${r.rows.length}`);
await ok('El reporte anónimo no muestra autor ni foto', () => as(db, vecina, `select author_name, author_avatar_url, is_mine from public_reports where id=$1`, [anonRep]), (r) => r.rows[0].author_name === null && !r.rows[0].is_mine ? null : JSON.stringify(r.rows[0]));
await ok('La vista pública nunca expone author_id', () => one(`select count(*)::int n from information_schema.columns where table_name='public_reports' and column_name='author_id'`), (r) => r.n === 0 ? null : 'expone author_id');
await ok('El autor ve "is_mine" en su reporte anónimo', () => as(db, autor, `select is_mine from public_reports where id=$1`, [anonRep]), (r) => r.rows[0].is_mine === true ? null : 'false');
await ok('Otro usuario NO lee la tabla reports (con author_id)', () => as(db, vecina, `select * from reports where id=$1`, [R]), (r) => r.rows.length === 0 ? null : 'la lee');
await ok('El historial registra la creación sin revelar al autor', () => as(db, null, `select actor_name, to_status from public_report_history where report_id=$1`, [anonRep]), (r) => r.rows.length === 2 && r.rows[0].to_status === 'en_revision' && r.rows[0].actor_name === null ? null : JSON.stringify(r.rows));
await ok('Búsqueda sin tildes (search_key) encuentra "escuela" y "gazcue"', () => as(db, null, `select id from public_reports where search_key ilike '%gazcue%' and search_key ilike '%escuela%'`), (r) => r.rows.length === 2 ? null : `filas ${r.rows.length}`);
await ok('La vista pública muestra portada y número de archivos', () => as(db, null, `select cover_path, media_count from public_reports where id=$1`, [R]), (r) => r.rows[0].media_count === 5 && r.rows[0].cover_path?.endsWith('0-a.webp') ? null : JSON.stringify(r.rows[0]));

// ------------------------------------------------------------------ estados
sec('Estados, historial y antes/después (RF-16, RF-17)');
await fails('Un ciudadano NO cambia estados', () => as(db, vecina, `select set_report_status($1, 'resuelto', null)`, [R]), 'Solo administraci');
await fails('Institución de OTRA provincia NO lo puede tocar', () => as(db, instSantiago, `select set_report_status($1, 'resuelto', null)`, [R]), 'jurisdicci');
await fails('La institución NO lo devuelve a revisión', () => as(db, inst, `select set_report_status($1, 'en_revision', 'Vamos a evaluarlo')`, [R]), 'después de que administración');
await fails('El administrador NO lo marca "Resuelto"', () => as(db, admin, `select set_report_status($1, 'resuelto', null)`, [R]), 'administrador puedes');
await fails('Rechazar sin motivo no se permite', () => as(db, admin, `select set_report_status($1, 'rechazado', null)`, [R]), 'motivo');
await ok('El administrador rechaza con motivo', () => as(db, admin, `select set_report_status($1, 'rechazado', 'Duplicado')`, [R]));
await fails('Rechazado, desaparece de la vista pública', () => as(db, null, `select id from public_reports where id=$1`, [R]).then((r) => { if (r.rows.length) return r; throw new Error('oculto'); }), 'oculto');
await ok('…y lo devuelve a revisión', () => as(db, admin, `select set_report_status($1, 'en_revision', 'Error de moderación')`, [R]));
await ok('…y lo vuelve a aprobar', () => as(db, admin, `select set_report_status($1, 'en_proceso', null)`, [R]));
await fails('Marcar "Resuelto" sin foto de evidencia no se permite', () => as(db, inst, `select set_report_status($1, 'resuelto', null)`, [R]), 'foto');
await ok('La institución sube la foto del después', () => as(db, inst, `insert into report_evidence (report_id, path, mime_type, size_bytes) values ($1, $1 || '/evidencia/d.webp', 'image/webp', 900) returning id`, [R]), (r) => r.rows.length ? null : 'no');
await ok('La institución puede subir el archivo al almacenamiento (carpeta evidencia)', () => as(db, inst, `insert into storage.objects (bucket_id, name, owner_id) values ('report-media', $1 || '/evidencia/d.webp', $2) returning id`, [R, inst]), (r) => r.rows.length ? null : 'no');
await fails('El autor NO puede subir evidencia', () => as(db, autor, `insert into report_evidence (report_id, path, mime_type, size_bytes) values ($1, $1 || '/evidencia/e.webp', 'image/webp', 900)`, [R]), 'row-level security');
await ok('Con la foto, la institución lo marca "Resuelto"', () => as(db, inst, `select set_report_status($1, 'resuelto', 'Reparado')`, [R]));
await ok('El historial público muestra cada cambio, quién y la nota', () => as(db, null, `select from_status, to_status, actor_name, note from public_report_history where report_id=$1 order by id`, [R]),
  (r) => r.rows.length === 6 && r.rows.map((x) => x.to_status).join() === 'en_revision,en_proceso,rechazado,en_revision,en_proceso,resuelto' && r.rows[1].actor_name === 'Moderación de ConectaRD' && r.rows[1].note === 'Aprobado' && r.rows.at(-1).actor_name === 'Ayuntamiento DN' && r.rows.at(-1).note === 'Reparado' ? null : JSON.stringify(r.rows));
await fails('Nadie puede borrar el historial (ni leer la tabla directa)', () => as(db, admin, `delete from report_status_history`), 'permission denied');
await ok('Se enviaron avisos en vivo (realtime) solo con el id', () => one(`select count(*)::int n, bool_and(payload ? 'id' and not payload ? 'author_id') limpio from realtime.messages where topic='public-reports'`), (r) => r.n > 5 && r.limpio ? null : JSON.stringify(r));
await ok('Evidencia visible al público sin quién la subió', () => as(db, null, `select id, path from report_evidence where report_id=$1`, [R]), (r) => r.rows.length === 1 ? null : 'no');
await fails('El público NO puede ver quién subió la evidencia', () => as(db, null, `select uploaded_by from report_evidence`), 'permission denied');

// ------------------------------------------------------------------ comunidad
sec('Me afecta, comentarios y voluntarios (RF-23 a RF-26)');
const R2 = (await nuevo(autor)).rows[0].id;
await publish(db, R2);
await fails('El autor NO apoya su propio reporte', () => as(db, autor, `select toggle_report_support($1)`, [R2]), 'propio');
await ok('Otra persona marca "Me afecta"', () => as(db, vecina, `select toggle_report_support($1) v`, [R2]), (r) => r.rows[0].v === true ? null : 'false');
await ok('El contador y "supported_by_me" se ven en la vista', () => as(db, vecina, `select support_count, supported_by_me from public_reports where id=$1`, [R2]), (r) => r.rows[0].support_count === 1 && r.rows[0].supported_by_me ? null : JSON.stringify(r.rows[0]));
await ok('Volver a tocar quita el apoyo', () => as(db, vecina, `select toggle_report_support($1) v`, [R2]), (r) => r.rows[0].v === false ? null : 'true');
await fails('No se apoya un reporte resuelto', () => as(db, vecina, `select toggle_report_support($1)`, [R]), 'cerrado');
await fails('Sin sesión no se apoya', () => as(db, null, `select toggle_report_support($1)`, [R2]), 'permission denied');
const c1 = await ok('Comentar', () => as(db, vecina, `select add_report_comment($1, '  Esto pasa hace semanas  ', null) id`, [R2]), (r) => r.rows[0].id ? null : 'sin id');
const C1 = c1.rows[0].id;
const reply = await ok('Responder', () => as(db, ong, `select add_report_comment($1, 'Vamos el sábado', $2) id`, [R2, C1]));
await ok('Responder a una respuesta queda en el mismo hilo (un nivel)', async () => { const r = await as(db, autor, `select add_report_comment($1, 'Gracias', $2) id`, [R2, reply.rows[0].id]); return one(`select parent_id from report_comments where id=$1`, [r.rows[0].id]); }, (r) => r.parent_id === C1 ? null : 'quedó anidado');
await fails('Comentario vacío se rechaza', () => as(db, vecina, `select add_report_comment($1, '   ', null)`, [R2]), 'entre 1 y 1000');
await fails('Sin sesión no se comenta', () => as(db, null, `select add_report_comment($1, 'hola', null)`, [R2]), 'Inicia sesi|permission');
await fails('Otro usuario NO edita mi comentario', () => as(db, autor, `select edit_report_comment($1, 'cambiado')`, [C1]), 'propios');
await ok('Edito mi comentario', () => as(db, vecina, `select edit_report_comment($1, 'Esto pasa hace un mes')`, [C1]));
await ok('La vista marca "editado" y "is_mine"', () => as(db, vecina, `select edited_at, is_mine, body from public_report_comments where id=$1`, [C1]), (r) => r.rows[0].edited_at && r.rows[0].is_mine && r.rows[0].body === 'Esto pasa hace un mes' ? null : JSON.stringify(r.rows[0]));
await fails('Otro usuario NO borra mi comentario', () => as(db, ong, `select delete_report_comment($1)`, [C1]), 'No puedes eliminar');
await ok('El administrador lo borra (moderación) y queda como "eliminado"', async () => { await as(db, admin, `select delete_report_comment($1)`, [C1]); return as(db, null, `select body, is_deleted from public_report_comments where id=$1`, [C1]); }, (r) => r.rows[0].is_deleted && r.rows[0].body === null ? null : JSON.stringify(r.rows[0]));
await ok('El autor de un reporte ANÓNIMO comenta sin revelar su nombre', async () => { await as(db, autor, `select add_report_comment($1, 'Soy quien lo reportó', null)`, [anonRep]); return as(db, vecina, `select author_name, author_role, is_report_author from public_report_comments where report_id=$1`, [anonRep]); },
  (r) => r.rows[0].author_name === null && r.rows[0].author_role === null && r.rows[0].is_report_author ? null : JSON.stringify(r.rows[0]));
await fails('Freno al spam: más de 10 comentarios por minuto', async () => { for (let i = 0; i < 11; i++) await as(db, volun, `select add_report_comment($1, 'msg ${i}', null)`, [R2]); }, 'muy r');
await fails('Un ciudadano NO puede "Sumarme"', () => as(db, vecina, `select toggle_report_volunteer($1)`, [R2]), 'voluntario');
await ok('Un voluntario se suma', () => as(db, volun, `select toggle_report_volunteer($1) v`, [R2]), (r) => r.rows[0].v ? null : 'false');
await ok('Una ONG se suma', () => as(db, ong2, `select toggle_report_volunteer($1) v`, [R2]), (r) => r.rows[0].v ? null : 'false');
await ok('La lista pública de voluntarios los muestra', () => as(db, null, `select name, role from public_report_volunteers where report_id=$1 order by created_at`, [R2]), (r) => r.rows.length === 2 ? null : `filas ${r.rows.length}`);
await fails('La ONG participante NO puede rechazar', () => as(db, ong2, `select set_report_status($1, 'rechazado', 'x')`, [R2]), 'organizaci');
await fails('Una ONG que NO participa no lo toca', () => as(db, ong, `select set_report_status($1, 'resuelto', null)`, [R2]), 'participa');
await ok('La ONG participante puede subir evidencia', () => as(db, ong2, `insert into report_evidence (report_id, path, mime_type, size_bytes) values ($1, $1 || '/evidencia/o.webp', 'image/webp', 900) returning id`, [R2]), (r) => r.rows.length ? null : 'no');
await ok('El autor de un reporte ANÓNIMO que se suma como voluntario no revela su nombre', async () => {
  await db.query(`update profiles set role='volunteer' where id=$1`, [autor]);
  await as(db, autor, `select toggle_report_volunteer($1)`, [anonRep]);
  await db.query(`update profiles set role='citizen' where id=$1`, [autor]);
  return as(db, vecina, `select name from public_report_volunteers where report_id=$1`, [anonRep]);
}, (r) => r.rows.every((row) => row.name !== 'Carlos C.') ? null : 'REVELA EL NOMBRE DEL AUTOR ANÓNIMO');

// ------------------------------------------------------------------ jornadas
sec('Jornadas y pase de lista con QR (RF-27, RF-28)');
const evIns = (who, start = `now() + interval '2 days'`, cap = 2) => as(db, who, `insert into community_events (title, description, starts_at, ends_at, location_name, province, capacity) values ('Limpieza de la cañada', 'Traer guantes y agua', ${start}, ${start} + interval '4 hours', 'Play de pelota', 'Distrito Nacional', ${cap}) returning id`);
await fails('Un ciudadano NO crea jornadas', () => evIns(vecina), 'row-level security');
await fails('Un voluntario NO crea jornadas', () => evIns(volun), 'row-level security');
const ev = await ok('Una ONG crea la jornada (y recibe el id)', () => evIns(ong), (r) => r.rows[0]?.id ? null : 'sin id');
const E = ev.rows[0].id;
await ok('Una institución también puede crear jornadas', () => evIns(inst), (r) => r.rows[0]?.id ? null : 'sin id');
await fails('No se crea una jornada en el pasado', () => evIns(ong, `now() - interval '3 days'`), 'row-level security');
await fails('Fin antes del inicio se rechaza', () => as(db, ong, `insert into community_events (title, description, starts_at, ends_at, location_name) values ('Limpieza valida', 'Descripcion valida', now() + interval '1 day', now(), 'Lugar')`), 'check');
await ok('Liga un reporte a su jornada', () => as(db, ong, `insert into event_reports (event_id, report_id) values ($1, $2)`, [E, R2]));
await fails('Otro NO puede ligar reportes a esa jornada', () => as(db, ong2, `insert into event_reports (event_id, report_id) values ($1, $2)`, [E, anonRep]), 'row-level security');
await ok('Sin sesión se ve la jornada', () => as(db, null, `select title, attendee_count, organizer_name from public_events where id=$1`, [E]), (r) => r.rows.length === 1 ? null : 'no');
await ok('La vista pública NO expone el código del QR', () => one(`select count(*)::int n from information_schema.columns where table_name='public_events' and column_name='checkin_code'`), (r) => r.n === 0 ? null : 'lo expone');
await fails('Nadie lee el código desde la tabla directa', () => as(db, volun, `select checkin_code from community_events`), 'permission denied');
await fails('Un ciudadano NO se inscribe', () => as(db, vecina, `select toggle_event_registration($1)`, [E]), 'voluntario');
await ok('Un voluntario se inscribe', () => as(db, volun, `select toggle_event_registration($1) v`, [E]), (r) => r.rows[0].v ? null : 'false');
await ok('Otra ONG se inscribe', () => as(db, ong2, `select toggle_event_registration($1) v`, [E]));
await fails('Con el cupo lleno (2) no entra nadie más', () => as(db, admin, `select toggle_event_registration($1)`, [E]), 'llena');
await fails('Un voluntario NO ve el código del QR', () => as(db, volun, `select event_checkin_code($1, false)`, [E]), 'Solo quien organiza');
const code = (await as(db, ong, `select event_checkin_code($1, false) c`, [E])).rows[0].c;
await ok('Quien organiza obtiene el código', async () => code, (c) => /^[0-9a-f]{32}$/.test(c) ? null : c);
await fails('Escanear antes de tiempo no confirma', () => as(db, volun, `select check_in_event($1, $2)`, [E, code]), 'solo est');
await db.query(`update community_events set starts_at = now() - interval '30 minutes', ends_at = now() + interval '3 hours' where id=$1`, [E]);
await fails('Código equivocado no confirma', () => as(db, volun, `select check_in_event($1, 'abc')`, [E]), 'no es v');
await fails('Alguien NO inscrito no puede confirmar', () => as(db, admin, `select check_in_event($1, $2)`, [E, code]), 'No est');
await ok('El voluntario escanea el QR y queda presente', async () => { await as(db, volun, `select check_in_event($1, $2)`, [E, code]); return as(db, volun, `select has_checked_in, checked_in_count from public_events where id=$1`, [E]); }, (r) => r.rows[0].has_checked_in && r.rows[0].checked_in_count === 1 ? null : JSON.stringify(r.rows[0]));
await fails('Tras asistir ya no se puede "desinscribir"', () => as(db, volun, `select toggle_event_registration($1)`, [E]), 'Ya confirmaste');
await ok('Quien organiza ve la lista y marca a mano', async () => { await as(db, ong, `select set_event_attendance($1, $2, true)`, [E, ong2]); return as(db, ong, `select * from event_roster($1)`, [E]); }, (r) => r.rows.length === 2 && r.rows.every((x) => x.checked_in_at) ? null : JSON.stringify(r.rows));
await fails('Un voluntario NO ve la lista de asistentes', () => as(db, volun, `select * from event_roster($1)`, [E]), 'Solo quien organiza');
await ok('Cambiar el código invalida el anterior', async () => { const n = (await as(db, ong, `select event_checkin_code($1, true) c`, [E])).rows[0].c; return n !== code; }, (v) => v ? null : 'igual');
await ok('Quien organiza edita y cancela', () => as(db, ong, `update community_events set status='cancelado' where id=$1 returning id`, [E]), (r) => r.rows.length === 1 ? null : '0 filas');
await fails('Otro NO puede editar la jornada (0 filas)', () => as(db, ong2, `update community_events set title='Hackeado por otro' where id=$1`, [E]), 'ROWS0');
await ok('La lista "Las mías" (is_organizer / is_registered) funciona', () => as(db, volun, `select id from public_events where is_organizer or is_registered`), (r) => r.rows.length === 1 ? null : `filas ${r.rows.length}`);

// ------------------------------------------------------------------ insumos
sec('Insumos y donaciones (RF-29, RF-30)');
await fails('Un ciudadano NO pide insumos', () => as(db, vecina, `insert into resource_requests (report_id, item, quantity, unit) values ($1, 'Cemento', 10, 'sacos')`, [R2]), 'row-level security');
await ok('Una ONG pide insumos', () => as(db, ong, `insert into resource_requests (report_id, item, quantity, unit) values ($1, 'Cemento', 10, 'sacos')`, [R2]));
await fails('No se piden insumos para un reporte sin aprobar', async () => as(db, ong, `insert into resource_requests (report_id, item, quantity, unit) values ($1, 'Cemento', 10, 'sacos')`, [(await nuevo(vecina)).rows[0].id]), 'row-level security');
const Q = (await one(`select id from resource_requests where item='Cemento'`))?.id ?? '00000000-0000-4000-8000-000000000000';
await fails('Otro NO registra donaciones de esa solicitud', () => as(db, ong2, `insert into resource_donations (request_id, quantity) values ($1, 5)`, [Q]), 'row-level security');
await fails('No se registra una donación con fecha futura', () => as(db, ong, `insert into resource_donations (request_id, quantity, received_on) values ($1, 5, current_date + 3)`, [Q]), 'row-level security');
await ok('Quien pidió registra una donación', () => as(db, ong, `insert into resource_donations (request_id, donor_name, quantity) values ($1, 'Ferretería', 6)`, [Q]));
await fails('No se registra más uso del que se recibió', () => as(db, ong, `insert into resource_usages (request_id, quantity, description) values ($1, 7, 'Relleno del hoyo')`, [Q]), 'No puedes registrar m');
await ok('Registra el uso dentro de lo recibido', () => as(db, ong, `insert into resource_usages (request_id, quantity, description, photo_path) values ($1, 4, 'Relleno del hoyo', $2 || '/insumos/f.webp')`, [Q, R2]));
await fails('Foto del uso fuera de la carpeta del reporte se rechaza', () => as(db, ong, `insert into resource_usages (request_id, quantity, description, photo_path) values ($1, 1, 'Otro uso valido', 'otra/carpeta.webp')`, [Q]), 'row-level security');
await ok('Subir la foto del uso al almacenamiento', () => as(db, ong, `insert into storage.objects (bucket_id, name) values ('report-media', $1 || '/insumos/f.webp') returning id`, [R2]), (r) => r.rows.length ? null : 'no');
await ok('La vista pública muestra totales recibido/usado', () => as(db, null, `select received::float r, used::float u from public_resource_requests where id=$1`, [Q]), (r) => r.rows[0].r === 6 && r.rows[0].u === 4 ? null : JSON.stringify(r.rows[0]));
await fails('El público NO ve quién registró la donación', () => as(db, null, `select registered_by from resource_donations`), 'permission denied');
await ok('Quien pidió cierra la solicitud', () => as(db, ong, `update resource_requests set status='cerrada' where id=$1 returning id`, [Q]), (r) => r.rows.length === 1 ? null : '0 filas');
await fails('Otro NO cierra la solicitud (0 filas)', () => as(db, ong2, `update resource_requests set status='cancelada' where id=$1`, [Q]), 'ROWS0');

// ------------------------------------------------------------------ eliminar
sec('Eliminar reporte propio (RF-15) y cascadas');
// Flujo nuevo: el autor solo borra mientras espera aprobación; uno publicado (con apoyos) ya no se borra.
const R3 = (await nuevo(vecina)).rows[0].id;
await as(db, vecina, `insert into report_media (report_id, path, kind, mime_type, size_bytes, position) values ($1, $1 || '/0-a.webp', 'image', 'image/webp', 1000, 0)`, [R3]);
await fails('Otro NO elimina mi reporte', () => as(db, autor, `select delete_own_report($1)`, [R3]), 'Ya no puedes eliminar');
await ok('Elimino mi reporte pendiente con sus fotos (cascada)', async () => { await as(db, vecina, `select delete_own_report($1)`, [R3]); return one(`select (select count(*) from report_media where report_id=$1)::int m, (select count(*) from report_status_history where report_id=$1)::int h, (select count(*) from reports where id=$1)::int r`, [R3]); }, (r) => r.m + r.h + r.r === 0 ? null : JSON.stringify(r));
await fails('Uno ya publicado con apoyos NO se puede eliminar', async () => { const id = (await nuevo(vecina)).rows[0].id; await publish(db, id); await as(db, autor, `select toggle_report_support($1)`, [id]); return as(db, vecina, `select delete_own_report($1)`, [id]); }, 'Ya no puedes eliminar');
await db.query(`update reports set created_at = now() - interval '25 hours' where id=$1`, [anonRep]);
await fails('Pasadas 24 h ya no se puede eliminar', () => as(db, autor, `select delete_own_report($1)`, [anonRep]), 'Ya no puedes eliminar');

// ------------------------------------------------------------------ almacenamiento
sec('Almacenamiento (avatars, documentos)');
await ok('Subo mi foto de perfil a mi carpeta', () => as(db, autor, `insert into storage.objects (bucket_id, name) values ('avatars', $1 || '/a.jpg') returning id`, [autor]), (r) => r.rows.length ? null : 'no');
await fails('NO subo a la carpeta de otro', () => as(db, autor, `insert into storage.objects (bucket_id, name) values ('avatars', $1 || '/a.jpg')`, [vecina]), 'row-level security');
await ok('Subo documentos de verificación a mi carpeta', () => as(db, vecina, `insert into storage.objects (bucket_id, name) values ('verification-documents', $1 || '/d.pdf') returning id`, [vecina]), (r) => r.rows.length ? null : 'no');
await ok('Otro usuario NO ve mis documentos', () => as(db, autor, `select name from storage.objects where bucket_id='verification-documents'`), (r) => r.rows.length === 0 ? null : 'los ve');
await ok('El administrador SÍ los ve', () => as(db, admin, `select name from storage.objects where bucket_id='verification-documents'`), (r) => r.rows.length >= 1 ? null : 'no');
await ok('Un usuario NO puede listar las carpetas de fotos de perfil de todos', () => as(db, vecina, `select name from storage.objects where bucket_id='avatars'`), (r) => r.rows.length === 0 ? null : `lista ${r.rows.length} (revela ids de usuarios)`);
await ok('Si falla el envío, el usuario puede borrar sus documentos sin usar', () => as(db, vecina, `delete from storage.objects where bucket_id='verification-documents' and name=$1 || '/d.pdf' returning id`, [vecina]), (r) => r.rows.length === 1 ? null : 'no puede borrarlos (quedan huérfanos)');

// ------------------------------------------------------------------ funciones internas
sec('Funciones internas (no deben poder llamarse desde la app)');
await fails('Sin sesión NO se pueden enviar avisos falsos al mapa en vivo', () => as(db, null, `select notify_report_change($1, 'created')`, [R2]), 'permission denied');
await fails('Un usuario NO puede enviar avisos falsos', () => as(db, vecina, `select notify_report_change($1, 'created')`, [R2]), 'permission denied');
await fails('Sin sesión NO se llaman funciones de escritura (toggle_report_support)', () => as(db, null, `select toggle_report_support($1)`, [R2]), 'permission denied');

// ------------------------------------------------------------------ casos adicionales (depuración)
sec('Correcciones de la depuración');
await ok('Fotos de perfil: después de subir la mía, solo listo MI carpeta', async () => {
  await as(db, vecina, `insert into storage.objects (bucket_id, name) values ('avatars', $1 || '/b.jpg')`, [vecina]);
  return as(db, vecina, `select name from storage.objects where bucket_id='avatars'`);
}, (r) => r.rows.length === 1 && r.rows[0].name.startsWith(vecina) ? null : `lista ${r.rows.length}`);
await fails('La foto de perfil no puede apuntar a la carpeta de otro usuario', () => as(db, vecina, `update profiles set avatar_url='https://x.supabase.co/storage/v1/object/public/avatars/' || $1 || '/a.jpg' where id=$2`, [autor, vecina]), 'check');
await ok('La foto de perfil sí puede apuntar a mi carpeta', () => as(db, vecina, `update profiles set avatar_url='https://x.supabase.co/storage/v1/object/public/avatars/' || $1 || '/b.jpg' where id=$1 returning id`, [vecina]), (r) => r.rows.length === 1 ? null : '0 filas');
await ok('Un documento ya ENVIADO en una solicitud no se puede borrar', async () => {
  const doc = pidiendoOng + '/doc.pdf';
  await db.query(`insert into storage.objects (bucket_id, name, owner_id) values ('verification-documents', $1, $2)`, [doc, pidiendoOng]);
  return as(db, pidiendoOng, `delete from storage.objects where bucket_id='verification-documents' and name=$1 returning id`, [doc]);
}, (r) => r.rows.length === 0 ? null : 'lo borró');
await ok('El autor de un reporte ANÓNIMO que pide insumos no revela su nombre', async () => {
  const rep2 = (await nuevo(ong, 'true')).rows[0].id;
  await publish(db, rep2);
  await as(db, ong, `insert into resource_requests (report_id, item, quantity, unit) values ($1, 'Pintura', 2, 'galones')`, [rep2]);
  return as(db, vecina, `select requester_name, requester_role from public_resource_requests where report_id=$1`, [rep2]);
}, (r) => r.rows[0] && r.rows[0].requester_name === null && r.rows[0].requester_role === null ? null : JSON.stringify(r.rows));
await ok('El historial muestra el nombre de la ONG participante que cambió el estado', async () => { await as(db, ong2, `select set_report_status($1, 'resuelto', 'Limpio')`, [R2]); return as(db, null, `select actor_name from public_report_history where report_id=$1 and to_status='resuelto'`, [R2]); }, (r) => r.rows[0]?.actor_name === 'Otra ONG' ? null : JSON.stringify(r.rows));
await fails('Sin sesión no se ve el código de una jornada (función revocada)', () => as(db, null, `select event_checkin_code($1, false)`, [E]), 'permission denied');
await fails('Un usuario NO puede llamar disparadores internos', () => as(db, vecina, `select enforce_resource_usage_limit()`), 'permission denied');
await ok('Ciudadano y visitante siguen pudiendo leer todo lo público', async () => {
  const v = await as(db, null, `select (select count(*) from public_reports)::int a, (select count(*) from public_events)::int b, (select count(*) from public_report_comments)::int c, (select count(*) from public_resource_requests)::int d, (select count(*) from public_report_history)::int e, (select count(*) from public_report_volunteers)::int f`);
  return v.rows[0];
}, (r) => Object.values(r).every((n) => n > 0) ? null : JSON.stringify(r));
await ok('Funciones auxiliares de reportes también funcionan para ciudadanos sin error', () => as(db, vecina, `select report_status_of($1) s`, [R2]), (r) => r.rows[0].s === 'resuelto' ? null : r.rows[0].s);

// ------------------------------------------------------------------ resultado
let current = '';
let failed = 0;
for (const r of results) {
  if (r.section !== current) { current = r.section; console.log(`\n### ${current}`); }
  if (!r.pass) failed++;
  console.log(`${r.pass ? '  OK ' : '  XX '} ${r.desc}${r.pass ? '' : `  →  ${r.info}`}`);
}
console.log(`\nTOTAL: ${results.length} casos · ${results.length - failed} bien · ${failed} con problema`);
