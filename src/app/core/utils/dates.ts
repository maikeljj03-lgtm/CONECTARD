// Fechas para los campos <input type="date"> y <input type="time">, siempre en la hora local del teléfono.

const pad = (value: number): string => String(value).padStart(2, '0');

/** 2026-12-09 */
export function toDateInput(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 08:30 */
export function toTimeInput(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
