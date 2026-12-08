import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

/**
 * Avisos con la app cerrada en la app de Android (RF-34) sin Firebase.
 * El código nativo está en android/app/src/main/java/com/conectard/app (AvisosPlugin y AvisosWorker):
 * cada ~15 minutos revisa en Supabase si hay notificaciones nuevas y las muestra en el teléfono.
 */
interface ConectaAvisosPlugin {
  getItem(options: { key: string }): Promise<{ value: string | null }>;
  setItem(options: { key: string; value: string }): Promise<void>;
  removeItem(options: { key: string }): Promise<void>;
  configure(options: { url: string; key: string; storageKey: string }): Promise<void>;
  status(): Promise<{ enabled: boolean; permission: 'granted' | 'denied' | 'prompt' }>;
  enable(): Promise<{ result: 'ok' | 'denied' }>;
  disable(): Promise<void>;
  setLastSeen(options: { at: string }): Promise<void>;
  checkNow(): Promise<void>;
  test(options?: { title?: string; body?: string }): Promise<void>;
  consumeOpen(): Promise<{ link?: string; id?: string }>;
  addListener(event: 'open', listener: () => void): Promise<PluginListenerHandle>;
}

export const ConectaAvisos = registerPlugin<ConectaAvisosPlugin>('ConectaAvisos');

/** ¿Hay avisos nativos? (solo en la app de Android que trae el revisor) */
export function nativeNoticesAvailable(): boolean {
  return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('ConectaAvisos');
}

/** Nombre con el que supabase-js guarda la sesión (el mismo que usa por defecto). */
export function supabaseStorageKey(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
}

/**
 * Almacenamiento de la sesión para supabase-js en Android: se guarda en el lado nativo para que
 * el revisor de avisos use la misma sesión y, si la renueva con la app cerrada, la app tome la nueva.
 * Si no hay lado nativo, se usa localStorage como siempre.
 */
export function nativeSessionStorage() {
  return {
    async getItem(key: string): Promise<string | null> {
      try {
        const { value } = await ConectaAvisos.getItem({ key });
        if (value !== null && value !== undefined) return value;
        // Sesiones guardadas por versiones anteriores de la app: se pasan al lado nativo.
        const legacy = localStorage.getItem(key);
        if (legacy !== null) {
          await ConectaAvisos.setItem({ key, value: legacy });
          localStorage.removeItem(key);
        }
        return legacy;
      } catch {
        return localStorage.getItem(key);
      }
    },
    async setItem(key: string, value: string): Promise<void> {
      try {
        await ConectaAvisos.setItem({ key, value });
        localStorage.removeItem(key);
      } catch {
        localStorage.setItem(key, value);
      }
    },
    async removeItem(key: string): Promise<void> {
      localStorage.removeItem(key);
      await ConectaAvisos.removeItem({ key }).catch(() => undefined);
    },
  };
}
