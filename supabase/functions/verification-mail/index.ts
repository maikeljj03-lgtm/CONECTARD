// RF-06: correos de la verificación de organizaciones e instituciones (Supabase Edge Function, Deno).
//
// La app la llama (con la sesión de quien actúa) justo después de:
//   - event "submitted": la organización envió su solicitud → correo a cada administrador
//     con los datos y el enlace para revisarla, y acuse de recibo a la organización.
//   - event "reviewed": un administrador la aprobó o rechazó → correo a la organización con el resultado.
// Cada correo sale una sola vez (marcas admin_mailed_at / result_mailed_at, migración 20261209200000).
//
// Usa la misma clave de Resend que el resumen semanal (RESEND_API_KEY; remitente DIGEST_FROM si existe).
// Para activarla: supabase functions deploy verification-mail
// Ojo: sin dominio verificado en Resend (modo de prueba) solo se puede enviar al correo dueño de la
// cuenta de Resend; en ese caso el aviso a la administración se manda a ese correo, y la respuesta
// a la organización no sale (le queda el aviso dentro de la app).

import { createClient } from 'npm:@supabase/supabase-js@2';
import { CORS_HEADERS, jsonResponse } from '../_shared/conectard-ai.ts';
import { RESEND_TEST_FROM, cleanAppUrl, resendSandboxOwner } from '../_shared/digest.ts';
import {
  renderAdminNewRequest, renderApplicantReceived, renderApplicantResult,
  type Mail, type VerificationMailRequest,
} from '../_shared/verification-mail.ts';

const serviceClient = () =>
  createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
    auth: { persistSession: false, autoRefreshToken: false },
  });

type SendResult = { ok: true } | { ok: false; status: number; message: string };

