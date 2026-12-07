import { toDateInput, toTimeInput } from './dates';
import { initialsOf } from './text';

describe('Utilidades compartidas', () => {
  it('iniciales de un nombre', () => {
    expect(initialsOf('Ana María Pérez')).toBe('AM');
    expect(initialsOf('  luis  ')).toBe('L');
    expect(initialsOf('')).toBe('?');
    expect(initialsOf(null)).toBe('?');
  });

  it('fechas para los campos de fecha y hora, en hora local', () => {
    const date = new Date(2026, 11, 9, 8, 5);
    expect(toDateInput(date)).toBe('2026-12-09');
    expect(toTimeInput(date)).toBe('08:05');
  });
});
