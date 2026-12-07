const MAX_DURATION_MS = 3 * 24 * 60 * 60 * 1000;
const PAST_START_GRACE_MS = 60 * 60 * 1000;

/** Keeps client-side schedule checks aligned with save_community_event in Postgres. */
export function validateEventSchedule(startsAt: number, endsAt: number, creating: boolean, now = Date.now()): string | null {
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) return 'La fecha o la hora no son válidas.';
  if (endsAt <= startsAt) return 'La hora de fin debe ser después de la hora de inicio.';
  if (endsAt - startsAt > MAX_DURATION_MS) return 'La jornada no puede durar más de 3 días.';
  if (creating && startsAt < now - PAST_START_GRACE_MS) return 'La jornada no puede empezar en el pasado.';
  return null;
}
