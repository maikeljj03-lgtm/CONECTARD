/** Convierte errores de Supabase/PostgREST en mensajes claros en español. */
export function friendlyDataError(error: unknown): string {
  const candidate = error as { code?: string; message?: string; statusCode?: string | number; name?: string };
  const code = String(candidate?.code ?? '');
  const detail = String(candidate?.message ?? '');
  const lower = detail.toLowerCase();

  // Tiempo de espera agotado (fetchWithTimeout). Supabase a veces lo envuelve como "TimeoutError: …".
  if (candidate?.name === 'TimeoutError' || /timeouterror|tardó demasiado/i.test(detail)) {
    return /subida/i.test(detail)
      ? 'La subida tardó más de lo esperado y se canceló. Revisa tu conexión e inténtalo otra vez; el archivo sigue disponible para reintentar.'
      : 'El servidor tardó demasiado en responder. Revisa tu conexión e inténtalo otra vez.';
  }
  if (candidate?.name === 'AbortError' || lower.includes('signal is aborted') || lower.includes('aborted without reason')) {
    return 'La conexión se interrumpió durante la subida. Revisa tu conexión e inténtalo otra vez; el archivo sigue disponible para reintentar.';
  }
  if ((code === 'PGRST202' || code === '42883' || lower.includes('could not find the function')) && lower.includes('save_community_event')) {
    return 'Supabase todavía no tiene la función para publicar jornadas. Ejecuta supabase/migrations/20261125000000_atomic_event_save.sql en el SQL Editor del proyecto.';
  }
  // Tabla, vista o función inexistente: falta aplicar una migración.
  if (code === 'PGRST205' || code === '42P01' || code === '42703' || code === '42883' || code === 'PGRST202' || lower.includes('could not find the table') || lower.includes('could not find the function')) {
    return 'Falta aplicar una migración en Supabase. Ejecuta los archivos de supabase/migrations en el SQL Editor.';
  }
  if (lower.includes('bucket not found')) return 'Falta crear el almacenamiento de archivos. Ejecuta las migraciones de supabase/migrations.';
  if (code === '23505') {
    return lower.includes('verification_requests') ? 'Ya tienes una solicitud pendiente de revisión.' : 'Ese registro ya existe.';
  }
  if (code === '23514') return 'Algún dato no cumple el formato permitido. Revisa los campos e inténtalo otra vez.';
  // Errores de permiso genéricos de Postgres/Storage. Los que lanzan nuestras funciones (42501 con un
  // mensaje propio en español, p. ej. "Para sumarte necesitas ser voluntario…") se muestran tal cual.
  if (lower.includes('row-level security') || lower.includes('permission denied') || (code === '42501' && !detail)) {
    return 'No tienes permiso para realizar esta acción.';
  }
  if (lower.includes('payload too large') || lower.includes('maximum allowed size')) return 'El archivo es demasiado grande.';
  if (lower.includes('mime type') || lower.includes('invalid_mime_type')) return 'Ese tipo de archivo no está permitido.';
  if (lower.includes('fetch')) return 'No pudimos conectar con el servidor. Revisa tu conexión.';
  // Sesión vencida o inválida (mensajes técnicos de Supabase Auth en inglés).
  if (/\bjwt\b|auth session missing|session.*(expired|not found)|refresh token|invalid claim/i.test(detail) || code === 'PGRST301' || code === 'PGRST303') {
    return 'Tu sesión venció. Cierra sesión y vuelve a entrar.';
  }
  // Fallos internos de programación (p. ej. "x.map is not a function"): no se muestra el texto técnico.
  if (error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || error instanceof SyntaxError) {
    return 'Ocurrió un error inesperado. Inténtalo de nuevo.';
  }
  return detail || 'Ocurrió un error. Inténtalo de nuevo.';
}
