import { blobToBase64, deliverFile, safeName } from './files';
import { setNativeAuthNext, takeNativeAuthNext } from './native-auth';
import { publicUrl, setPublicAppUrl } from './public-url';

describe('Archivos (constancia, CSV, calendario)', () => {
  it('en el navegador descarga el archivo con su nombre', async () => {
    const clicked: string[] = [];
    const original = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    };
    try {
      await deliverFile('constancia.pdf', new Blob(['%PDF'], { type: 'application/pdf' }));
      expect(clicked).toEqual(['constancia.pdf']);
    } finally {
      HTMLAnchorElement.prototype.click = original;
    }
  });

  it('limpia nombres de archivo con carpetas o símbolos', () => {
    expect(safeName('../a:b*c?.pdf')).toBe('..-a-b-c-.pdf');
    expect(safeName('   ')).toBe('archivo');
  });

  it('convierte el archivo a base64 para guardarlo en el teléfono', async () => {
    expect(await blobToBase64(new Blob(['Hola']))).toBe('SG9sYQ==');
  });
});

describe('Dirección pública (QR, compartir, constancias)', () => {
  afterEach(() => setPublicAppUrl(''));

  it('usa la dirección configurada', () => {
    setPublicAppUrl('https://conectard.netlify.app/');
    expect(publicUrl('/jornadas/abc?asistencia=XYZ')).toBe('https://conectard.netlify.app/jornadas/abc?asistencia=XYZ');
  });

  it('sin configurar usa la dirección actual', () => {
    expect(publicUrl('/reporte/1')).toBe(`${window.location.origin}/reporte/1`);
  });

  it('ignora direcciones raras', () => {
    setPublicAppUrl('javascript:alert(1)');
    expect(publicUrl('/x')).toBe(`${window.location.origin}/x`);
  });
});

describe('A dónde ir al volver a la app', () => {
  it('recuerda la pantalla de contraseña nueva al venir del correo de recuperación', () => {
    setNativeAuthNext('/auth/reset-password');
    expect(takeNativeAuthNext()).toBe('/auth/reset-password');
    expect(takeNativeAuthNext()).toBe('/inicio');
  });

  it('no acepta destinos desconocidos', () => {
    setNativeAuthNext('https://malo.com');
    expect(takeNativeAuthNext()).toBe('/inicio');
  });
});
