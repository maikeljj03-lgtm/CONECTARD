// RF-34: avisos con la app cerrada (Web Push), sin Firebase.
//
// Formas de llamarla:
//   GET                                   → clave pública VAPID (la app la necesita para suscribirse).
//   POST {action:'subscribe', subscription} con la sesión → guarda este dispositivo para la persona.
//   POST {action:'unsubscribe', endpoint}   con la sesión → lo quita.
//   POST {action:'test'}                    con la sesión → aviso de prueba a sus dispositivos.
//   POST {notification_id} con el encabezado x-push-secret → lo llama la base de datos al crear
//        una notificación (disparador notifications_push, migración 20261206010000).
//
// Para activarla (una sola vez), desde la carpeta del proyecto:
//   npm.cmd run push:setup      (genera las claves VAPID y las guarda como secretos de Supabase)
//   supabase functions deploy send-push --no-verify-jwt --use-api

import { createClient } from 'npm:@supabase/supabase-js@2';
import { CORS_HEADERS, jsonResponse } from '../_shared/conectard-ai.ts';
import { angularPushMessage, sendPush, validSubscription, type PushSubscriptionKeys, type VapidKeys } from '../_shared/webpush.ts';

const MAX_DEVICES = 10;
const CORS = { ...CORS_HEADERS, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
const json = (body: unknown, status = 200) => {
  const response = jsonResponse(body, status);
  response.headers.set('Access-Control-Allow-Methods', CORS['Access-Control-Allow-Methods']);
  return response;
};

function vapidKeys(): VapidKeys | null {
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY')?.trim();
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY')?.trim();
  if (!publicKey || !privateKey) return null;
  return { publicKey, privateKey, subject: Deno.env.get('VAPID_SUBJECT')?.trim() || 'mailto:soporte@conectard.do' };
}

const service = () =>
  createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
    auth: { persistSession: false, autoRefreshToken: false },
  });

type Service = ReturnType<typeof service>;
interface StoredSubscription extends PushSubscriptionKeys {
  id: number;
  failures: number;
}

