import { attendanceCode } from './event-detail.page';

describe('Lectura del QR de asistencia', () => {
  const id = '22222222-3333-4444-8555-666666666666';

  it('saca el código aunque el enlace sea de la app instalada (https://localhost)', () => {
    expect(attendanceCode(`https://localhost/jornadas/${id}?asistencia=abc123`, id)).toBe('abc123');
    expect(attendanceCode(`https://conectard.netlify.app/jornadas/${id}?asistencia=abc123`, id)).toBe('abc123');
  });

  it('avisa si el QR es de otra jornada', () => {
    expect(attendanceCode('https://localhost/jornadas/otra-jornada?asistencia=abc123', id)).toBe('other');
  });

  it('ignora QR que no son de asistencia', () => {
    expect(attendanceCode('hola', id)).toBeNull();
    expect(attendanceCode(`https://localhost/jornadas/${id}`, id)).toBeNull();
    expect(attendanceCode('https://ejemplo.com/?asistencia=abc', id)).toBeNull();
  });
});
