// Web Push (RF-34): enviar avisos a teléfonos y computadoras aunque la app esté cerrada.
//
// Implementa los estándares con WebCrypto (sin librerías, funciona en Deno y en Node 20+):
//   - RFC 8291: cifrado del mensaje para el navegador (aes128gcm).
//   - RFC 8292: VAPID, la firma que identifica a ConectaRD ante el servicio de avisos del navegador.
// Las claves VAPID se generan una sola vez con scripts/setup-push.mjs y viven como secretos de Supabase.

export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string; // clave pública del navegador (base64url, 65 bytes sin comprimir)
  auth: string; // secreto de autenticación del navegador (base64url, 16 bytes)
}

export interface VapidKeys {
  publicKey: string; // base64url, 65 bytes (0x04 || x || y)
  privateKey: string; // base64url, 32 bytes (d)
  subject: string; // mailto: o https: de contacto
}

const encoder = new TextEncoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(text: string): Uint8Array {
  const clean = text.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, data));
}

/** HKDF de un solo bloque (todas las salidas de Web Push miden 32 bytes o menos). */
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, length);
}

/** ¿La suscripción tiene la forma correcta? (evita guardar o usar datos rotos) */
export function validSubscription(value: Partial<PushSubscriptionKeys> | null | undefined): value is PushSubscriptionKeys {
  if (!value || typeof value.endpoint !== 'string' || typeof value.p256dh !== 'string' || typeof value.auth !== 'string') return false;
  try {
    const url = new URL(value.endpoint);
    if (url.protocol !== 'https:') return false;
    const key = base64UrlDecode(value.p256dh);
    const auth = base64UrlDecode(value.auth);
    return key.length === 65 && key[0] === 4 && auth.length === 16;
  } catch {
    return false;
  }
}

/**
 * Cifra el mensaje para un navegador (RFC 8291, aes128gcm, un solo registro).
 * salt y la clave efímera se pueden pasar solo en pruebas.
 */
export async function encryptPayload(
  subscription: PushSubscriptionKeys,
  payload: Uint8Array,
  testing?: { salt?: Uint8Array; senderKeys?: CryptoKeyPair },
): Promise<Uint8Array> {
  const receiverPublic = base64UrlDecode(subscription.p256dh);
  const authSecret = base64UrlDecode(subscription.auth);
  const senderKeys = testing?.senderKeys
    ?? ((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair);
  const senderPublic = new Uint8Array(await crypto.subtle.exportKey('raw', senderKeys.publicKey));
  const receiverKey = await crypto.subtle.importKey('raw', receiverPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: receiverKey }, senderKeys.privateKey, 256));

  // IKM = HKDF(auth, ecdh, "WebPush: info" || 0 || ua_public || as_public, 32)
  const keyInfo = concat(encoder.encode('WebPush: info\0'), receiverPublic, senderPublic);
  const ikm = await hkdf(authSecret, shared, keyInfo, 32);
  const salt = testing?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode('Content-Encoding: nonce\0'), 12);

  // Un solo registro: contenido + delimitador 0x02 (último registro), sin relleno.
  const plaintext = concat(payload, new Uint8Array([2]));
  const recordSize = 4096;
  if (plaintext.length + 16 > recordSize) throw new Error('El aviso es demasiado largo.');
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, plaintext));

  const header = new Uint8Array(16 + 4 + 1 + senderPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, recordSize);
  header[20] = senderPublic.length;
  header.set(senderPublic, 21);
  return concat(header, cipher);
}

/** Firma VAPID (RFC 8292): JWT ES256 para el origen del servicio de avisos. */
export async function vapidAuthorization(endpoint: string, vapid: VapidKeys, now = Math.floor(Date.now() / 1000)): Promise<string> {
  const publicBytes = base64UrlDecode(vapid.publicKey);
  if (publicBytes.length !== 65 || publicBytes[0] !== 4) throw new Error('La clave pública VAPID no es válida.');
  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x: base64UrlEncode(publicBytes.slice(1, 33)),
    y: base64UrlEncode(publicBytes.slice(33, 65)),
    d: vapid.privateKey.trim(),
    ext: true,
  };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = base64UrlEncode(encoder.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: now + 12 * 3600, sub: vapid.subject })));
  const unsigned = `${header}.${claims}`;
  // WebCrypto devuelve la firma ya en formato r || s (64 bytes), que es el que pide JWT.
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(unsigned)));
  return `vapid t=${unsigned}.${base64UrlEncode(signature)}, k=${vapid.publicKey.trim()}`;
}

export type PushResult = { ok: true } | { ok: false; gone: boolean; status: number; message: string };

/** Envía un aviso. gone = el navegador ya no acepta avisos en esa suscripción (hay que borrarla). */
export async function sendPush(
  subscription: PushSubscriptionKeys,
  message: unknown,
  vapid: VapidKeys,
  options: { ttl?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high'; topic?: string; fetcher?: typeof fetch } = {},
): Promise<PushResult> {
  const body = await encryptPayload(subscription, encoder.encode(JSON.stringify(message)));
  const headers: Record<string, string> = {
    Authorization: await vapidAuthorization(subscription.endpoint, vapid),
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(options.ttl ?? 24 * 3600),
    Urgency: options.urgency ?? 'normal',
  };
  // Topic: si llegan varios avisos del mismo tema sin entregar, el servicio deja solo el último.
  if (options.topic && /^[A-Za-z0-9_-]{1,32}$/.test(options.topic)) headers['Topic'] = options.topic;
  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(subscription.endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    return { ok: false, gone: false, status: 0, message: error instanceof Error ? error.message : 'sin conexión' };
  }
  if (response.status >= 200 && response.status < 300) return { ok: true };
  const text = await response.text().catch(() => '');
  return { ok: false, gone: response.status === 404 || response.status === 410, status: response.status, message: text.slice(0, 200) };
}

/** Mensaje con el formato que entiende el service worker de Angular (abre la ruta al tocarlo). */
export function angularPushMessage(notice: { id: number | string; title: string; body: string | null; link: string | null }): unknown {
  const link = notice.link && notice.link.startsWith('/') && !notice.link.startsWith('//') ? notice.link : '/notificaciones';
  return {
    notification: {
      title: notice.title,
      body: notice.body ?? '',
      icon: '/assets/icon/icon-192.png',
      badge: '/assets/icon/icon-192.png',
      tag: `crd-${notice.id}`,
      lang: 'es-DO',
      data: {
        link,
        onActionClick: {
          default: { operation: 'navigateLastFocusedOrOpen', url: link },
        },
      },
    },
  };
}
