import { Capacitor } from '@capacitor/core';
import { Clipboard } from '@capacitor/clipboard';

/**
 * Copia un texto al portapapeles. En la app nativa el navegador interno no deja escribir en el
 * portapapeles (Android responde "permission denied"), así que se usa el portapapeles del sistema.
 */
export async function copyText(text: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await Clipboard.write({ string: text });
    return;
  }
  await navigator.clipboard.writeText(text);
}
