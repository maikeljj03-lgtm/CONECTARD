// Comprueba el cifrado y la firma VAPID contra las librerías de referencia (http_ece y web-push).
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ece = require('http_ece');
const webpush = require('web-push');
const lib = await import('./.dist/webpush.mjs');

const results = [];
const check = (desc, cond, info = '') => results.push({ desc, pass: !!cond, info });
const b64u = (buf) => Buffer.from(buf).toString('base64url');

function receiver() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc:123', p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) }, auth };
}

// 1) Cifrado: lo que cifro, http_ece lo descifra con la clave privada del "navegador".
for (const text of ['Hola', 'Tu reporte «Hoyo en la calle» pasó a En proceso — ¡ñandú! 🚧', 'x'.repeat(3000)]) {
  const r = receiver();
  const body = await lib.encryptPayload(r.sub, new TextEncoder().encode(text));
  let plain = null;
  try {
    plain = ece.decrypt(Buffer.from(body), { version: 'aes128gcm', privateKey: r.ecdh, authSecret: r.auth }).toString('utf8');
  } catch (e) { plain = 'ERROR ' + e.message; }
  check(`http_ece descifra un mensaje de ${text.length} caracteres`, plain === text, String(plain).slice(0, 80));
}

// 2) Con otra clave de navegador no se puede descifrar (el mensaje es solo para ese dispositivo).
{
  const a = receiver(); const b = receiver();
  const body = await lib.encryptPayload(a.sub, new TextEncoder().encode('secreto'));
  let failed = false;
  try { ece.decrypt(Buffer.from(body), { version: 'aes128gcm', privateKey: b.ecdh, authSecret: b.auth }); } catch { failed = true; }
  check('Otro dispositivo no puede descifrarlo', failed);
}

// 3) Cada envío usa sal y clave efímera nuevas.
{
  const r = receiver();
  const one = await lib.encryptPayload(r.sub, new TextEncoder().encode('igual'));
  const two = await lib.encryptPayload(r.sub, new TextEncoder().encode('igual'));
  check('Dos envíos del mismo texto no se parecen', Buffer.compare(Buffer.from(one), Buffer.from(two)) !== 0 && Buffer.compare(Buffer.from(one.slice(0, 16)), Buffer.from(two.slice(0, 16))) !== 0);
  check('Encabezado: rs = 4096 y clave de 65 bytes', new DataView(one.buffer, one.byteOffset).getUint32(16) === 4096 && one[20] === 65 && one[21] === 4);
}

// 4) Mensaje demasiado largo → error claro.
{
  const r = receiver();
  let msg = '';
  try { await lib.encryptPayload(r.sub, new Uint8Array(5000)); } catch (e) { msg = e.message; }
  check('Rechaza avisos de más de 4 KB', /demasiado largo/.test(msg));
}

// 5) VAPID con claves generadas por web-push: firma válida, audiencia = origen, vence en 12 h.
{
  const keys = webpush.generateVAPIDKeys();
  const vapid = { publicKey: keys.publicKey, privateKey: keys.privateKey, subject: 'mailto:equipo@conectard.do' };
  const now = 1_800_000_000;
  const header = await lib.vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', vapid, now);
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  check('Encabezado con el formato "vapid t=…, k=…"', !!m && m[2] === keys.publicKey, header.slice(0, 60));
  const [h, c, s] = m[1].split('.');
  const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
  check('aud es el origen del servicio y exp en 12 h', claims.aud === 'https://fcm.googleapis.com' && claims.exp === now + 43200 && claims.sub === 'mailto:equipo@conectard.do', JSON.stringify(claims));
  check('alg ES256', JSON.parse(Buffer.from(h, 'base64url').toString()).alg === 'ES256');
  const pub = Buffer.from(keys.publicKey, 'base64url');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) }, format: 'jwk' });
  const valid = crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  check('La firma se verifica con la clave pública', valid);
  const tampered = crypto.verify('sha256', Buffer.from(`${h}.${c}x`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  check('…y no sirve si se cambia el contenido', !tampered);
}

// 6) sendPush: encabezados correctos, y 404/410 = suscripción vencida.
{
  const keys = webpush.generateVAPIDKeys();
  const vapid = { publicKey: keys.publicKey, privateKey: keys.privateKey, subject: 'mailto:equipo@conectard.do' };
  const r = receiver();
  let seen;
  const fetcher = async (url, init) => { seen = { url, init }; return new Response('', { status: 201 }); };
  const res = await lib.sendPush(r.sub, lib.angularPushMessage({ id: 9, title: 'Título', body: null, link: '/reportes/abc' }), vapid, { fetcher, topic: 'reporte-abc', urgency: 'high' });
  check('sendPush ok con 201', res.ok === true);
  check('POST al endpoint con aes128gcm, TTL, Urgency y Topic', seen.url === r.sub.endpoint && seen.init.headers['Content-Encoding'] === 'aes128gcm' && seen.init.headers.TTL === '86400' && seen.init.headers.Urgency === 'high' && seen.init.headers.Topic === 'reporte-abc');
  const plain = JSON.parse(ece.decrypt(Buffer.from(seen.init.body), { version: 'aes128gcm', privateKey: r.ecdh, authSecret: r.auth }).toString());
  check('El aviso llega con el formato del service worker de Angular', plain.notification.title === 'Título' && plain.notification.data.onActionClick.default.url === '/reportes/abc' && plain.notification.data.onActionClick.default.operation === 'navigateLastFocusedOrOpen');
  for (const status of [404, 410]) {
    const gone = await lib.sendPush(r.sub, {}, vapid, { fetcher: async () => new Response('expired', { status }) });
    check(`${status} marca la suscripción como vencida`, gone.ok === false && gone.gone === true);
  }
  const busy = await lib.sendPush(r.sub, {}, vapid, { fetcher: async () => new Response('slow down', { status: 429 }) });
  check('429 no borra la suscripción', busy.ok === false && busy.gone === false);
  const down = await lib.sendPush(r.sub, {}, vapid, { fetcher: async () => { throw new Error('red caída'); } });
  check('Sin red no rompe ni borra', down.ok === false && down.gone === false && down.status === 0);
  check('Topic inválido no se envía', await (async () => { await lib.sendPush(r.sub, {}, vapid, { fetcher, topic: 'con espacios!' }); return !('Topic' in seen.init.headers); })());
}

// 7) Enlaces del aviso: solo rutas internas.
check('Enlace externo se cambia por /notificaciones', lib.angularPushMessage({ id: 1, title: 't', body: 'b', link: '//evil.com' }).notification.data.link === '/notificaciones');

// 8) validSubscription
{
  const r = receiver();
  check('Suscripción válida', lib.validSubscription(r.sub));
  check('Rechaza http, claves cortas o faltantes', !lib.validSubscription({ ...r.sub, endpoint: 'http://x.com' }) && !lib.validSubscription({ ...r.sub, auth: 'abc' }) && !lib.validSubscription({ ...r.sub, p256dh: r.sub.auth }) && !lib.validSubscription(null));
}

const fails = results.filter((x) => !x.pass);
for (const x of results) console.log(x.pass ? 'OK ' : 'FALLA', x.desc, x.pass ? '' : x.info);
console.log(`\n${results.length - fails.length}/${results.length} pasan`);
process.exit(fails.length ? 1 : 0);
