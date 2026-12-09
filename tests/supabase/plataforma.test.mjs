// Módulo 8: cifrado (RF-51), doble factor (RF-53), API abierta (RF-57), sensores (RF-58), catastro (RF-59),
// alertas por radio (RF-61), constancias (RF-62) y encuestas (RF-63). Incluye una prueba aleatoria con invariantes.
import { as, boot, makeUser, publish, stepTo } from './harness.mjs';

const db = await boot();
globalThis.__aal = {};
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
  `insert into reports (title, description, category, latitude, longitude, province, municipality, sector) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
  [o.title ?? 'Hoyo grande en la calle principal', o.description ?? 'Un hoyo muy grande frente a la escuela del barrio', o.category ?? 'baches',
   o.lat ?? 18.4700, o.lon ?? -69.9300, o.province ?? 'Distrito Nacional', o.municipality ?? 'Distrito Nacional', o.sector ?? 'Gazcue'],
).then((r) => r.rows[0].id);
// Flujo de aprobación: el reporte nace "En revisión" y la administración lo publica.
const report = (...args) => reportSinAprobar(...args).then(async (res) => { await publish(db, typeof res === 'string' ? res : res.rows[0].id); return res; });
const notes = (who, kind) => all(`select title, body, link from notifications where user_id=$1 and kind=$2 order by id`, [who, kind]);
const distance = (a, b, c, d) => { const R = 6371000, r = (x) => x * Math.PI / 180; const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(h))); };

const admin = await makeUser(db, 'Ana Admin', { role: 'administrator' });
const admin2 = await makeUser(db, 'Beto Admin', { role: 'administrator' });
const vecina = await makeUser(db, 'Berta Vecina', { province: 'Distrito Nacional' });
const vecino = await makeUser(db, 'Carlos Vecino', { province: 'Distrito Nacional' });
const volun = await makeUser(db, 'Victor Voluntario', { role: 'volunteer' });
const ong = await makeUser(db, 'Fundacion Limpia', { role: 'organization' });
const adn = await makeUser(db, 'Ayuntamiento DN', { role: 'institution', province: 'Distrito Nacional' });

// ================================================================ RF-51
sec('RF-51 · Cifrado de datos sensibles');
await ok('Existe la clave en Vault', () => one(`select count(*)::int n from vault.secrets where name='conectard_data_key'`), (r) => r.n === 1 ? null : JSON.stringify(r));
const vr = await ok('Una ONG envía su verificación con teléfono', () => as(db, vecino, `insert into verification_requests (requested_role, organization_name, organization_type, contact_name, contact_phone, coverage_area, document_paths) values ('organization','Fundacion Barrio','ong','Pepe Perez','809-555-1234','Santo Domingo', array[$1 || '/doc.pdf']) returning id, contact_phone`, [vecino]));
const vrId = vr?.rows?.[0]?.id;
await ok('En la tabla solo queda una máscara con los 4 últimos dígitos', () => vr.rows[0].contact_phone, (p) => p === '••••••1234' ? null : p);
await ok('El dato real queda cifrado (no aparece en texto plano)', () => one(`select encode(contact_phone_enc, 'escape') raw from verification_requests where id=$1`, [vrId]), (r) => r.raw && !r.raw.includes('555') ? null : 'texto plano');
await ok('El administrador ve el teléfono completo', () => as(db, admin, `select admin_contact_phone($1) p`, [vrId]), (r) => r.rows[0].p === '809-555-1234' ? null : JSON.stringify(r.rows));
await ok('…y queda registrado en la auditoría que lo vio', () => one(`select action, target_type from admin_audit_log where action='ver_telefono' order by id desc limit 1`), (r) => r?.target_type === 'verificacion' ? null : JSON.stringify(r));
await fails('El autor de la solicitud NO puede descifrarlo por esa vía', () => as(db, vecino, `select admin_contact_phone($1)`, [vrId]), 'administrador');
await fails('Nadie llama a la función de descifrado directamente', () => as(db, vecino, `select decrypt_value(contact_phone_enc) from verification_requests`), 'permission denied');
await fails('Nadie lee la clave', () => as(db, admin, `select data_key()`), 'permission denied');
await fails('Un teléfono inválido se rechaza', () => as(db, vecina, `insert into verification_requests (requested_role, organization_name, organization_type, contact_name, contact_phone, coverage_area, document_paths) values ('organization','Fundacion X','ong','Pepe','abc','SD', array[$1 || '/d.pdf'])`, [vecina]), 'teléfono|check');
await ok('Volver a guardar la misma máscara no pierde el dato cifrado', async () => { await db.query(`update verification_requests set contact_phone = contact_phone where id=$1`, [vrId]); return as(db, admin, `select admin_contact_phone($1) p`, [vrId]); }, (r) => r.rows[0].p === '809-555-1234' ? null : JSON.stringify(r.rows));

// ================================================================ RF-53
sec('RF-53 · Doble factor (2FA)');
await ok('Sin 2FA activado, el administrador trabaja normal', () => as(db, admin, `select is_admin() a`), (r) => r.rows[0].a === true ? null : 'no');
await db.query(`insert into auth.mfa_factors (user_id, status) values ($1, 'unverified')`, [admin]);
await ok('Un factor sin verificar todavía no exige el código', () => as(db, admin, `select is_admin() a`), (r) => r.rows[0].a === true ? null : 'exigió');
await db.query(`update auth.mfa_factors set status='verified' where user_id=$1`, [admin]);
await ok('Con 2FA activado y sesión sin verificar (aal1): pierde los permisos de administración', () => as(db, admin, `select is_admin() a, mfa_satisfied() m`), (r) => r.rows[0].a === false && r.rows[0].m === false ? null : JSON.stringify(r.rows));
await fails('…y las funciones de administración lo rechazan', () => as(db, admin, `select * from admin_dashboard()`), 'administrador');
const reportMfa = await report(vecina, { title: 'Reporte protegido con verificación en dos pasos', category: 'baches' });
await fails('Un administrador con sesión aal1 no puede moderar estados de reportes', () => as(db, admin, `select set_report_status($1, 'rechazado', 'Motivo de prueba')`, [reportMfa]), 'verificación en dos pasos');
await ok('…y no ve los datos privados de otros', () => as(db, admin, `select count(*)::int n from profiles`), (r) => r.rows[0].n === 1 ? null : `ve ${r.rows[0].n} perfiles`);
globalThis.__aal[admin] = 'aal2';
await ok('Tras ingresar el código (aal2) vuelve a ser administrador', () => as(db, admin, `select is_admin() a`), (r) => r.rows[0].a === true ? null : 'no');
await ok('…y la consola funciona', () => as(db, admin, `select admin_dashboard() d`), (r) => r.rows[0].d?.users ? null : 'sin datos');
await ok('El administrador con sesión aal2 sí puede moderar el reporte', () => as(db, admin, `select set_report_status($1, 'rechazado', 'Motivo de prueba')`, [reportMfa]));
await ok('Otro administrador sin 2FA no se ve afectado', () => as(db, admin2, `select is_admin() a`), (r) => r.rows[0].a === true ? null : 'no');
const rInst = await report(vecina, { title: 'Basura en la esquina del parque', category: 'basura', lat: 18.46, lon: -69.95 });
await db.query(`insert into auth.mfa_factors (user_id, status) values ($1, 'verified')`, [adn]);
// Flujo nuevo: la institución solo resuelve reportes ya aprobados (con foto de cómo quedó).
await db.query(`insert into report_evidence (report_id, path, mime_type, size_bytes, uploaded_by) values ($1::uuid, $1::text || '/evidencia/i.webp', 'image/webp', 100, $2::uuid)`, [rInst, adn]);
await fails('Institución con 2FA y sesión aal1 NO cambia estados', () => as(db, adn, `select set_report_status($1, 'resuelto', null)`, [rInst]), 'jurisdicción');
globalThis.__aal[adn] = 'aal2';
await ok('Con aal2 sí puede', () => as(db, adn, `select set_report_status($1, 'resuelto', null)`, [rInst]));
await fails('Nadie inventa su nivel de sesión desde la base de datos (auth.mfa_factors no es accesible)', () => as(db, vecina, `insert into auth.mfa_factors (user_id, status) values ($1, 'verified')`, [vecina]), 'permission denied');

// ================================================================ RF-59
sec('RF-59 · Zonas catastrales');
const square = (lon, lat, size) => [[lon, lat], [lon + size, lat], [lon + size, lat + size], [lon, lat + size], [lon, lat]];
const collection = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: { nombre: 'Parque Mirador', tipo: 'Público' }, geometry: { type: 'Polygon', coordinates: [square(-69.95, 18.40, 0.02), square(-69.945, 18.405, 0.004)] } },
    { type: 'Feature', properties: { name: 'Solar privado', kind: 'private' }, geometry: { type: 'Polygon', coordinates: [square(-69.944, 18.406, 0.002)] } },
    { type: 'Feature', properties: { nombre: 'Reserva', tipo: 'area protegida' }, geometry: { type: 'MultiPolygon', coordinates: [[square(-70.10, 18.50, 0.01)], [square(-70.20, 18.50, 0.01)]] } },
    { type: 'Feature', properties: { nombre: 'Sin tipo' }, geometry: { type: 'Polygon', coordinates: [square(-69.9, 18.3, 0.01)] } },
    { type: 'Feature', properties: { nombre: 'En Haití', tipo: 'publico' }, geometry: { type: 'Polygon', coordinates: [square(-73.0, 18.3, 0.01)] } },
    { type: 'Feature', properties: { nombre: 'Punto', tipo: 'publico' }, geometry: { type: 'Point', coordinates: [-69.9, 18.3] } },
  ],
};
const before = await report(vecina, { title: 'Árbol caído en el parque mirador', category: 'areas_verdes', lat: 18.41, lon: -69.94 });
await ok('Antes de importar, el terreno es "desconocido"', () => one(`select land_status from reports where id=$1`, [before]), (r) => r.land_status === 'desconocido' ? null : r.land_status);
await fails('Un no-admin NO importa', () => as(db, vecina, `select admin_import_cadastral_zones($1::jsonb, 'X', false)`, [JSON.stringify(collection)]), 'administrador');
await fails('Sin indicar la fuente no se importa', () => as(db, admin, `select admin_import_cadastral_zones($1::jsonb, '', false)`, [JSON.stringify(collection)]), 'fuente|salen');
await fails('Un archivo que no es FeatureCollection se rechaza', () => as(db, admin, `select admin_import_cadastral_zones('{"type":"Feature"}'::jsonb, 'Prueba', false)`), 'FeatureCollection');
await ok('Importa las zonas válidas y omite las que no tienen tipo, están fuera del país o no son polígonos', () => as(db, admin, `select admin_import_cadastral_zones($1::jsonb, 'Catastro de prueba', false) r`, [JSON.stringify(collection)]), (r) => r.rows[0].r.imported === 3 && r.rows[0].r.skipped === 3 ? null : JSON.stringify(r.rows[0].r));
await ok('Los reportes existentes toman su tipo de terreno', () => one(`select land_status from reports where id=$1`, [before]), (r) => r.land_status === 'publico' ? null : r.land_status);
const inHole = await report(vecina, { title: 'Basura dentro del solar', category: 'basura', lat: 18.407, lon: -69.943 });
await ok('Dentro de la zona más pequeña (solar privado dentro de un hueco del parque): privado', () => one(`select land_status from reports where id=$1`, [inHole]), (r) => r.land_status === 'privado' ? null : r.land_status);
const holeOnly = await report(vecina, { title: 'Hoyo en el hueco del parque', lat: 18.4085, lon: -69.9415 });
await ok('En el hueco del parque pero fuera del solar: desconocido (los huecos no cuentan)', () => one(`select land_status from reports where id=$1`, [holeOnly]), (r) => r.land_status === 'desconocido' ? null : r.land_status);
const multi = await report(vecina, { title: 'Basura en la reserva natural', category: 'basura', lat: 18.505, lon: -70.195, province: 'San Cristóbal', municipality: 'San Cristóbal' });
await ok('MultiPolygon: la segunda parte también cuenta (protegido)', () => one(`select land_status from reports where id=$1`, [multi]), (r) => r.land_status === 'protegido' ? null : r.land_status);
await ok('La vista pública muestra el tipo de terreno', () => as(db, null, `select land_status from public_reports where id=$1`, [inHole]), (r) => r.rows[0].land_status === 'privado' ? null : JSON.stringify(r.rows));
await fails('Un no-admin NO lee las geometrías', () => as(db, vecina, `select geometry from cadastral_zones`), 'permission denied');
await ok('El administrador ve el resumen', () => as(db, admin, `select admin_cadastral_summary() s`), (r) => r.rows[0].s.zones === 3 && r.rows[0].s.by_kind.publico === 1 ? null : JSON.stringify(r.rows[0].s));
await ok('Reemplazar el catastro borra lo anterior y recalcula', async () => {
  const only = { type: 'FeatureCollection', features: [collection.features[1]] };
  const r = await as(db, admin, `select admin_import_cadastral_zones($1::jsonb, 'Catastro 2027', true) r`, [JSON.stringify(only)]);
  return [r.rows[0].r, await one(`select land_status from reports where id=$1`, [before])];
}, ([r, b]) => r.total === 1 && b.land_status === 'desconocido' ? null : JSON.stringify([r, b]));
await ok('La importación queda en la auditoría', () => one(`select details from admin_audit_log where action='importar_catastro' order by id desc limit 1`), (r) => r.details.reemplazo === true ? null : JSON.stringify(r));
await as(db, admin, `select admin_import_cadastral_zones($1::jsonb, 'Catastro de prueba', true)`, [JSON.stringify(collection)]);

// ================================================================ RF-58
sec('RF-58 · Sensores IoT');
await fails('Un no-admin NO registra sensores', () => as(db, vecina, `select admin_register_iot_device('Sensor X', $1, 'agua', 'nivel', 'cm', 50, 'mayor', 18.45, -69.92)`, [adn]), 'administrador');
await fails('El dueño debe ser una institución', () => as(db, admin, `select admin_register_iot_device('Sensor X', $1, 'agua', 'nivel', 'cm', 50, 'mayor', 18.45, -69.92)`, [vecina]), 'institución');
const dev = await ok('El administrador registra un sensor de nivel de agua', () => as(db, admin, `select admin_register_iot_device('Cañada Gazcue', $1, 'agua', 'nivel del agua', 'cm', 50, 'mayor', 18.45, -69.92, 'Distrito Nacional', 'Distrito Nacional', 'Gazcue') r`, [adn]), (r) => /^crd_iot_[0-9a-f]{48}$/.test(r.rows[0].r.token) ? null : JSON.stringify(r.rows[0].r));
const token = dev.rows[0].r.token;
const devId = dev.rows[0].r.id;
await ok('En la base solo queda la huella de la clave, nunca la clave', () => one(`select token_hash from iot_devices where id=$1`, [devId]), (r) => r.token_hash.length === 64 && r.token_hash !== token ? null : 'clave guardada');
await fails('Una clave falsa se rechaza', () => as(db, null, `select iot_submit_reading('crd_iot_' || repeat('0', 48), 10)`), 'no válida');
await fails('Una clave con formato raro se rechaza', () => as(db, null, `select iot_submit_reading('drop table', 10)`), 'no válida');
await ok('Una medición normal se guarda sin crear reporte (el sensor no tiene sesión)', () => as(db, null, `select iot_submit_reading($1, 20) r`, [token]), (r) => r.rows[0].r.accepted && !r.rows[0].r.alert ? null : JSON.stringify(r.rows[0].r));
await fails('No acepta mediciones cada menos de 10 segundos', () => as(db, null, `select iot_submit_reading($1, 22)`, [token]), '10 segundos');
const pts0 = (await one(`select coalesce(sum(points),0)::int p from point_events where user_id=$1`, [adn])).p;
await db.query(`update iot_devices set last_seen_at = now() - interval '1 minute' where id=$1`, [devId]);
const alarm = await ok('Al pasar el límite crea un reporte', () => as(db, null, `select iot_submit_reading($1, 73.5) r`, [token]), (r) => r.rows[0].r.alert && r.rows[0].r.new_report ? null : JSON.stringify(r.rows[0].r));
const sensorReport = alarm.rows[0].r.report_id;
await ok('El reporte dice el valor y el límite, viene de un sensor y se asignó a la institución', () => one(`select title, description, source, sensor_device_id, assigned_institution_id, category, status from reports where id=$1`, [sensorReport]), (r) => r.source === 'sensor' && r.sensor_device_id === devId && r.assigned_institution_id === adn && r.description.includes('73.5 cm') && r.description.includes('hasta 50 cm') && r.category === 'agua' ? null : JSON.stringify(r));
await ok('La institución recibe el aviso de asignación', () => notes(adn, 'asignacion'), (n) => n.some((x) => x.link === `/reporte/${sensorReport}`) ? null : JSON.stringify(n));
await ok('Los reportes de sensores no le dan puntos a la institución', async () => (await one(`select coalesce(sum(points),0)::int p from point_events where user_id=$1`, [adn])).p, (p) => p === pts0 ? null : `${pts0} → ${p}`);
await db.query(`update iot_devices set last_seen_at = now() - interval '1 minute' where id=$1`, [devId]);
await ok('Otra medición alta NO duplica el reporte abierto', () => as(db, null, `select iot_submit_reading($1, 80) r`, [token]), (r) => r.rows[0].r.report_id === sensorReport && r.rows[0].r.new_report === false ? null : JSON.stringify(r.rows[0].r));
await ok('Todas las mediciones quedan guardadas', () => all(`select value, over_limit from iot_readings where device_id=$1 order by id`, [devId]), (r) => r.length === 3 && r[1].over_limit && !r[0].over_limit ? null : JSON.stringify(r));
await ok('La consola lista el sensor con su último valor y el reporte abierto', () => as(db, admin, `select * from admin_iot_devices()`), (r) => r.rows[0].last_value == 80 && r.rows[0].open_report_id === sensorReport && r.rows[0].readings_24h === 3 ? null : JSON.stringify(r.rows[0]));
await fails('Nadie lee la tabla de sensores directamente', () => as(db, vecina, `select * from iot_devices`), 'permission denied');
await ok('Desactivar el sensor', () => as(db, admin, `select admin_set_iot_device_active($1, false)`, [devId]));
await db.query(`update iot_devices set last_seen_at = now() - interval '1 minute' where id=$1`, [devId]);
await fails('Un sensor desactivado ya no envía', () => as(db, null, `select iot_submit_reading($1, 10)`, [token]), 'desactivado');
const dev2 = (await as(db, admin, `select admin_register_iot_device('Luminaria Malecón', $1, 'alumbrado', 'luz', 'lux', 5, 'menor', 18.455, -69.925) r`, [adn])).rows[0].r;
await ok('Dirección "menor": una luminaria que mide poca luz crea reporte', () => as(db, null, `select iot_submit_reading($1, 1) r`, [dev2.token]), (r) => r.rows[0].r.new_report ? null : JSON.stringify(r.rows[0].r));
await fails('Mediciones absurdas se rechazan', async () => { await db.query(`update iot_devices set last_seen_at = null where id=$1`, [dev2.id]); return as(db, null, `select iot_submit_reading($1, 1e12)`, [dev2.token]); }, 'no válida');

// ================================================================ RF-61
sec('RF-61 · Alertas por radio');
await fails('Sin sesión no se crean alertas', () => as(db, null, `select save_alert_subscription(null, 'Casa', 18.47, -69.93, 1000, null, true)`), 'permission denied');
const sub = await ok('La vecina crea una alerta de 1 km alrededor de su casa', () => as(db, vecina, `select save_alert_subscription(null, 'Mi casa', 18.4700, -69.9300, 1000, null, true) id`), (r) => r.rows[0].id ? null : 'sin id');
const subId = sub.rows[0].id;
await ok('La ubicación queda cifrada (solo la celda aproximada en claro)', () => one(`select encode(latitude_enc,'escape') lat, cell_lat, cell_lon from alert_subscriptions where id=$1`, [subId]), (r) => !r.lat.includes('18.47') && Number(r.cell_lat) === 18.5 ? null : JSON.stringify(r));
await ok('Ella ve su alerta con el punto exacto', () => as(db, vecina, `select * from my_alert_subscriptions()`), (r) => r.rows.length === 1 && Math.abs(r.rows[0].latitude - 18.47) < 1e-9 && r.rows[0].radius_m === 1000 ? null : JSON.stringify(r.rows));
await ok('Otra persona no ve sus alertas', () => as(db, vecino, `select * from my_alert_subscriptions()`), (r) => r.rows.length === 0 ? null : 'las vio');
await fails('Nadie lee la tabla directamente', () => as(db, vecina, `select * from alert_subscriptions`), 'permission denied');
const near = await report(vecino, { title: 'Hoyo nuevo cerca de la casa', lat: 18.4760, lon: -69.9300 });
await ok('Un reporte a ~670 m le llega como aviso, con la distancia', () => notes(vecina, 'alerta'), (n) => n.length === 1 && n[0].link === `/reporte/${near}` && /a 6[0-9]{2} m/.test(n[0].body) && n[0].title.includes('Mi casa') ? null : JSON.stringify(n));
await report(vecino, { title: 'Hoyo lejos de la casa', lat: 18.4900, lon: -69.9300 });
await ok('Un reporte a ~2.2 km NO avisa', () => notes(vecina, 'alerta'), (n) => n.length === 1 ? null : JSON.stringify(n));
await report(vecina, { title: 'Mi propio reporte al lado', lat: 18.4701, lon: -69.9301 });
await ok('Su propio reporte NO le avisa', () => notes(vecina, 'alerta'), (n) => n.length === 1 ? null : JSON.stringify(n));
await as(db, vecina, `select save_alert_subscription(null, 'Trabajo', 18.4705, -69.9305, 2000, null, true)`);
await report(vecino, { title: 'Otro hoyo cubierto por dos alertas', lat: 18.4720, lon: -69.9300 });
await ok('Si dos alertas cubren el lugar, recibe UN solo aviso', () => notes(vecina, 'alerta'), (n) => n.length === 2 ? null : JSON.stringify(n));
await as(db, vecina, `select save_alert_subscription($1, 'Mi casa', 18.47, -69.93, 1000, array['basura'], true)`, [subId]);
const workId = (await as(db, vecina, `select id from my_alert_subscriptions() where label='Trabajo'`)).rows[0].id;
await as(db, vecina, `select save_alert_subscription($1, 'Trabajo', 18.4705, -69.9305, 2000, null, false)`, [workId]);
await report(vecino, { title: 'Hoyo que no es basura', lat: 18.4710, lon: -69.9300 });
await ok('Filtra por categoría y respeta las alertas pausadas', () => notes(vecina, 'alerta'), (n) => n.length === 2 ? null : JSON.stringify(n));
await report(vecino, { title: 'Basura cerca de la casa', category: 'basura', lat: 18.4710, lon: -69.9300 });
await ok('…y sí avisa si es de la categoría elegida', () => notes(vecina, 'alerta'), (n) => n.length === 3 ? null : JSON.stringify(n));
await fails('Otra persona NO puede editar su alerta', () => as(db, vecino, `select save_alert_subscription($1, 'Robada', 18.47, -69.93, 500, null, true)`, [subId]), 'no existe');
await fails('Ni borrarla', () => as(db, vecino, `select delete_alert_subscription($1)`, [subId]), 'no existe');
await fails('Radio no permitido', () => as(db, vecina, `select save_alert_subscription(null, 'X', 18.47, -69.93, 777, null, true)`), 'Radio');
await fails('Punto fuera del país', () => as(db, vecina, `select save_alert_subscription(null, 'X', 40.4, -3.7, 1000, null, true)`), 'República Dominicana');
await fails('Máximo 5 alertas', async () => { for (let i = 0; i < 4; i++) await as(db, vecina, `select save_alert_subscription(null, $1, 18.47, -69.93, 500, null, true)`, ['Extra ' + i]); }, 'hasta 5');
await ok('Puede borrar la suya', () => as(db, vecina, `select delete_alert_subscription($1)`, [workId]));
await fails('Una cuenta bloqueada no crea alertas', async () => { await as(db, admin, `select admin_set_user_block($1, true, 'Spam')`, [vecino]); try { return await as(db, vecino, `select save_alert_subscription(null, 'X', 18.47, -69.93, 500, null, true)`); } finally { await as(db, admin, `select admin_set_user_block($1, false, null)`, [vecino]); } }, 'bloqueada');

// ================================================================ RF-62
sec('RF-62 · Constancias de voluntariado');
await fails('Sin actividad no se emite constancia', () => as(db, volun, `select * from issue_volunteer_certificate()`), 'actividad');
const ev1 = (await one(`insert into community_events (organizer_id, title, description, starts_at, ends_at, location_name, status) values ($1, 'Limpieza de la playa', 'Jornada de limpieza en la playa', now() - interval '10 days', now() - interval '10 days' + interval '3 hours', 'Playa Montesinos', 'finalizado') returning id`, [ong])).id;
const ev2 = (await one(`insert into community_events (organizer_id, title, description, starts_at, ends_at, location_name, status) values ($1, 'Reforestación larga', 'Jornada de dos días seguidos', now() - interval '5 days', now() - interval '3 days', 'Parque Mirador', 'finalizado') returning id`, [ong])).id;
const ev3 = (await one(`insert into community_events (organizer_id, title, description, starts_at, ends_at, location_name, status) values ($1, 'Jornada a la que no fue', 'No se presentó a esta jornada', now() - interval '2 days', now() - interval '2 days' + interval '4 hours', 'Club', 'finalizado') returning id`, [ong])).id;
await db.query(`insert into event_attendees (event_id, user_id, checked_in_at) values ($1, $4, now()), ($2, $4, now()), ($3, $4, null)`, [ev1, ev2, ev3, volun]);
await as(db, volun, `select toggle_report_volunteer($1)`, [near]);
const cert = await ok('Con asistencias confirmadas se emite la constancia', () => as(db, volun, `select * from issue_volunteer_certificate()`), (r) => r.rows[0] ? null : 'nada');
const c = cert.rows[0];
await ok('Cuenta 3 h + 12 h (máximo por jornada) y no cuenta la jornada sin asistencia', () => c, (x) => Number(x.hours) === 15 && x.events === 2 && x.reports_helped === 1 ? null : JSON.stringify(x));
await ok('El código tiene el formato CRD-XXXXX-XXXXX', () => c.code, (x) => /^CRD-[0-9A-F]{5}-[0-9A-F]{5}$/.test(x) ? null : x);
await ok('Cualquiera (sin sesión) puede verificarla con el código, sin importar mayúsculas', () => as(db, null, `select * from verify_certificate($1)`, [' ' + c.code.toLowerCase() + ' ']), (r) => r.rows[0]?.full_name === 'Victor Voluntario' && Number(r.rows[0].hours) === 15 ? null : JSON.stringify(r.rows));
await ok('Un código inexistente no devuelve nada', () => as(db, null, `select * from verify_certificate('CRD-00000-00000')`), (r) => r.rows.length === 0 ? null : 'devolvió');
await ok('Cada persona solo ve sus constancias', () => as(db, vecina, `select count(*)::int n from certificates`), (r) => r.rows[0].n === 0 ? null : 'vio ajenas');
await fails('No se emiten constancias directamente en la tabla', () => as(db, volun, `insert into certificates (code, user_id, full_name, hours, events, reports_helped) values ('CRD-AAAAA-AAAAA', $1, 'X', 999, 1, 1)`, [volun]), 'permission denied');
await fails('Máximo 5 constancias por día', async () => { for (let i = 0; i < 5; i++) await as(db, volun, `select * from issue_volunteer_certificate()`); }, 'varias constancias');
await fails('Sin nombre en el perfil no se emite', async () => { const sin = await makeUser(db, 'Temporal'); await db.query(`update profiles set full_name='' where id=$1`, [sin]); await db.query(`insert into event_attendees (event_id, user_id, checked_in_at) values ($1, $2, now())`, [ev1, sin]); return as(db, sin, `select * from issue_volunteer_certificate()`); }, 'nombre');

// ================================================================ RF-63
sec('RF-63 · Encuesta de satisfacción');
const rs = await report(vecina, { title: 'Farola apagada frente a la casa', category: 'alumbrado', lat: 18.44, lon: -69.97 });
await fails('No se responde si el reporte no está resuelto', () => as(db, vecina, `select submit_report_survey($1, 5, true, null)`, [rs]), 'resuelto');
await db.query(`insert into report_evidence (report_id, path, mime_type, size_bytes, uploaded_by) values ($1::uuid, $1::text || '/evidencia/x.webp', 'image/webp', 100, $2::uuid)`, [rs, adn]);
await stepTo(db, adn, rs, 'resuelto', 'Cambiamos la bombilla');
await fails('Otra persona no puede calificar', () => as(db, vecino, `select submit_report_survey($1, 1, false, null)`, [rs]), 'Solo quien');
await fails('Estrellas fuera de rango', () => as(db, vecina, `select submit_report_survey($1, 6, true, null)`, [rs]), '1 a 5');
await fails('Comentario ofensivo se rechaza', () => as(db, vecina, `select submit_report_survey($1, 4, true, 'son unos mierdas')`, [rs]), 'lenguaje|ofensiv');
await ok('La autora califica la solución', () => as(db, vecina, `select submit_report_survey($1, 4, true, 'Rápido, gracias')`, [rs]));
await ok('Puede corregir su calificación en los primeros 7 días', () => as(db, vecina, `select submit_report_survey($1, 5, true, 'Excelente')`, [rs]), async () => { const r = await one(`select rating, comment from report_surveys where report_id=$1`, [rs]); return r.rating === 5 && r.comment === 'Excelente' ? null : JSON.stringify(r); });
await fails('Pasados 7 días ya no se cambia', async () => { await db.query(`update report_surveys set created_at = now() - interval '8 days' where report_id=$1`, [rs]); return as(db, vecina, `select submit_report_survey($1, 1, false, null)`, [rs]); }, '7 días');
await ok('La vista pública muestra la calificación (sin el comentario)', () => as(db, null, `select survey_rating from public_reports where id=$1`, [rs]), (r) => r.rows[0].survey_rating === 5 ? null : JSON.stringify(r.rows));
await ok('Nadie más lee el comentario', () => as(db, vecino, `select count(*)::int n from report_surveys`), (r) => r.rows[0].n === 0 ? null : 'lo vio');
await ok('La consola ve la satisfacción por institución', () => as(db, admin, `select * from admin_satisfaction()`), (r) => r.rows.some((x) => x.institution === 'Ayuntamiento DN' && Number(x.avg_rating) === 5 && x.solved_share === 100) ? null : JSON.stringify(r.rows));
await fails('Un no-admin no la ve', () => as(db, vecina, `select * from admin_satisfaction()`), 'administrador');

// ================================================================ RF-57
sec('RF-57 · Estadísticas abiertas');
await ok('Sin sesión se obtienen las estadísticas y cuadran con la base', () => as(db, null, `select public_stats() s`), async (r) => {
  const s = r.rows[0].s;
  const real = await one(`select count(*)::int n, count(*) filter (where source='sensor')::int sensors from reports`);
  return s.reports_total === real.n && s.sensor_reports === real.sensors && s.by_status.resuelto >= 1 && Number(s.average_satisfaction) === 5 ? null : JSON.stringify([s, real]);
});
await ok('No incluyen datos de personas', () => as(db, null, `select public_stats()::text t`), (r) => !/@|Berta|Carlos/.test(r.rows[0].t) ? null : 'hay datos personales');

// ================================================================ Prueba aleatoria
sec('Prueba aleatoria: 50 rondas con invariantes');
{
  let seed = 808;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const people = [vecina, vecino, volun, ong];
  for (let i = 0; i < 4; i++) people.push(await makeUser(db, `Persona Azar ${i}`));
  const cats = ['basura', 'baches', 'alumbrado', 'agua', 'areas_verdes'];
  const center = { lat: 18.45, lon: -69.95 };
  const devices = [];
  for (let i = 0; i < 3; i++) devices.push((await as(db, admin, `select admin_register_iot_device($1, $2, $3, 'medida', 'u', 50, $4, $5, $6, 'Distrito Nacional') r`, [`Sensor azar ${i}`, adn, pick(cats), pick(['mayor', 'menor']), center.lat + rnd() * 0.02, center.lon + rnd() * 0.02])).rows[0].r);
  const problems = [];
  let actions = 0, expected = 0;
  const expectedErr = /hasta 5|10 segundos|desactivado|no existe|bloqueada|resuelto|Solo quien|7 días|row-level|jurisdicción|ya está/i;
  for (let round = 0; round < 50; round++) {
    for (let step = 0; step < 12; step++) {
      actions++;
      const roll = rnd();
      try {
        if (roll < 0.35) {
          await report(pick(people), { title: 'Problema de prueba ' + round, category: pick(cats), lat: center.lat + (rnd() - 0.5) * 0.06, lon: center.lon + (rnd() - 0.5) * 0.06 });
        } else if (roll < 0.55) {
          await as(db, pick(people), `select save_alert_subscription(null, $1, $2, $3, $4, $5::text[], true)`, ['Lugar ' + step, center.lat + (rnd() - 0.5) * 0.05, center.lon + (rnd() - 0.5) * 0.05, pick([500, 1000, 2000, 5000]), rnd() < 0.5 ? null : `{${pick(cats)}}`]);
        } else if (roll < 0.62) {
          const person = pick(people);
          const mine = (await as(db, person, `select id from my_alert_subscriptions()`)).rows;
          if (mine.length) await as(db, person, `select delete_alert_subscription($1)`, [pick(mine).id]);
        } else if (roll < 0.85) {
          const d = pick(devices);
          await db.query(`update iot_devices set last_seen_at = now() - interval '1 minute' where id=$1`, [d.id]);
          await as(db, null, `select iot_submit_reading($1, $2)`, [d.token, Math.round(rnd() * 100)]);
        } else if (roll < 0.93) {
          const open = await one(`select id from reports where source='sensor' and status in ('reportado','en_revision','en_proceso') order by random() limit 1`);
          if (open) await as(db, admin, `select set_report_status($1, 'rechazado', 'Prueba aleatoria')`, [open.id]);
        } else {
          const z = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { nombre: 'Azar', tipo: pick(['publico', 'privado', 'protegido']) }, geometry: { type: 'Polygon', coordinates: [square(center.lon - 0.03 + rnd() * 0.03, center.lat - 0.03 + rnd() * 0.03, 0.005 + rnd() * 0.02)] } }] };
          await as(db, admin, `select admin_import_cadastral_zones($1::jsonb, 'Azar', $2)`, [JSON.stringify(z), rnd() < 0.3]);
        }
      } catch (e) {
        if (expectedErr.test(e.message)) expected++;
        else problems.push(`ronda ${round}: ${e.message}`);
      }
    }
    // Invariantes
    const wrongLand = await all(`select id from reports where land_status <> land_status_at(latitude, longitude)`);
    if (wrongLand.length) problems.push(`ronda ${round}: ${wrongLand.length} reportes con tipo de terreno desactualizado`);
    const doubleOpen = await all(`select sensor_device_id from reports where sensor_device_id is not null and status in ('reportado','en_revision','en_proceso') group by 1 having count(*) > 1`);
    if (doubleOpen.length) problems.push(`ronda ${round}: un sensor con dos reportes abiertos`);
    const plain = await all(`select id from alert_subscriptions where encode(latitude_enc,'escape') ~ '^1[78]\\.[0-9]+$'`);
    if (plain.length) problems.push(`ronda ${round}: ubicación de alerta sin cifrar`);
    const tooMany = await all(`select user_id from alert_subscriptions group by 1 having count(*) > 5`);
    if (tooMany.length) problems.push(`ronda ${round}: más de 5 alertas`);
    const dupNotes = await all(`select user_id, link from notifications where kind='alerta' group by 1, 2 having count(*) > 1`);
    if (dupNotes.length) problems.push(`ronda ${round}: aviso de alerta repetido`);
    if (problems.length > 5) break;
  }
  // Cada aviso de alerta corresponde a una alerta que de verdad cubría el reporte (y a nadie le faltó el suyo
  // entre las alertas que existen al final, para reportes creados después de la alerta).
  const subs = (await all(`select a.user_id, a.created_at, a.radius_m, a.categories, a.active, decrypt_value(a.latitude_enc)::float8 lat, decrypt_value(a.longitude_enc)::float8 lon from alert_subscriptions a`));
  const reps = await all(`select id, author_id, latitude, longitude, category, created_at from reports where created_at > (select min(created_at) from alert_subscriptions) and status in ('en_proceso', 'resuelto')`);
  // Flujo nuevo: el aviso sale cuando la administración publica el reporte (los de sensores que nadie aprobó no avisan).
  const sent = new Set((await all(`select user_id || '|' || link k from notifications where kind='alerta'`)).map((x) => x.k));
  let missing = 0;
  for (const r of reps) {
    for (const s of subs) {
      if (!s.active || s.user_id === r.author_id || new Date(s.created_at) > new Date(r.created_at)) continue;
      if (s.categories && !s.categories.includes(r.category)) continue;
      if (distance(s.lat, s.lon, r.latitude, r.longitude) <= s.radius_m && !sent.has(`${s.user_id}|/reporte/${r.id}`)) missing++;
    }
  }
  if (missing) problems.push(`${missing} avisos de alerta que faltaron`);
  const stats = await one(`select (select count(*) from reports)::int reports, (select count(*) from reports where source='sensor')::int sensores, (select count(*) from notifications where kind='alerta')::int avisos, (select count(*) from cadastral_zones)::int zonas, (select count(*) from iot_readings)::int lecturas`);
  await ok(`50 rondas, ${actions} acciones (${expected} rechazos esperados): terreno, sensores, cifrado y avisos coherentes · ${JSON.stringify(stats)}`, async () => problems, (p) => p.length ? p.slice(0, 6).join(' | ') : null);
}

let current = '';
for (const r of results) {
  if (r.section !== current) { current = r.section; console.log(`\n### ${current}`); }
  console.log(`  ${r.pass ? 'OK ' : 'MAL'} ${r.desc}${r.pass ? '' : '  →  ' + r.info}`);
}
const bad = results.filter((r) => !r.pass).length;
console.log(`\nTOTAL MÓDULO 8: ${results.length} casos · ${results.length - bad} bien · ${bad} con problema`);
