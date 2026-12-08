import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

/**
 * Entrega un archivo a la persona (constancia en PDF, CSV de la consola, jornada para el calendario).
 * - Navegador: lo descarga como siempre.
 * - App nativa (Android / iPhone): el navegador interno no permite descargas, así que se guarda en la
 *   app y se abre el menú "Compartir" del teléfono (guardar en Drive, enviar por WhatsApp, abrir…).
 */
export async function deliverFile(filename: string, blob: Blob): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    downloadInBrowser(filename, blob);
    return;
  }
  const { uri } = await Filesystem.writeFile({ path: safeName(filename), data: await blobToBase64(blob), directory: Directory.Cache });
  await Share.share({ title: filename, files: [uri] }).catch((error: unknown) => {
    // Cerrar el menú sin elegir nada no es un error.
    if (!/cancel/i.test(String((error as { message?: string })?.message ?? error))) throw error;
  });
}

export function downloadInBrowser(filename: string, blob: Blob): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** Nombre de archivo sin carpetas ni caracteres raros. */
export function safeName(filename: string): string {
  return filename.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'archivo';
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
