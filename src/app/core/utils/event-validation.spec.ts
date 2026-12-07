import { describe, expect, it } from 'vitest';
import { validateEventSchedule } from './event-validation';

describe('validateEventSchedule · jornadas', () => {
  const now = new Date(2026, 10, 30, 12).getTime();
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();

  it('rechaza fechas inválidas y horas que no avanzan', () => {
    expect(validateEventSchedule(Number.NaN, at(10, 12), true, now)).toBe('La fecha o la hora no son válidas.');
    expect(validateEventSchedule(at(10, 12), at(10, 12), true, now)).toBe('La hora de fin debe ser después de la hora de inicio.');
    expect(validateEventSchedule(at(10, 13), at(10, 12), true, now)).toBe('La hora de fin debe ser después de la hora de inicio.');
  });

  it('limita la duración a tres días, igual que la base de datos', () => {
    expect(validateEventSchedule(at(10, 8), at(13, 8), true, now)).toBeNull();
    expect(validateEventSchedule(at(10, 8), at(13, 8) + 1, true, now)).toBe('La jornada no puede durar más de 3 días.');
  });

  it('impide crear jornadas pasadas, pero permite editar una jornada que ya empezó', () => {
    const yesterdayStart = new Date(2026, 10, 29, 8).getTime();
    const yesterdayEnd = new Date(2026, 10, 29, 9).getTime();
    expect(validateEventSchedule(yesterdayStart, yesterdayEnd, true, now)).toBe('La jornada no puede empezar en el pasado.');
    expect(validateEventSchedule(yesterdayStart, yesterdayEnd, false, now)).toBeNull();
    expect(validateEventSchedule(new Date(2026, 10, 30, 11).getTime(), now, true, now)).toBeNull();
  });
});
