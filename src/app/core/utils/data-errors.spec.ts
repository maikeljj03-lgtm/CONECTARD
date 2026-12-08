import { friendlyDataError } from './data-errors';

describe('Mensajes de error de Supabase', () => {
  it('muestra tal cual los mensajes propios de la base de datos (aunque sean de permiso)', () => {
    const error = { code: '42501', message: 'Para sumarte necesitas ser voluntario. Puedes solicitarlo desde tu perfil.' };
    expect(friendlyDataError(error)).toBe('Para sumarte necesitas ser voluntario. Puedes solicitarlo desde tu perfil.');
  });

  it('traduce los errores de permiso genéricos de Postgres y Storage', () => {
    expect(friendlyDataError({ code: '42501', message: 'permission denied for function toggle_report_support' })).toBe('No tienes permiso para realizar esta acción.');
    expect(friendlyDataError({ statusCode: '403', message: 'new row violates row-level security policy' })).toBe('No tienes permiso para realizar esta acción.');
  });

  it('solo habla de "solicitud pendiente" cuando el duplicado es de verificación', () => {
    expect(friendlyDataError({ code: '23505', message: 'duplicate key value violates unique constraint "verification_requests_one_pending"' })).toBe('Ya tienes una solicitud pendiente de revisión.');
    expect(friendlyDataError({ code: '23505', message: 'duplicate key value violates unique constraint "event_reports_pkey"' })).toBe('Ese registro ya existe.');
  });

  it('avisa cuando falta aplicar una migración', () => {
    expect(friendlyDataError({ code: '42703', message: 'column public_reports.search_key does not exist' })).toContain('Falta aplicar una migración');
  });

  it('indica la migración específica si falta el guardado transaccional de jornadas', () => {
    const message = friendlyDataError({ code: 'PGRST202', message: 'Could not find the function public.save_community_event(target_event, event_data, target_report_ids) in the schema cache' });
    expect(message).toContain('20261125000000_atomic_event_save.sql');
    expect(message).toContain('SQL Editor');
  });

  it('traduce los errores técnicos de sesión vencida', () => {
    expect(friendlyDataError({ message: 'JWT not in base64url format' })).toBe('Tu sesión venció. Cierra sesión y vuelve a entrar.');
    expect(friendlyDataError({ message: 'Auth session missing!' })).toBe('Tu sesión venció. Cierra sesión y vuelve a entrar.');
    expect(friendlyDataError({ code: 'PGRST303', message: 'JWT expired' })).toBe('Tu sesión venció. Cierra sesión y vuelve a entrar.');
    // Los mensajes propios en español se siguen mostrando tal cual.
    expect(friendlyDataError({ code: '42501', message: 'Para sumarte necesitas ser voluntario.' })).toBe('Para sumarte necesitas ser voluntario.');
  });
  it('distingue el tiempo agotado de una subida y el de una consulta, sin texto técnico', () => {
    expect(friendlyDataError(new DOMException('La subida del archivo tardó demasiado.', 'TimeoutError'))).toContain('La subida tardó más de lo esperado');
    expect(friendlyDataError(new DOMException('La solicitud tardó demasiado.', 'TimeoutError'))).toBe('El servidor tardó demasiado en responder. Revisa tu conexión e inténtalo otra vez.');
    expect(friendlyDataError({ message: 'TimeoutError: La solicitud tardó demasiado.', code: '' })).toBe('El servidor tardó demasiado en responder. Revisa tu conexión e inténtalo otra vez.');
  });
  it('no muestra errores internos de programación', () => {
    expect(friendlyDataError(new TypeError('(h ?? []).map is not a function'))).toBe('Ocurrió un error inesperado. Inténtalo de nuevo.');
    expect(friendlyDataError(new TypeError('Failed to fetch'))).toBe('No pudimos conectar con el servidor. Revisa tu conexión.');
    expect(friendlyDataError(new Error('La foto debe ser JPG, PNG o WebP.'))).toBe('La foto debe ser JPG, PNG o WebP.');
  });
});
