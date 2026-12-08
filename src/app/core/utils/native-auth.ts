// Inicio de sesión con redes sociales dentro de la app nativa (Android / iPhone, Capacitor).
//
// Google no permite iniciar sesión dentro del navegador interno de una app, y al terminar mandaría
// a una dirección web que no abre la app. Por eso, en la app nativa:
//   1. El acceso se abre en una pestaña segura del navegador del teléfono (Chrome Custom Tabs / Safari).
//   2. Al terminar, Supabase redirige a NATIVE_AUTH_CALLBACK, una dirección propia de la app
//      (registrada en AndroidManifest.xml e Info.plist) que vuelve a abrir ConectaRD.
//   3. La app cambia el código por la sesión (PKCE) y sigue el mismo camino que la versión web.
// En Supabase, Authentication → URL Configuration → Redirect URLs debe incluir NATIVE_AUTH_CALLBACK.

export const NATIVE_AUTH_SCHEME = 'com.conectard.app';
export const NATIVE_AUTH_CALLBACK = `${NATIVE_AUTH_SCHEME}://auth/callback`;

export type NativeAuthReturn =
  | { kind: 'code'; code: string }
  | { kind: 'error'; reason: string }
  | { kind: 'other' };

/** Interpreta la dirección con la que se abrió la app. */
export function parseNativeAuthUrl(url: string): NativeAuthReturn {
  if (!url.toLowerCase().startsWith(`${NATIVE_AUTH_SCHEME}://auth/callback`)) return { kind: 'other' };
  const [beforeHash, hash = ''] = url.split('#');
  const query = beforeHash.split('?')[1] ?? '';
  const params = new URLSearchParams(query);
  const hashParams = new URLSearchParams(hash);
  const error = params.get('error_description') ?? params.get('error') ?? hashParams.get('error_description') ?? hashParams.get('error');
  if (error) return { kind: 'error', reason: error.slice(0, 200) };
  const code = params.get('code');
  if (code && /^[A-Za-z0-9._~-]{8,200}$/.test(code)) return { kind: 'code', code };
  return { kind: 'error', reason: 'missing_code' };
}

// A dónde ir después de volver a la app (correo de confirmación, recuperar contraseña o Google).
const NEXT_KEY = 'conectard.native-auth-next';
const ALLOWED_NEXT = ['/inicio', '/auth/reset-password'];

export function setNativeAuthNext(path: string): void {
  try {
    localStorage.setItem(NEXT_KEY, path);
  } catch {
    // Sin almacenamiento: al volver se va al inicio.
  }
}

/** Lee y borra el destino guardado; solo rutas conocidas. */
export function takeNativeAuthNext(): string {
  let value: string | null = null;
  try {
    value = localStorage.getItem(NEXT_KEY);
    localStorage.removeItem(NEXT_KEY);
  } catch {
    value = null;
  }
  return value && ALLOWED_NEXT.includes(value) ? value : '/inicio';
}
