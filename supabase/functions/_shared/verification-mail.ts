// Correos de la verificación de organizaciones e instituciones (RF-06).
// No importa nada: se prueba con Node y se usa desde la función verification-mail.
import { escapeHtml } from './digest.ts';

export interface VerificationMailRequest {
  id: string;
  requested_role: 'organization' | 'institution';
  organization_name: string;
  organization_type: string;
  rnc: string | null;
  contact_name: string;
  coverage_area: string;
  document_paths: string[];
  status: 'pending' | 'approved' | 'rejected';
  review_notes: string | null;
}

export interface Mail { subject: string; html: string; text: string }

const ROLE_LABELS = { organization: 'organización', institution: 'institución' } as const;

const TYPE_LABELS: Record<string, string> = {
  ong: 'ONG', fundacion: 'Fundación', asociacion_comunitaria: 'Asociación comunitaria', junta_de_vecinos: 'Junta de vecinos',
  centro_educativo: 'Centro educativo', ayuntamiento: 'Ayuntamiento', junta_distrital: 'Junta distrital',
  ministerio_o_direccion: 'Ministerio o dirección', otra: 'Otra',
};

const roleLabel = (request: VerificationMailRequest): string => ROLE_LABELS[request.requested_role] ?? 'organización';

function layout(kicker: string, title: string, paragraphs: string[], button: { label: string; href: string } | null, foot: string): string {
  const action = button
    ? `<a href="${escapeHtml(button.href)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#13282b;color:#ffffff;text-decoration:none;font-weight:bold">${escapeHtml(button.label)}</a>`
    : '';
  return `<!doctype html><html lang="es"><body style="margin:0;background:#fbfaf7;font-family:Arial,Helvetica,sans-serif;color:#13282b">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
    <table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border:1px solid #e6e2d9;border-radius:20px" cellpadding="0" cellspacing="0">
      <tr><td style="padding:28px 28px 8px"><p style="margin:0;color:#00766f;font-weight:bold;font-size:13px;letter-spacing:.5px;text-transform:uppercase">${kicker}</p>
        <h1 style="margin:8px 0 0;font-size:22px">${title}</h1></td></tr>
      <tr><td style="padding:12px 28px">${paragraphs.map((p) => `<p style="margin:0 0 10px;font-size:15px;line-height:1.5">${p}</p>`).join('')}</td></tr>
      <tr><td style="padding:8px 28px 28px">${action}
        <p style="margin:18px 0 0;color:#5f6b69;font-size:12px">${foot}</p></td></tr>
    </table></td></tr></table></body></html>`;
}

const textOf = (lines: Array<string | false | null | undefined>): string => lines.filter(Boolean).join('\n');

/** A la administración: llegó una solicitud nueva. */
export function renderAdminNewRequest(request: VerificationMailRequest, applicant: { name: string; email: string }, appUrl: string): Mail {
  const org = escapeHtml(request.organization_name);
  const role = roleLabel(request);
  const link = appUrl ? `${appUrl}/admin/verificaciones` : '';
  const rows: Array<[string, string]> = [
    ['Nombre', request.organization_name],
    ['Pide entrar como', role],
    ['Tipo', TYPE_LABELS[request.organization_type] ?? request.organization_type],
    ['RNC', request.rnc || 'No indicado'],
    ['Persona de contacto', request.contact_name],
    ['Zona que cubre', request.coverage_area],
    ['Cuenta', `${applicant.name} (${applicant.email})`],
    ['Documentos', String(request.document_paths.length)],
  ];
  const table = `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:14px">${rows
    .map(([k, v]) => `<tr><td style="padding:6px 8px 6px 0;color:#5f6b69;white-space:nowrap;vertical-align:top">${escapeHtml(k)}</td><td style="padding:6px 0;font-weight:bold">${escapeHtml(v)}</td></tr>`)
    .join('')}</table>`;
  return {
    subject: `Nueva solicitud de verificación: ${request.organization_name}`,
    html: layout('Verificación pendiente', `${org} quiere entrar como ${role}`, [
      'Llegó una solicitud nueva. Revisa los documentos en la consola y apruébala o recházala.',
      table,
    ], link ? { label: 'Revisar la solicitud', href: link } : null,
    'Recibes este correo porque eres administrador de ConectaRD.'),
    text: textOf([
      `${request.organization_name} quiere entrar como ${role}.`,
      'Llegó una solicitud nueva. Revisa los documentos en la consola y apruébala o recházala.\n',
      ...rows.map(([k, v]) => `${k}: ${v}`),
      link && `\nRevisar la solicitud: ${link}`,
    ]),
  };
}

