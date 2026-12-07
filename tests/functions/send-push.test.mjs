// Prueba la función send-push con Deno simulado, PostgREST falso en memoria y servicios de avisos falsos.
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ece = require('http_ece');
const webpush = require('web-push');

const results = [];
const check = (desc, cond, info = '') => results.push({ desc, pass: !!cond, info });
const vapidKeys = webpush.generateVAPIDKeys();
const env = { SUPABASE_URL: 'https://demo.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', VAPID_PUBLIC_KEY: vapidKeys.publicKey, VAPID_PRIVATE_KEY: vapidKeys.privateKey, VAPID_SUBJECT: 'mailto:equipo@conectard.do' };
let handler = null;
globalThis.Deno = { env: { get: (n) => env[n] }, serve: (fn) => { handler = fn; } };

const b64u = (b) => Buffer.from(b).toString('base64url');
function device(endpoint) {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, json: { endpoint, expirationTime: null, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) } } };
}

// ---------- estado
let db, net;
const reset = () => {
  db = { subs: [], nextId: 1, notifications: [{ id: 50, user_id: 'u1', title: 'Tu reporte pasó a En proceso', body: 'La brigada va mañana', link: '/reportes/r1', read_at: null }, { id: 51, user_id: 'u1', title: 'Leída', body: null, link: null, read_at: '2026-12-01' }], projectUrl: null };
  net = { pushes: [], pushStatus: {}, devices: {} };
};
const users = { 'Bearer jwt-ana': { id: 'u1', email: 'ana@x.do' }, 'Bearer jwt-luis': { id: 'u2', email: 'luis@x.do' } };
const json = (d, s = 200) => new Response(d === undefined ? null : JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });

