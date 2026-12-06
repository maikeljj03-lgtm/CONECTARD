// RF-44: sugiere la categoría (y un título) de un reporte a partir de su foto, con Gemini.
//
// La app manda una copia reducida de la foto; aquí se comprueba la sesión, se descuenta del
// límite diario (30 fotos por persona) y se pide la clasificación con salida estructurada.
// La persona siempre decide: la app solo muestra la sugerencia.
//
// Para activarla (una sola vez):
//   1. supabase secrets set GEMINI_API_KEY=<tu clave de Google AI Studio>
//   2. supabase functions deploy classify-report-photo
// SUPABASE_URL y SUPABASE_ANON_KEY ya existen en las funciones de Supabase.

import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  CLASSIFICATION_SCHEMA,
  CLASSIFY_SYSTEM,
  CORS_HEADERS,
  jsonResponse,
  parseClassification,
  validateImagePayload,
} from '../_shared/conectard-ai.ts';
import { callGemini, geminiErrorMessage } from '../_shared/gemini.ts';

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (request.method !== 'POST') return jsonResponse({ error: 'Método no permitido.' }, 405);
  const apiKey = Deno.env.get('GEMINI_API_KEY');
  if (!apiKey) return jsonResponse({ error: 'La sugerencia automática no está activada.' }, 503);

  // Sesión de la persona: la misma con la que usa la app.
  const authorization = request.headers.get('Authorization') ?? '';
  const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) return jsonResponse({ error: 'Inicia sesión para continuar.' }, 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'La foto no llegó bien. Inténtalo de nuevo.' }, 400);
  }
  const payload = validateImagePayload(body);
  if ('error' in payload) return jsonResponse({ error: payload.error }, 400);

  const { data: remaining, error: quotaError } = await supabase.rpc('consume_ai_quota', { feature: 'foto' });
  if (quotaError) return jsonResponse({ error: quotaError.message }, quotaError.code === '42501' ? 403 : 429);

  const result = await callGemini(apiKey, {
    system: CLASSIFY_SYSTEM,
    maxOutputTokens: 1000,
    schema: CLASSIFICATION_SCHEMA as unknown as Record<string, unknown>,
    input: [
      {
        type: 'user_input',
        content: [
          { type: 'image', data: payload.data, mime_type: payload.mediaType },
          { type: 'text', text: 'Clasifica esta foto para un reporte comunitario.' },
        ],
      },
    ],
  }, { model: Deno.env.get('GEMINI_MODEL') });

  if (!result.ok) return jsonResponse({ error: geminiErrorMessage(result.reason, 'El análisis de fotos') }, 503);
  return jsonResponse({ suggestion: parseClassification(result.text), remaining });
});
