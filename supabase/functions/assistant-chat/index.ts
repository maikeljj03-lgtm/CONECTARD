// RF-47: asistente conversacional de ConectaRD, con Gemini.
//
// Responde dudas sobre cómo usar la plataforma y sobre los reportes de la propia persona.
// También puede mirar una foto que la persona adjunte a su pregunta.
// Comprueba la sesión, descuenta del límite diario (40 mensajes por persona) y solo lee
// los datos de quien pregunta (con su propia sesión, así que la base de datos aplica sus permisos).
//
// Para activarlo (una sola vez):
//   1. supabase secrets set GEMINI_API_KEY=<tu clave de Google AI Studio>
//   2. supabase functions deploy assistant-chat
// SUPABASE_URL y SUPABASE_ANON_KEY ya existen en las funciones de Supabase.

import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  ASSISTANT_KNOWLEDGE,
  CORS_HEADERS,
  buildUserContext,
  jsonResponse,
  validateChat,
  type ContextProfile,
  type ContextProgress,
  type ContextReport,
} from '../_shared/conectard-ai.ts';
import { callGemini, geminiErrorMessage } from '../_shared/gemini.ts';

Deno.serve(async (request: Request): Promise<Response> => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (request.method !== 'POST') return jsonResponse({ error: 'Método no permitido.' }, 405);
  const geminiApiKey = Deno.env.get('GEMINI_API_KEY');
  if (!geminiApiKey) return jsonResponse({ error: 'El asistente no está activado: falta configurar la clave de Gemini.' }, 503);

  const authorization = request.headers.get('Authorization') ?? '';
  const supabase = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await supabase.auth.getUser();
  const user = userData?.user;
  if (userError || !user) return jsonResponse({ error: 'Inicia sesión para usar el asistente.' }, 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'El mensaje no llegó bien. Inténtalo de nuevo.' }, 400);
  }
  const chat = validateChat(body);
  if ('error' in chat) return jsonResponse({ error: chat.error }, 400);

  const { data: remaining, error: quotaError } = await supabase.rpc('consume_ai_quota', { feature: 'chat' });
  if (quotaError) return jsonResponse({ error: quotaError.message }, quotaError.code === '42501' ? 403 : 429);

  // Datos de la propia persona (si alguno falla, el asistente responde igual sin ellos).
  const [profileResult, reportsResult, progressResult] = await Promise.allSettled([
    supabase.from('profiles').select('full_name, role, province').eq('id', user.id).maybeSingle(),
    supabase
      .from('public_reports')
      .select('title, status, category, created_at, municipality, province, support_count, assigned_institution_name')
      .eq('is_mine', true)
      .order('created_at', { ascending: false })
      .limit(10),
    supabase.rpc('my_progress'),
  ]);
  const profile = profileResult.status === 'fulfilled' ? (profileResult.value.data as ContextProfile | null) : null;
  const reports = reportsResult.status === 'fulfilled' ? ((reportsResult.value.data ?? []) as ContextReport[]) : [];
  const progress = progressResult.status === 'fulfilled' ? (progressResult.value.data as ContextProgress | null) : null;

  const result = await callGemini(geminiApiKey, {
    system: `${ASSISTANT_KNOWLEDGE}

${buildUserContext(profile, reports, progress, new Date())}`,
    maxOutputTokens: 400, // suficiente para una respuesta breve y accionable
    input: chat.messages.map((turn, index) => ({
      type: turn.role === 'assistant' ? 'model_output' as const : 'user_input' as const,
      content: [
        // La foto (si hay) va con la última pregunta.
        ...(chat.image && index === chat.messages.length - 1
          ? [{ type: 'image' as const, data: chat.image.data, mime_type: chat.image.mediaType }]
          : []),
        { type: 'text' as const, text: turn.content },
      ],
    })),
    // Límite total para principal y respaldo; la función devuelve un error recuperable rápido.
  }, { model: Deno.env.get('GEMINI_MODEL'), timeoutMs: 15_000 });

  if (!result.ok) return jsonResponse({ error: geminiErrorMessage(result.reason, 'El asistente') }, 503);
  return jsonResponse({ reply: result.text || 'No tengo una respuesta para eso. ¿Puedes contarme un poco más?', remaining });
});
