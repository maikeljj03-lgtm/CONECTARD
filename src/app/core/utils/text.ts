/** Iniciales para los avatares sin foto: "Ana María Pérez" → "AM". Sin nombre: "?". */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  return words.slice(0, 2).map((word) => word[0].toUpperCase()).join('');
}