function filterRows(rows, params) {
  let out = rows;
  for (const [k, v] of params) {
    if (['select', 'order', 'offset', 'limit', 'on_conflict', 'columns'].includes(k)) continue;
    if (v.startsWith('eq.')) out = out.filter((r) => String(r[k]) === decodeURIComponent(v.slice(3)));
    else if (v.startsWith('in.(')) { const set = v.slice(4, -1).split(',').map((x) => x.replace(/"/g, '')); out = out.filter((r) => set.includes(String(r[k]))); }
  }
  const order = params.get('order');
  if (order) { const [col, dir] = order.split('.'); out = [...out].sort((a, b) => (a[col] < b[col] ? -1 : 1) * (dir === 'desc' ? -1 : 1)); }
  const offset = Number(params.get('offset') ?? 0); const limit = params.get('limit');
  out = out.slice(offset, limit ? offset + Number(limit) : undefined);
  return out;
}

globalThis.fetch = async (input, init = {}) => {
  const req = input instanceof Request ? input : new Request(input, init);
  const url = new URL(req.url);
  const auth = req.headers.get('Authorization') ?? '';
  const bodyText = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.clone().text().catch(() => '');
  // Servicios de avisos de los navegadores
  if (url.hostname === 'fcm.googleapis.com' || url.hostname === 'updates.push.services.mozilla.com') {
    const dev = net.devices[req.url];
    const buf = Buffer.from(await req.arrayBuffer());
    let payload = null;
    try { payload = JSON.parse(ece.decrypt(buf, { version: 'aes128gcm', privateKey: dev.ecdh, authSecret: dev.auth }).toString()); } catch (e) { payload = { error: e.message }; }
    net.pushes.push({ url: req.url, payload, headers: Object.fromEntries(req.headers) });
    return new Response('', { status: net.pushStatus[req.url] ?? 201 });
  }
  if (url.pathname === '/auth/v1/user') return users[auth] ? json(users[auth]) : json({ message: 'invalid' }, 401);
  const service = auth === 'Bearer service';
  if (url.pathname === '/rest/v1/rpc/push_secret_matches') return json(JSON.parse(bodyText).secret === 's'.repeat(64));
  if (url.pathname === '/rest/v1/rpc/remember_project_url') { db.projectUrl = JSON.parse(bodyText).url; return json(null); }
  if (!service) return json({ message: 'solo service_role en esta prueba' }, 403);
  const params = url.searchParams;
  if (url.pathname === '/rest/v1/notifications') {
    const rows = filterRows(db.notifications, params);
    const single = (req.headers.get('accept') ?? '').includes('vnd.pgrst.object');
    return single ? (rows.length ? json(rows[0]) : json(null, 406)) : json(rows);
  }
  if (url.pathname === '/rest/v1/push_subscriptions') {
    if (req.method === 'GET') return json(filterRows(db.subs, params));
    if (req.method === 'POST') {
      const rows = [].concat(JSON.parse(bodyText));
      for (const row of rows) {
        const existing = db.subs.find((s) => s.endpoint === row.endpoint);
        if (existing) Object.assign(existing, row);
        else db.subs.push({ id: db.nextId++, created_at: new Date(Date.now() + db.nextId).toISOString(), failures: 0, last_success_at: null, ...row });
      }
      return json(null, 201);
    }
    if (req.method === 'PATCH') { const patch = JSON.parse(bodyText); for (const r of filterRows(db.subs, params)) Object.assign(r, patch); return json(null, 204); }
    if (req.method === 'DELETE') { const gone = new Set(filterRows(db.subs, params).map((r) => r.id)); db.subs = db.subs.filter((r) => !gone.has(r.id)); return json(null, 204); }
  }
  throw new Error('URL inesperada ' + req.method + ' ' + req.url);
};

const call = async ({ method = 'POST', headers = {}, body } = {}) => {
  const res = await handler(new Request('https://demo.supabase.co/functions/v1/send-push', { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) }));
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
};
const subscribe = (jwt, dev) => call({ headers: { Authorization: jwt, 'User-Agent': 'Chrome de prueba' }, body: { action: 'subscribe', subscription: dev.json } });

await import('./.dist/sendpush.mjs');

// GET clave pública
reset();
let r = await call({ method: 'GET' });
check('GET da la clave pública VAPID (sin sesión)', r.status === 200 && r.data.publicKey === vapidKeys.publicKey);
r = await call({ method: 'OPTIONS' });
check('CORS permite GET y POST', r.status === 200 && /GET/.test(r.headers.get('Access-Control-Allow-Methods')));

// Suscribir
reset();
const movil = device('https://fcm.googleapis.com/fcm/send/ana-movil'); net.devices[movil.json.endpoint] = movil;
const pc = device('https://updates.push.services.mozilla.com/wpush/v2/ana-pc'); net.devices[pc.json.endpoint] = pc;
r = await subscribe('Bearer jwt-ana', movil);
check('Ana suscribe su teléfono', r.status === 200 && db.subs.length === 1 && db.subs[0].user_id === 'u1' && db.subs[0].user_agent === 'Chrome de prueba', JSON.stringify(r.data));
check('…y la función guarda la dirección del proyecto para el disparador', db.projectUrl === 'https://demo.supabase.co');
await subscribe('Bearer jwt-ana', pc);
await subscribe('Bearer jwt-ana', movil);
check('Suscribir dos veces el mismo dispositivo no lo duplica', db.subs.length === 2);
r = await call({ headers: { Authorization: 'Bearer jwt-ana' }, body: { action: 'subscribe', subscription: { endpoint: 'http://inseguro.com/x', keys: movil.json.keys } } });
check('Rechaza suscripciones inválidas (sin https)', r.status === 400 && db.subs.length === 2);
r = await call({ headers: { Authorization: 'Bearer jwt-ana' }, body: { action: 'subscribe', subscription: { endpoint: movil.json.endpoint, keys: { p256dh: 'corta', auth: 'x' } } } });
check('Rechaza claves rotas', r.status === 400);
r = await call({ body: { action: 'subscribe', subscription: movil.json } });
check('Sin sesión no puede suscribir', r.status === 401);
r = await call({ headers: { Authorization: 'Bearer jwt-falso' }, body: { action: 'test' } });
check('Sesión falsa → 401', r.status === 401);

// Aviso de prueba
r = await call({ headers: { Authorization: 'Bearer jwt-ana' }, body: { action: 'test' } });
check('Prueba: llega a los 2 dispositivos de Ana', r.status === 200 && r.data.sent === 2 && net.pushes.length === 2, JSON.stringify(r.data));
check('Prueba: cada dispositivo lo descifra con su clave (Chrome y Firefox)', net.pushes.every((p) => p.payload?.notification?.title === 'Avisos activados'), JSON.stringify(net.pushes.map((p) => p.payload)));
check('Prueba: VAPID con k = clave pública y alta prioridad', net.pushes.every((p) => p.headers.authorization.includes(`k=${vapidKeys.publicKey}`) && p.headers.urgency === 'high'));
check('Prueba: marca la última entrega', db.subs.every((s) => s.last_success_at));
const luisDev = device('https://fcm.googleapis.com/fcm/send/luis'); net.devices[luisDev.json.endpoint] = luisDev;
r = await call({ headers: { Authorization: 'Bearer jwt-luis' }, body: { action: 'test' } });
check('Prueba sin dispositivos → 409 con explicación', r.status === 409 && /todavía no tiene/.test(r.data.error));

// Llamada del disparador
net.pushes = [];
r = await call({ headers: { 'x-push-secret': 's'.repeat(64) }, body: { notification_id: 50 } });
check('Disparador: envía la notificación a los dispositivos de su dueña', r.status === 200 && r.data.sent === 2 && net.pushes.length === 2, JSON.stringify(r.data));
const p = net.pushes[0].payload.notification;
check('Disparador: título, texto y al tocar abre el reporte', p.title === 'Tu reporte pasó a En proceso' && p.body === 'La brigada va mañana' && p.data.onActionClick.default.url === '/reportes/r1' && p.tag === 'crd-50');
r = await call({ headers: { 'x-push-secret': 'malo' }, body: { notification_id: 50 } });
check('Disparador con secreto malo → 401', r.status === 401);
net.pushes = [];
r = await call({ headers: { 'x-push-secret': 's'.repeat(64) }, body: { notification_id: 51 } });
check('No envía notificaciones ya leídas', r.status === 200 && net.pushes.length === 0);
r = await call({ headers: { 'x-push-secret': 's'.repeat(64) }, body: { notification_id: 999 } });
check('Notificación que no existe → nada, sin error', r.status === 200 && r.data.sent === 0);
r = await call({ headers: { 'x-push-secret': 's'.repeat(64) }, body: { notification_id: 'abc' } });
check('Id inválido → 400', r.status === 400);

// Dispositivos vencidos y fallos
net.pushStatus[pc.json.endpoint] = 410;
r = await call({ headers: { 'x-push-secret': 's'.repeat(64) }, body: { notification_id: 50 } });
check('410: borra el dispositivo vencido y sigue con el otro', r.data.sent === 1 && r.data.removed === 1 && db.subs.length === 1 && db.subs[0].endpoint === movil.json.endpoint, JSON.stringify(r.data));
net.pushStatus[movil.json.endpoint] = 500;
await call({ headers: { 'x-push-secret': 's'.repeat(64) }, body: { notification_id: 50 } });
check('500: no lo borra, cuenta el fallo', db.subs.length === 1 && db.subs[0].failures === 1);
delete net.pushStatus[movil.json.endpoint];
await call({ headers: { 'x-push-secret': 's'.repeat(64) }, body: { notification_id: 50 } });
check('Una entrega buena pone los fallos en cero', db.subs[0].failures === 0);
db.subs[0].failures = 19; net.pushStatus[movil.json.endpoint] = 500;
await call({ headers: { 'x-push-secret': 's'.repeat(64) }, body: { notification_id: 50 } });
check('Con 20 fallos seguidos se descarta', db.subs.length === 0);
delete net.pushStatus[movil.json.endpoint];

// Equipo compartido: el mismo navegador pasa a otra cuenta
reset(); net.devices[movil.json.endpoint] = movil;
await subscribe('Bearer jwt-ana', movil);
await subscribe('Bearer jwt-luis', movil);
check('Equipo compartido: el dispositivo pasa a la cuenta que lo activó después', db.subs.length === 1 && db.subs[0].user_id === 'u2');

// Desuscribir
r = await call({ headers: { Authorization: 'Bearer jwt-ana' }, body: { action: 'unsubscribe', endpoint: movil.json.endpoint } });
check('Ana no puede quitar el dispositivo que ahora es de Luis', db.subs.length === 1);
r = await call({ headers: { Authorization: 'Bearer jwt-luis' }, body: { action: 'unsubscribe', endpoint: movil.json.endpoint } });
check('Luis lo quita', r.status === 200 && db.subs.length === 0);

// Máximo de 10 dispositivos
reset();
for (let i = 0; i < 12; i++) { const d = device(`https://fcm.googleapis.com/fcm/send/d${i}`); net.devices[d.json.endpoint] = d; await subscribe('Bearer jwt-ana', d); }
check('Máximo 10 dispositivos por persona (se quitan los más viejos)', db.subs.length === 10 && !db.subs.some((s) => s.endpoint.endsWith('/d0') || s.endpoint.endsWith('/d1')), `${db.subs.length}`);

// Sin claves VAPID
delete env.VAPID_PRIVATE_KEY;
r = await call({ method: 'GET' });
check('Sin claves VAPID: GET → 503 (la app sigue con avisos con la app abierta)', r.status === 503);
r = await call({ headers: { Authorization: 'Bearer jwt-ana' }, body: { action: 'test' } });
check('Sin claves VAPID: POST → 503', r.status === 503);
env.VAPID_PRIVATE_KEY = vapidKeys.privateKey;
r = await call({ headers: { Authorization: 'Bearer jwt-ana' }, body: 'no es json' });
check('Cuerpo inválido → 400', r.status === 400);
r = await call({ headers: { Authorization: 'Bearer jwt-ana' }, body: { action: 'borrar-todo' } });
check('Acción desconocida → 400', r.status === 400);
r = await call({ method: 'PUT', body: {} });
check('PUT → 405', r.status === 405);

const fails = results.filter((x) => !x.pass);
for (const x of results) console.log(x.pass ? 'OK ' : 'FALLA', x.desc, x.pass ? '' : x.info);
console.log(`\n${results.length - fails.length}/${results.length} pasan`);
process.exit(fails.length ? 1 : 0);
