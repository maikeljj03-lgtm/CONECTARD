import { Injectable, inject } from '@angular/core';
import type { ReportCategoryValue } from '../constants/catalogs';
import { analysisCopy } from '../utils/media';
import { AuthService } from './auth.service';
import { functionErrorInfo, functionNotDeployed } from '../utils/function-errors';

/** Sugerencia a partir de la foto (RF-44). La persona decide si la usa. */
export interface PhotoSuggestion {
  isPublicProblem: boolean;
  category: ReportCategoryValue;
  categoryLabel: string;
  confidence: 'alta' | 'media' | 'baja';
  title: string;
  reason: string;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  /** Vista previa de la foto adjunta (solo en este navegador; no se envía en el historial). */
  photoUrl?: string;
  /** La pregunta llevaba una foto (queda marcada aunque la vista previa ya no exista). */
  hadPhoto?: boolean;
}

/** Error con un mensaje listo para mostrar. unavailable = la función no está activada en este proyecto. */
export class AiError extends Error {
  /** retryable: fallo pasajero (Google ocupado o error momentáneo del servidor); vale la pena reintentar. */
  constructor(message: string, readonly unavailable = false, readonly retryable = false) {
    super(message);
  }
}

/**
 * Inteligencia artificial de ConectaRD (RF-44 y RF-47). Llama a las funciones de Supabase
 * classify-report-photo y assistant-chat usan Gemini, siempre desde funciones
 * de Supabase y con sus claves guardadas como secretos del servidor.
 * Si las funciones no están desplegadas o no tienen la clave, la app simplemente no muestra estas ayudas.
 */
@Injectable({ providedIn: 'root' })
export class AiService {
  private readonly auth = inject(AuthService);
  /** Se apaga después de saber que la función no está activada (para no intentarlo en cada foto). */
  private photoUnavailable = false;

  get photoSuggestionsEnabled(): boolean {
    return !this.photoUnavailable;
  }

  /** Sugiere categoría y título a partir de una foto ya comprimida. null si no hay sugerencia. */
  async suggestFromPhoto(image: Blob): Promise<PhotoSuggestion | null> {
    if (this.photoUnavailable) return null;
    const copy = await analysisCopy(image);
    try {
      const result = await this.invoke<{ suggestion: PhotoSuggestion | null }>('classify-report-photo', { image: copy.data, mediaType: copy.mediaType });
      return result.suggestion ?? null;
    } catch (error) {
      if (error instanceof AiError && error.unavailable) this.photoUnavailable = true;
      throw error;
    }
  }

  /** Envía la conversación al asistente (con una foto opcional para la última pregunta) y devuelve su respuesta. */
  async chat(messages: ChatTurn[], photo?: Blob | null): Promise<{ reply: string; remaining: number | null }> {
    const body: Record<string, unknown> = { messages: messages.map(({ role, content }) => ({ role, content })) };
    if (photo) {
      const copy = await analysisCopy(photo);
      body['image'] = copy.data;
      body['mediaType'] = copy.mediaType;
    }
    let result: { reply: string; remaining?: number };
    try {
      result = await this.invoke<{ reply: string; remaining?: number }>('assistant-chat', body);
    } catch (error) {
      // Google ocupado o un error momentáneo del servidor: se reintenta una vez sin que la persona haga nada.
      if (!(error instanceof AiError) || !error.retryable) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1500));
      result = await this.invoke<{ reply: string; remaining?: number }>('assistant-chat', body);
    }
    return { reply: result.reply, remaining: typeof result.remaining === 'number' ? result.remaining : null };
  }

  private async invoke<T>(name: string, body: Record<string, unknown>): Promise<T> {
    const client = await this.auth.supabase();
    const { data, error } = await client.functions.invoke<T>(name, { body });
    if (!error && data) return data;
    const info = await functionErrorInfo(error);
    if (info) {
      const { status, message } = info;
      // Supabase puede enviar el 404 desde el runtime de funciones o desde el relay.
      if (functionNotDeployed(info)) {
        throw new AiError('El asistente aún no está publicado en Supabase. El administrador debe desplegar la función assistant-chat.', true);
      }
      // 503: falta configurar la clave del proveedor en los secretos del proyecto.
      if (status === 503 && /activad/i.test(message)) {
        throw new AiError('Esta ayuda todavía no está activada.', true);
      }
      const transient = (status === 503 && /ocupado/i.test(message)) || [500, 502, 504, 546].includes(status);
      throw new AiError(message || 'No se pudo completar ahora. Inténtalo de nuevo.', false, transient);
    }
    // La app dejó de esperar: el servidor tardó demasiado (no es un problema de la conexión).
    const detail = `${(error as { context?: { message?: string; name?: string } })?.context?.name ?? ''} ${(error as { context?: { message?: string } })?.context?.message ?? ''} ${(error as Error)?.message ?? ''}`;
    if (/timeout|tard/i.test(detail)) {
      throw new AiError('El asistente tardó demasiado en responder. Inténtalo otra vez en un momento.');
    }
    // Sin conexión o la función no respondió: se puede volver a intentar más tarde.
    throw new AiError('No pudimos conectar con el servidor. Revisa tu conexión.');
  }
}