/** Envía a todos los dispositivos de una persona; borra los vencidos y cuenta fallos. */
async function deliver(db: Service, userId: string, message: unknown, vapid: VapidKeys, topic?: string) {
  const { data, error } = await db.from('push_subscriptions').select('id, endpoint, p256dh, auth, failures').eq('user_id', userId);
  if (error) throw error;
  const subscriptions = (data ?? []) as StoredSubscription[];
  let sent = 0;
  let removed = 0;
  await Promise.all(subscriptions.map(async (subscription) => {
    const result = await sendPush(subscription, message, vapid, { topic, urgency: 'high' });
    if (result.ok) {
      sent++;
      await db.from('push_subscriptions').update({ last_success_at: new Date().toISOString(), failures: 0 }).eq('id', subscription.id);
      return;
    }
    // 404/410: el navegador anuló la suscripción. Con muchos fallos seguidos, también se descarta.
    if (result.gone || subscription.failures + 1 >= 20) {
      removed++;
      await db.from('push_subscriptions').delete().eq('id', subscription.id);
    } else {
      await db.from('push_subscriptions').update({ failures: subscription.failures + 1 }).eq('id', subscription.id);
    }
    console.error('Aviso push no entregado', result.status, result.message.slice(0, 120));
  }));
  return { devices: subscriptions.length, sent, removed };
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const vapid = vapidKeys();

  if (request.method === 'GET') {
    if (!vapid) return json({ error: 'Los avisos con la app cerrada no están activados todavía.' }, 503);
    return json({ publicKey: vapid.publicKey });
  }
  if (request.method !== 'POST') return json({ error: 'Método no permitido.' }, 405);
  if (!vapid) return json({ error: 'Los avisos con la app cerrada no están activados todavía.' }, 503);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ error: 'La solicitud no es válida.' }, 400);
  }
  const db = service();

  // ---- Llamada de la base de datos al crear una notificación.
  const secret = request.headers.get('x-push-secret');
  if (secret) {
    const { data: matches } = await db.rpc('push_secret_matches', { secret });
    if (matches !== true) return json({ error: 'No autorizado.' }, 401);
    const id = Number(body['notification_id']);
    if (!Number.isSafeInteger(id) || id <= 0) return json({ error: 'Falta la notificación.' }, 400);
    const { data: notice, error } = await db.from('notifications').select('id, user_id, title, body, link, read_at').eq('id', id).maybeSingle();
    if (error) return json({ error: error.message }, 500);
    if (!notice || notice.read_at) return json({ devices: 0, sent: 0, removed: 0 });
    const result = await deliver(db, notice.user_id as string, angularPushMessage(notice as { id: number; title: string; body: string | null; link: string | null }), vapid);
    return json(result);
  }

  // ---- Acciones de la persona con su sesión.
  const authorization = request.headers.get('Authorization') ?? '';
  if (!authorization.startsWith('Bearer ')) return json({ error: 'Inicia sesión para continuar.' }, 401);
  const userClient = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  const user = userData?.user;
  if (userError || !user) return json({ error: 'Inicia sesión para continuar.' }, 401);

  const action = body['action'];
  if (action === 'subscribe') {
    const raw = body['subscription'] as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
    const subscription = { endpoint: raw?.endpoint, p256dh: raw?.keys?.p256dh, auth: raw?.keys?.auth } as Partial<PushSubscriptionKeys>;
    if (!validSubscription(subscription)) return json({ error: 'La suscripción del navegador no es válida.' }, 400);
    const userAgent = (request.headers.get('User-Agent') ?? '').slice(0, 300) || null;
    // Si el dispositivo ya estaba con otra cuenta (equipo compartido), pasa a la cuenta actual.
    const { error } = await db.from('push_subscriptions').upsert(
      { user_id: user.id, endpoint: subscription.endpoint, p256dh: subscription.p256dh, auth: subscription.auth, user_agent: userAgent, failures: 0 },
      { onConflict: 'endpoint' },
    );
    if (error) return json({ error: 'No se pudo guardar este dispositivo.' }, 500);
    // Máximo de dispositivos por persona: se quitan los más viejos.
    const { data: extra } = await db.from('push_subscriptions').select('id').eq('user_id', user.id).order('created_at', { ascending: false }).range(MAX_DEVICES, MAX_DEVICES + 50);
    if (extra?.length) await db.from('push_subscriptions').delete().in('id', extra.map((row) => row.id));
    // La base de datos necesita la dirección del proyecto para pedir los envíos.
    const projectUrl = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
    if (projectUrl) {
      const { error: urlError } = await db.rpc('remember_project_url', { url: projectUrl });
      if (urlError) console.error('No se pudo guardar la dirección del proyecto', urlError.message);
    }
    return json({ subscribed: true });
  }

  if (action === 'unsubscribe') {
    const endpoint = body['endpoint'];
    if (typeof endpoint !== 'string' || !endpoint.startsWith('https://')) return json({ error: 'Falta el dispositivo.' }, 400);
    await db.from('push_subscriptions').delete().eq('user_id', user.id).eq('endpoint', endpoint);
    return json({ unsubscribed: true });
  }

  if (action === 'test') {
    const result = await deliver(db, user.id, angularPushMessage({
      id: `prueba-${Date.now()}`,
      title: 'Avisos activados',
      body: 'Así te avisaremos de los cambios en tus reportes, aunque ConectaRD esté cerrado.',
      link: '/notificaciones',
    }), vapid);
    if (!result.devices) return json({ error: 'Este dispositivo todavía no tiene los avisos activados.' }, 409);
    if (!result.sent) return json({ error: 'El navegador no aceptó el aviso. Desactiva y vuelve a activar los avisos.' }, 502);
    return json(result);
  }

  return json({ error: 'Acción no válida.' }, 400);
});
