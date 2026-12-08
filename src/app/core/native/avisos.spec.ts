import { nativeNoticesAvailable, nativeSessionStorage, supabaseStorageKey } from './avisos';

describe('Avisos nativos y sesión compartida', () => {
  afterEach(() => localStorage.clear());

  it('usa el mismo nombre de sesión que supabase-js', () => {
    expect(supabaseStorageKey('https://kzggjnvmcosqdwgrkrya.supabase.co')).toBe('sb-kzggjnvmcosqdwgrkrya-auth-token');
  });

  it('en el navegador no hay avisos nativos', () => {
    expect(nativeNoticesAvailable()).toBe(false);
  });

  it('si el lado nativo no responde, guarda y lee la sesión en localStorage', async () => {
    const storage = nativeSessionStorage();
    await storage.setItem('clave', 'valor');
    expect(localStorage.getItem('clave')).toBe('valor');
    expect(await storage.getItem('clave')).toBe('valor');
    await storage.removeItem('clave');
    expect(localStorage.getItem('clave')).toBeNull();
  });
});
