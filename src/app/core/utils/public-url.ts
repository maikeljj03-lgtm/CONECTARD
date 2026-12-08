// Dirección pública de la app, para lo que se comparte fuera de ella: el QR de asistencia,
// los enlaces de "Compartir" y la verificación de las constancias.
// Se configura con NEXT_PUBLIC_APP_URL en .env (por ejemplo, https://conectard.netlify.app).
// Sin configurar, se usa la dirección actual; en la app nativa esa dirección es https://localhost
// y no sirve fuera del teléfono, por eso conviene configurarla al publicar la web.

import { Capacitor } from '@capacitor/core';

let configured = '';

export function setPublicAppUrl(value: string | null | undefined): void {
  const text = (value ?? '').trim().replace(/\/+$/, '');
  try {
    const url = new URL(text);
    configured = url.protocol === 'https:' || url.protocol === 'http:' ? text : '';
  } catch {
    configured = '';
  }
}

/**
 * Enlace para compartir fuera de la app, o null si no existe uno que funcione: en la app instalada
 * sin NEXT_PUBLIC_APP_URL la dirección sería https://localhost, que no abre nada en otro teléfono.
 */
export function shareableUrl(path: string): string | null {
  if (configured) return new URL(path, configured).toString();
  if (Capacitor.isNativePlatform()) return null;
  return new URL(path, window.location.origin).toString();
}

/** Dirección absoluta de una ruta de la app para compartirla. */
export function publicUrl(path: string): string {
  return new URL(path, configured || window.location.origin).toString();
}
