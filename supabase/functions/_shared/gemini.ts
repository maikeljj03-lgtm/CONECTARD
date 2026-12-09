// Conexión con Gemini (Interactions API de Google) para las funciones de IA de ConectaRD.
// No importa nada: se puede probar con Node y se usa desde las funciones de Deno.
//
// Clave: secreto GEMINI_API_KEY (Google AI Studio → Get API key).
// Modelo: secreto GEMINI_MODEL (opcional). Si el modelo principal está saturado o sin cuota,
// se intenta una vez con el modelo de respaldo.

export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
export const FALLBACK_GEMINI_MODEL = 'gemini-2.5-flash';

export type GeminiContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mime_type: string };

export interface GeminiStep {
  type: 'user_input' | 'model_output';
  content: GeminiContent[];
}

export interface GeminiRequest {
  system: string;
  input: GeminiStep[];
  maxOutputTokens: number;
  /** Esquema JSON para obligar a responder con ese formato. */
  schema?: Record<string, unknown>;
}

/** Arma el cuerpo de la petición para un modelo. */
export function buildGeminiBody(model: string, request: GeminiRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    system_instruction: request.system,
    input: request.input,
    store: false,
    // thinking_level solo existe en los modelos Gemini 3; a los anteriores (el de respaldo, 2.5) no se le manda,
    // porque lo rechazan y el respaldo fallaría justo cuando el principal está saturado.
    generation_config: /^gemini-3/i.test(model)
      ? { max_output_tokens: request.maxOutputTokens, thinking_level: 'low' }
      : { max_output_tokens: request.maxOutputTokens },
  };
  if (request.schema) body['response_format'] = { type: 'text', mime_type: 'application/json', schema: request.schema };
  return body;
}

/** Une el texto que devolvió el modelo (pasos "model_output"). */
export function extractGeminiText(payload: unknown): string {
  const steps = (payload as { steps?: unknown } | null)?.steps;
  if (!Array.isArray(steps)) return '';
  return steps
    .filter((step) => step?.type === 'model_output' && Array.isArray(step.content))
    .flatMap((step) => step.content as Array<{ type?: string; text?: string }>)
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('\n')
    .trim();
}

export type GeminiFailure = 'saturado' | 'sin_cuota' | 'clave' | 'otro';

/** Traduce un error HTTP de Gemini a un motivo que la función sabe explicar. */
export function classifyGeminiError(httpStatus: number, payload: unknown): GeminiFailure {
  const error = (payload as { error?: { status?: string; message?: string } } | null)?.error;
  const status = error?.status ?? '';
  const message = error?.message ?? '';
  if (httpStatus === 503 || httpStatus === 500 || status === 'UNAVAILABLE') return 'saturado';
  if (httpStatus === 429 || status === 'RESOURCE_EXHAUSTED' || /billing|quota|payment/i.test(message)) return 'sin_cuota';
  if (httpStatus === 401 || httpStatus === 403 || /api key|permission|not found|not supported/i.test(message) || httpStatus === 404) return 'clave';
  return 'otro';
}

export type GeminiResult = { ok: true; text: string; model: string } | { ok: false; reason: GeminiFailure };

/** Llama a Gemini; si el modelo principal falla por saturación o cuota, prueba el de respaldo. */
export async function callGemini(
  apiKey: string,
  request: GeminiRequest,
  options: { model?: string; fetcher?: typeof fetch; timeoutMs?: number } = {},
): Promise<GeminiResult> {
  const fetcher = options.fetcher ?? fetch;
  const primary = options.model?.trim() || DEFAULT_GEMINI_MODEL;
  const models = primary === FALLBACK_GEMINI_MODEL ? [primary] : [primary, FALLBACK_GEMINI_MODEL];
  let reason: GeminiFailure = 'otro';
  // Tiempo total para todos los intentos: el respaldo tiene que caber antes de que la app deje de esperar.
  const deadline = Date.now() + (options.timeoutMs ?? 45_000);
  for (const [index, model] of models.entries()) {
    const left = deadline - Date.now();
    if (left < 3_000) break;
    // El principal no se queda con todo el tiempo: deja al menos la mitad para el respaldo.
    const attemptMs = index < models.length - 1 ? Math.floor(left * 0.55) : left;
    let response: Response;
    try {
      response = await fetcher(GEMINI_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(buildGeminiBody(model, request)),
        signal: AbortSignal.timeout(attemptMs),
      });
    } catch (error) {
      console.error('Sin conexión con Gemini', model, error instanceof Error ? error.message : 'error desconocido');
      reason = 'saturado';
      continue;
    }
    const payload = await response.json().catch(() => null);
    if (response.ok) return { ok: true, text: extractGeminiText(payload), model };
    reason = classifyGeminiError(response.status, payload);
    const message = (payload as { error?: { message?: string } } | null)?.error?.message ?? '';
    console.error('Gemini respondió con error', model, response.status, message.slice(0, 300));
    // Con la clave mala no vale la pena probar otro modelo; con un modelo inexistente sí.
    // Con la clave mala no vale la pena probar otro modelo. Cualquier otro fallo (saturado, sin cuota,
    // modelo inexistente o una petición que ese modelo no acepta) sí se intenta con el de respaldo.
    if (reason === 'clave' && response.status !== 404 && !/not found|not supported/i.test(message)) break;
  }
  return { ok: false, reason };
}

/** Mensaje para la persona según el motivo del fallo. */
export function geminiErrorMessage(reason: GeminiFailure, what: string): string {
  switch (reason) {
    case 'saturado':
      return `${what} está ocupado ahora mismo. Inténtalo en un momento.`;
    case 'sin_cuota':
      return `${what} alcanzó el límite de uso de hoy. Inténtalo más tarde.`;
    case 'clave':
      return `${what} no está bien configurado todavía.`;
    default:
      return `${what} no pudo responder ahora. Inténtalo de nuevo.`;
  }
}