async function sendEmail(apiKey: string, from: string, to: string, mail: Mail): Promise<SendResult> {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject: mail.subject, html: mail.html, text: mail.text }),
    signal: AbortSignal.timeout(20_000),
  }).catch((error: unknown) => error as Error);
  if (response instanceof Error) return { ok: false, status: 0, message: response.message };
  if (response.ok) return { ok: true };
  const payload = (await response.json().catch(() => null)) as { message?: string } | null;
  return { ok: false, status: response.status, message: payload?.message ?? '' };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (request.method !== 'POST') return jsonResponse({ error: 'Método no permitido.' }, 405);

  const authorization = request.headers.get('Authorization') ?? '';
  if (!authorization.startsWith('Bearer ')) return jsonResponse({ error: 'No autorizado.' }, 401);
  const body = (await request.json().catch(() => null)) as { requestId?: unknown; event?: unknown } | null;
  const requestId = typeof body?.requestId === 'string' ? body.requestId : '';
  const event = body?.event;
  if (!UUID.test(requestId) || (event !== 'submitted' && event !== 'reviewed')) {
    return jsonResponse({ error: 'Solicitud no válida.' }, 400);
  }

  const userClient = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  const user = userData?.user;
  if (userError || !user) return jsonResponse({ error: 'Inicia sesión para continuar.' }, 401);

  const apiKey = Deno.env.get('RESEND_API_KEY');
  if (!apiKey) return jsonResponse({ sent: 0, skipped: 'Los correos no están activados: falta configurar la clave de Resend.' });
  const from = Deno.env.get('DIGEST_FROM')?.trim() || RESEND_TEST_FROM;
  const appUrl = cleanAppUrl(Deno.env.get('APP_URL')) || cleanAppUrl(request.headers.get('Origin'));
  const supabase = serviceClient();

  const { data: row, error: rowError } = await supabase
    .from('verification_requests')
    .select('id, user_id, requested_role, organization_name, organization_type, rnc, contact_name, coverage_area, document_paths, status, review_notes, admin_mailed_at, result_mailed_at')
    .eq('id', requestId)
    .maybeSingle();
  if (rowError) return jsonResponse({ error: 'No se pudo leer la solicitud.' }, 500);
  if (!row) return jsonResponse({ error: 'La solicitud no existe.' }, 404);
  const req = row as VerificationMailRequest & { user_id: string; admin_mailed_at: string | null; result_mailed_at: string | null };

  const emailOf = async (id: string): Promise<{ email: string; name: string } | null> => {
    const { data } = await supabase.auth.admin.getUserById(id);
    const email = data?.user?.email;
    if (!email) return null;
    const { data: profile } = await supabase.from('profiles').select('full_name').eq('id', id).maybeSingle();
    return { email, name: (profile as { full_name?: string | null } | null)?.full_name || email.split('@')[0] };
  };

  /** Marca el correo como enviado; si otra llamada ya lo marcó, no se repite. */
  const claim = async (column: 'admin_mailed_at' | 'result_mailed_at'): Promise<boolean> => {
    const { data } = await supabase.from('verification_requests')
      .update({ [column]: new Date().toISOString() }).eq('id', req.id).is(column, null).select('id');
    return Array.isArray(data) && data.length > 0;
  };
  const release = (column: 'admin_mailed_at' | 'result_mailed_at') =>
    supabase.from('verification_requests').update({ [column]: null }).eq('id', req.id);

  // ---- La organización envió su solicitud.
  if (event === 'submitted') {
    if (req.user_id !== user.id) return jsonResponse({ error: 'Esta solicitud no es tuya.' }, 403);
    if (req.status !== 'pending') return jsonResponse({ sent: 0, skipped: 'La solicitud ya fue revisada.' });
    if (!(await claim('admin_mailed_at'))) return jsonResponse({ sent: 0, skipped: 'Ya se avisó a la administración.' });

    const applicant = (await emailOf(req.user_id)) ?? { email: user.email ?? '', name: user.email ?? 'Alguien' };
    const { data: admins } = await supabase.from('profiles').select('id').eq('role', 'administrator');
    const adminMails = (await Promise.all(((admins ?? []) as Array<{ id: string }>).map((a) => emailOf(a.id))))
      .filter((a): a is { email: string; name: string } => !!a && a.email.toLowerCase() !== applicant.email.toLowerCase());
    const mail = renderAdminNewRequest(req, applicant, appUrl);

    let sent = 0;
    let sandboxOwner: string | null = null;
    const failures: string[] = [];
    for (const admin of adminMails) {
      const result = await sendEmail(apiKey, from, admin.email, mail);
      if (result.ok) { sent++; continue; }
      sandboxOwner = sandboxOwner ?? resendSandboxOwner(result.message);
      failures.push(`${result.status} ${result.message.slice(0, 160)}`);
    }
    // Resend en modo de prueba: el aviso va al único correo permitido (el dueño de la cuenta de Resend).
    let sandbox = false;
    if (!sent && sandboxOwner) {
      const retry = await sendEmail(apiKey, from, sandboxOwner, mail);
      if (retry.ok) { sent = 1; sandbox = true; }
    }
    if (!sent && adminMails.length) {
      await release('admin_mailed_at');
      console.error('No se pudo avisar a la administración', failures.slice(0, 5));
    }

    // Acuse de recibo a la organización (si Resend lo permite).
    let applicantMailed = false;
    if (applicant.email) {
      const receipt = await sendEmail(apiKey, from, applicant.email, renderApplicantReceived(req, applicant.name, appUrl));
      applicantMailed = receipt.ok;
    }
    return jsonResponse({ sent, admins: adminMails.length, sandbox, applicantMailed });
  }

  // ---- Un administrador la revisó.
  const { data: isAdmin } = await userClient.rpc('is_admin');
  if (isAdmin !== true) return jsonResponse({ error: 'Solo la administración puede avisar el resultado.' }, 403);
  if (req.status === 'pending') return jsonResponse({ error: 'La solicitud todavía no se ha revisado.' }, 409);
  if (!(await claim('result_mailed_at'))) return jsonResponse({ sent: 0, skipped: 'Ya se avisó a la organización.' });

  const applicant = await emailOf(req.user_id);
  if (!applicant) {
    await release('result_mailed_at');
    return jsonResponse({ sent: 0, skipped: 'La cuenta no tiene correo.' });
  }
  const result = await sendEmail(apiKey, from, applicant.email, renderApplicantResult(req, applicant.name, appUrl));
  if (result.ok) return jsonResponse({ sent: 1, to: applicant.email });
  await release('result_mailed_at');
  const sandbox = !!resendSandboxOwner(result.message);
  console.error('No se pudo avisar a la organización', result.status, result.message.slice(0, 300));
  return jsonResponse({ sent: 0, sandbox });
});