/** A la organización: recibimos tu solicitud. */
export function renderApplicantReceived(request: VerificationMailRequest, applicantName: string, appUrl: string): Mail {
  const first = (applicantName || '').trim().split(/\s+/)[0] || 'hola';
  const role = roleLabel(request);
  const link = appUrl ? `${appUrl}/verificacion` : '';
  return {
    subject: 'Recibimos tu solicitud de verificación',
    html: layout('Solicitud recibida', `Hola, ${escapeHtml(first)}`, [
      `Recibimos la solicitud de <strong>${escapeHtml(request.organization_name)}</strong> para entrar como ${role}.`,
      'La administración revisará tus documentos. Te escribiremos a este correo cuando la aprueben o si hay algo que corregir.',
    ], link ? { label: 'Ver mi solicitud', href: link } : null,
    'Recibes este correo porque enviaste una solicitud de verificación en ConectaRD.'),
    text: textOf([
      `Hola, ${first}\n`,
      `Recibimos la solicitud de ${request.organization_name} para entrar como ${role}.`,
      'La administración revisará tus documentos. Te escribiremos a este correo cuando la aprueben o si hay algo que corregir.',
      link && `\nVer mi solicitud: ${link}`,
    ]),
  };
}

/** A la organización: tu solicitud fue aprobada o rechazada. */
export function renderApplicantResult(request: VerificationMailRequest, applicantName: string, appUrl: string): Mail {
  const first = (applicantName || '').trim().split(/\s+/)[0] || 'hola';
  const role = roleLabel(request);
  const approved = request.status === 'approved';
  const notes = (request.review_notes ?? '').trim();
  const link = appUrl ? `${appUrl}${approved ? '/inicio' : '/verificacion'}` : '';
  const paragraphs = approved
    ? [
      `La administración aprobó a <strong>${escapeHtml(request.organization_name)}</strong>. Tu cuenta ya tiene el rol de ${role}.`,
      'Ya puedes gestionar reportes, organizar jornadas y pedir insumos. Cierra sesión y vuelve a entrar si no ves las opciones nuevas.',
    ]
    : [
      `La administración no pudo aprobar la solicitud de <strong>${escapeHtml(request.organization_name)}</strong>.`,
      notes ? `Motivo: ${escapeHtml(notes)}` : 'No se indicó un motivo.',
      'Puedes corregir lo necesario y enviar una solicitud nueva.',
    ];
  return {
    subject: approved ? `¡${request.organization_name} fue verificada en ConectaRD!` : 'Tu solicitud de verificación fue rechazada',
    html: layout(approved ? 'Solicitud aprobada' : 'Solicitud rechazada', `Hola, ${escapeHtml(first)}`, paragraphs,
      link ? { label: approved ? 'Abrir ConectaRD' : 'Enviar una solicitud nueva', href: link } : null,
      'Recibes este correo porque enviaste una solicitud de verificación en ConectaRD.'),
    text: textOf([
      `Hola, ${first}\n`,
      approved
        ? `La administración aprobó a ${request.organization_name}. Tu cuenta ya tiene el rol de ${role}.`
        : `La administración no pudo aprobar la solicitud de ${request.organization_name}.`,
      approved ? 'Ya puedes gestionar reportes, organizar jornadas y pedir insumos.' : (notes ? `Motivo: ${notes}` : 'No se indicó un motivo.'),
      !approved && 'Puedes corregir lo necesario y enviar una solicitud nueva.',
      link && `\n${approved ? 'Abrir ConectaRD' : 'Enviar una solicitud nueva'}: ${link}`,
    ]),
  };
}
