// RF-35: resumen semanal por correo (Supabase Edge Function, Deno).
//
// Envía a cada persona que lo aceptó un correo con lo que pasó en su provincia y en sus reportes
// durante la semana (lee public.weekly_digest_rows() con la clave de servicio).
//
// Dos formas de llamarla:
//   - La tarea programada de cada lunes (pg_cron, migración 20261206000000): manda el encabezado
//     x-cron-secret con el secreto guardado en Vault ("digest_cron_secret"). Envía a todos.
//   - Un administrador desde la consola ("Enviarme un resumen de prueba"): con su sesión.
//     Solo le envía a él, aunque no haya novedades.
//
// Para activarla (una sola vez):
//   1. supabase secrets set RESEND_API_KEY=re_xxx
//      (opcionales: DIGEST_FROM="ConectaRD <resumen@tu-dominio.do>" y APP_URL=https://tu-app)
//   2. supabase functions deploy weekly-digest --no-verify-jwt
// Sin DIGEST_FROM usa el remitente de pruebas de Resend, que solo envía al correo dueño de la cuenta de Resend.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { CORS_HEADERS, jsonResponse } from '../_shared/conectard-ai.ts';
import { RESEND_TEST_FROM, cleanAppUrl, hasNews, renderDigest, resendErrorMessage, resendSandboxOwner, type DigestRow } from '../_shared/digest.ts';

const serviceClient = () =>
  createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
    auth: { persistSession: false, autoRefreshToken: false },
  });

async function sendEmail(apiKey: string, from: string, to: string, mail: { subject: string; html: string; text: string }) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject: mail.subject, html: mail.html, text: mail.text }),
    signal: AbortSignal.timeout(20_000),
  });
  if (response.ok) return { ok: true as const };
  const payload = (await response.json().catch(() => null)) as { message?: string } | null;
  return { ok: false as const, status: response.status, message: payload?.message ?? '' };
}

const BATCH_SIZE = 100;

/** Envía varios correos en una sola petición (API de lotes de Resend). */
async function sendBatch(apiKey: string, from: string, items: Array<{ to: string; mail: { subject: string; html: string; text: string } }>) {
  const response = await fetch('https://api.resend.com/emails/batch', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(items.map(({ to, mail }) => ({ from, to: [to], subject: mail.subject, html: mail.html, text: mail.text }))),
    signal: AbortSignal.timeout(30_000),
  }).catch((error: unknown) => error as Error);
  if (response instanceof Error) return { ok: false as const, status: 0, message: response.message };
  if (response.ok) return { ok: true as const };
  const payload = (await response.json().catch(() => null)) as { message?: string } | null;
  return { ok: false as const, status: response.status, message: payload?.message ?? '' };
}

/** ¿El encabezado trae el secreto de la tarea programada? */
async function isCronCall(request: Request, supabase: ReturnType<typeof serviceClient>): Promise<boolean> {
  const secret = request.headers.get('x-cron-secret');
  if (!secret) return false;
  const fromEnv = Deno.env.get('CRON_SECRET');
  if (fromEnv && secret === fromEnv) return true;
  const { data } = await supabase.rpc('digest_secret_matches', { secret });
  return data === true;
}

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (request.method !== 'POST') return jsonResponse({ error: 'Método no permitido.' }, 405);

  const apiKey = Deno.env.get('RESEND_API_KEY');
  if (!apiKey) return jsonResponse({ error: 'El resumen semanal no está activado: falta configurar la clave de Resend.' }, 503);
  const from = Deno.env.get('DIGEST_FROM')?.trim() || RESEND_TEST_FROM;
  const supabase = serviceClient();

  // ---- Tarea programada: a todos los que lo aceptaron y tienen novedades.
  if (await isCronCall(request, supabase)) {
    const appUrl = cleanAppUrl(Deno.env.get('APP_URL'));
    const { data, error } = await supabase.rpc('weekly_digest_rows');
    if (error) return jsonResponse({ error: `Error leyendo el resumen: ${error.message}` }, 500);
    const rows = (data ?? []) as DigestRow[];
    const withNews = rows.filter(hasNews);
    const skipped = rows.length - withNews.length;
    let sent = 0;
    const failures: string[] = [];
    // Envío por lotes de Resend (hasta 100 correos por petición): cabe en el tiempo máximo de la función
    // aunque haya miles de personas. Entre lotes se espera un poco por el límite de 2 peticiones por segundo.
    for (let start = 0; start < withNews.length; start += BATCH_SIZE) {
      const batch = withNews.slice(start, start + BATCH_SIZE);
      const result = await sendBatch(apiKey, from, batch.map((row) => ({ to: row.email, mail: renderDigest(row, appUrl) })));
      if (result.ok) sent += batch.length;
      else failures.push(`lote ${start / BATCH_SIZE + 1} (${batch.length} correos): ${result.status} ${result.message.slice(0, 120)}`);
      if (start + BATCH_SIZE < withNews.length) await new Promise((resolve) => setTimeout(resolve, 600));
    }
    if (failures.length) console.error('Resumen semanal con fallos', failures.slice(0, 20));
    return jsonResponse({ candidates: rows.length, sent, skipped, failed: rows.length - skipped - sent });
  }

  // ---- Prueba desde la consola: solo el administrador que la pide.
  const authorization = request.headers.get('Authorization') ?? '';
  if (!authorization.startsWith('Bearer ')) return jsonResponse({ error: 'No autorizado.' }, 401);
  const userClient = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  const user = userData?.user;
  if (userError || !user) return jsonResponse({ error: 'Inicia sesión para continuar.' }, 401);
  const { data: admin } = await userClient.rpc('is_admin');
  if (admin !== true) return jsonResponse({ error: 'Solo la administración puede enviar resúmenes de prueba.' }, 403);

  // Deja anotada la dirección del proyecto para la tarea programada de los lunes (Vault).
  const projectUrl = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
  if (projectUrl) {
    const { error: urlError } = await supabase.rpc('remember_project_url', { url: projectUrl });
    if (urlError) console.error('No se pudo guardar la dirección del proyecto', urlError.message);
  }

  const { data, error } = await supabase.rpc('weekly_digest_rows');
  if (error) return jsonResponse({ error: `Error leyendo el resumen: ${error.message}` }, 500);
  const row = ((data ?? []) as DigestRow[]).find((item) => item.user_id === user.id);
  if (!row) {
    return jsonResponse({ error: 'Activa “Resumen semanal por correo” en tu perfil (Privacidad y avisos) y confirma tu correo para recibirlo.' }, 409);
  }
  const appUrl = cleanAppUrl(Deno.env.get('APP_URL')) || cleanAppUrl(request.headers.get('Origin'));
  const mail = renderDigest(row, appUrl, true);
  const result = await sendEmail(apiKey, from, row.email, mail);
  if (!result.ok) {
    // Resend en modo de prueba: la prueba se manda al correo dueño de la cuenta de Resend (el único permitido).
    const owner = resendSandboxOwner(result.message);
    if (owner && owner !== row.email.toLowerCase()) {
      const retry = await sendEmail(apiKey, from, owner, mail);
      if (retry.ok) return jsonResponse({ sent: 1, to: owner, sandbox: true });
    }
    console.error('Resend respondió con error', result.status, result.message.slice(0, 300));
    return jsonResponse({ error: resendErrorMessage(result.status, result.message) }, 502);
  }
  return jsonResponse({ sent: 1, to: row.email });
});
