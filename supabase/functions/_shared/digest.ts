// Resumen semanal por correo (RF-35): armado del correo y reglas de envío.
// No importa nada: se puede probar con Node y se usa desde la función weekly-digest.

export interface DigestRow {
  user_id: string;
  email: string;
  full_name: string | null;
  province: string | null;
  new_reports: number;
  resolved_reports: number;
  my_updates: number;
  upcoming_events: number;
  points_week: number;
}

/** Remitente de pruebas de Resend: funciona sin dominio propio, pero solo envía al correo dueño de la cuenta de Resend. */
export const RESEND_TEST_FROM = 'ConectaRD <onboarding@resend.dev>';

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Sin novedades no se envía nada (no molestar). */
export function hasNews(row: DigestRow): boolean {
  return row.new_reports > 0 || row.resolved_reports > 0 || row.my_updates > 0 || row.upcoming_events > 0;
}

/** Dirección de la app sin barra final; vacía si no es una URL http(s) válida. */
export function cleanAppUrl(value: string | null | undefined): string {
  const text = (value ?? '').trim().replace(/\/+$/, '');
  try {
    const url = new URL(text);
    return url.protocol === 'https:' || url.protocol === 'http:' ? text : '';
  } catch {
    return '';
  }
}

export function renderDigest(row: DigestRow, appUrl: string, test = false): { subject: string; html: string; text: string } {
  const firstName = (row.full_name || 'vecino').trim().split(/\s+/)[0] || 'vecino';
  const name = escapeHtml(firstName);
  const zone = escapeHtml(row.province || 'todo el país');
  const lines = [
    `${plural(row.new_reports, 'reporte nuevo', 'reportes nuevos')} en ${zone}`,
    `${plural(row.resolved_reports, 'problema resuelto', 'problemas resueltos')} en ${zone}`,
    `${plural(row.my_updates, 'novedad', 'novedades')} en tus reportes`,
    `${plural(row.upcoming_events, 'jornada próxima', 'jornadas próximas')} para sumarte`,
  ];
  if (row.points_week > 0) lines.push(`Ganaste ${row.points_week} puntos esta semana`);
  const baseSubject = row.resolved_reports > 0
    ? `Tu semana en ConectaRD: ${plural(row.resolved_reports, 'problema resuelto', 'problemas resueltos')}`
    : 'Tu semana en ConectaRD';
  const subject = test ? `[Prueba] ${baseSubject}` : baseSubject;
  const link = appUrl ? `${appUrl}/inicio` : '';
  const button = link
    ? `<a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#13282b;color:#ffffff;text-decoration:none;font-weight:bold">Abrir ConectaRD</a>`
    : '';
  const testNote = test
    ? '<p style="margin:0 0 14px;padding:10px 12px;border-radius:10px;background:#fff4d6;color:#6b4e00;font-size:13px">Correo de prueba enviado desde la consola de administración.</p>'
    : '';
  const html = `<!doctype html><html lang="es"><body style="margin:0;background:#fbfaf7;font-family:Arial,Helvetica,sans-serif;color:#13282b">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
    <table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border:1px solid #e6e2d9;border-radius:20px" cellpadding="0" cellspacing="0">
      <tr><td style="padding:28px 28px 8px">${testNote}<p style="margin:0;color:#00766f;font-weight:bold;font-size:13px;letter-spacing:.5px;text-transform:uppercase">Resumen semanal</p>
        <h1 style="margin:8px 0 0;font-size:24px">Hola, ${name}</h1>
        <p style="margin:8px 0 0;color:#4a5b5d;font-size:15px">Esto pasó en tu comunidad durante los últimos 7 días:</p></td></tr>
      <tr><td style="padding:12px 28px">${lines.map((line) => `<p style="margin:0 0 10px;padding:12px 14px;border-radius:12px;background:#f2f7f6;font-size:15px">${line}</p>`).join('')}</td></tr>
      <tr><td style="padding:8px 28px 28px">${button}
        <p style="margin:18px 0 0;color:#5f6b69;font-size:12px">Recibes este correo porque activaste el resumen semanal. Puedes desactivarlo en tu perfil, en “Privacidad y avisos”.</p></td></tr>
    </table></td></tr></table></body></html>`;
  const plainLines = lines.map((line) => line.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"));
  const text = [
    test ? '[Correo de prueba]\n' : '',
    `Hola, ${firstName}\n`,
    'Esto pasó en tu comunidad durante los últimos 7 días:',
    ...plainLines.map((line) => `- ${line}`),
    link ? `\nAbrir ConectaRD: ${link}` : '',
    '\nPuedes desactivar este resumen en tu perfil, en "Privacidad y avisos".',
  ].filter(Boolean).join('\n');
  return { subject, html, text };
}

/**
 * Resend sin dominio propio (modo de prueba) solo deja enviar al correo con el que se creó la cuenta
 * de Resend, y lo dice en el error: «…to your own email address (dueño@correo.com)…». Devuelve ese correo.
 */
export function resendSandboxOwner(message: string): string | null {
  const match = /own email address \(([^()\s]+@[^()\s]+)\)/i.exec(message);
  return match ? match[1].trim().toLowerCase() : null;
}

/** Explica en español un error de Resend para quien prueba desde la consola. */
export function resendErrorMessage(status: number, message: string): string {
  if (/only send testing emails to your own email/i.test(message)) {
    return 'Resend está en modo de prueba: solo puede enviar al correo con el que creaste la cuenta de Resend. Usa ese correo en tu cuenta de administrador o verifica un dominio en Resend.';
  }
  if (/domain is not verified|verify a domain/i.test(message)) {
    return 'El dominio del remitente no está verificado en Resend. Verifícalo o quita DIGEST_FROM para usar el remitente de pruebas.';
  }
  if (status === 401 || status === 403 || /api key/i.test(message)) return 'La clave de Resend no es válida. Revisa RESEND_API_KEY en los secretos de Supabase.';
  if (status === 429) return 'Resend recibió demasiados envíos seguidos. Inténtalo en un minuto.';
  return 'Resend no pudo enviar el correo. Inténtalo de nuevo.';
}
