import { FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js';

/**
 * Estado HTTP y mensaje que devolvió una función de Supabase (Edge Function) al fallar.
 * null si el error no vino de la función (sin conexión, la función no respondió…).
 */
export async function functionErrorInfo(error: unknown): Promise<{ status: number; message: string } | null> {
  if (!(error instanceof FunctionsHttpError || error instanceof FunctionsRelayError)) return null;
  const response = error.context instanceof Response ? error.context : undefined;
  let message = '';
  try {
    const payload = (await response?.clone().json()) as { error?: string; message?: string } | undefined;
    message = payload?.error ?? payload?.message ?? '';
  } catch {
    message = '';
  }
  return { status: response?.status ?? 0, message };
}

/** La función no está publicada en el proyecto. */
export function functionNotDeployed(info: { status: number; message: string }): boolean {
  return info.status === 404 || /requested function was not found/i.test(info.message);
}
