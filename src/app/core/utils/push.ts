import { Capacitor } from '@capacitor/core';
import type { SupabaseClient } from '@supabase/supabase-js';

// Utilidades de Web Push (RF-34) sin dependencias de Angular: las usan PushService y AuthService (al cerrar sesión).

const SW_SCRIPT = 'ngsw-worker.js';

/** Convierte una clave base64url (VAPID) en bytes para el navegador. */
export function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> {
  const clean = text.trim().replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(clean + '='.repeat((4 - (clean.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** ¿La suscripción del navegador se hizo con esta clave pública? (si se cambiaron las claves, hay que renovarla) */
export function sameServerKey(subscription: PushSubscription, publicKey: string): boolean {
  const current = subscription.options?.applicationServerKey;
  if (!current) return true; // algunos navegadores no la exponen: se asume la misma
  const a = new Uint8Array(current);
  const b = base64UrlToBytes(publicKey);
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Espera una promesa como mucho ms milisegundos (null si no llega). */
export function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);
}

/** Registro del service worker de la app (la versión publicada lo trae; en desarrollo no hay). */
export async function appServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  // En la app instalada (Android) no hay Web Push y el service worker guardaría una versión vieja de la app.
  if (Capacitor.isNativePlatform()) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing) return existing;
    // Angular lo registra cuando la app está estable; si la persona activa los avisos antes, se registra aquí.
    return await navigator.serviceWorker.register(SW_SCRIPT);
  } catch {
    return null;
  }
}

/**
 * Quita este dispositivo de los avisos de la cuenta (al cerrar sesión o al desactivarlos).
 * No falla nunca: si no hay conexión, el servidor la borrará cuando el navegador la rechace.
 */
export async function forgetPushDevice(client: SupabaseClient): Promise<void> {
  const registration = await within(appServiceWorker(), 3000);
  const subscription = registration ? await within(registration.pushManager.getSubscription(), 3000) : null;
  if (!subscription) return;
  await within(client.functions.invoke('send-push', { body: { action: 'unsubscribe', endpoint: subscription.endpoint } }), 4000).catch(() => undefined);
  await subscription.unsubscribe().catch(() => false);
}

/** En la app instalada quita cualquier service worker registrado antes (evita que se quede con una versión vieja). */
export async function removeNativeServiceWorkers(): Promise<void> {
  if (!Capacitor.isNativePlatform() || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const registrations = await navigator.serviceWorker.getRegistrations().catch(() => []);
  await Promise.all(registrations.map((registration) => registration.unregister().catch(() => false)));
}
