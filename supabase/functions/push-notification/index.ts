// RF-34: envía la notificación nueva a cada suscripción Web Push de su destinatario.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const required = (name: string): string => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Falta configurar ${name}`);
  return value;
};

Deno.serve(async (request) => {
  if (request.method !== 'POST') return new Response('Método no permitido', { status: 405 });
  const secret = Deno.env.get('PUSH_WEBHOOK_SECRET');
  if (!secret || request.headers.get('x-push-secret') !== secret) return new Response('No autorizado', { status: 401 });
  try {
    const payload = await request.json();
    const row = payload?.record;
    if (!row || typeof row.user_id !== 'string' || typeof row.title !== 'string') return new Response('Evento inválido', { status: 400 });
    const supabase = createClient(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
    const { data, error } = await supabase.from('push_subscriptions').select('endpoint,p256dh,auth').eq('user_id', row.user_id);
    if (error) throw error;
    webpush.setVapidDetails(required('VAPID_SUBJECT'), required('VAPID_PUBLIC_KEY'), required('VAPID_PRIVATE_KEY'));
    const notification = JSON.stringify({
      notification: {
        title: row.title,
        body: row.body ?? '',
        icon: '/assets/icon/favicon.png',
        tag: `conectard-${row.id}`,
        data: { onActionClick: { default: { operation: 'openWindow', url: row.link ?? '/notificaciones' } } },
      },
    });
    const stale: string[] = [];
    await Promise.all((data ?? []).map(async (subscription) => {
      try {
        await webpush.sendNotification({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } }, notification);
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) stale.push(subscription.endpoint);
        else console.error('Falló entrega Web Push', status ?? 'error');
      }
    }));
    if (stale.length) await supabase.from('push_subscriptions').delete().in('endpoint', stale);
    return Response.json({ sent: (data?.length ?? 0) - stale.length });
  } catch (error) {
    console.error('Falló el envío push', error instanceof Error ? error.message : 'error desconocido');
    return new Response('No se pudo procesar el evento push', { status: 500 });
  }
});
