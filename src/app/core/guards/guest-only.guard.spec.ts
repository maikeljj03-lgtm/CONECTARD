import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree, provideRouter } from '@angular/router';
import { AuthService, RoleMismatchError } from '../services/auth.service';
import { VerificationService } from '../services/verification.service';
import { quickPosition } from '../utils/geo';
import { guestOnlyGuard } from './session.guard';

let trusted = new Set<string>();
let otpSent: string[] = [];
let missingDocuments = false;
let roleMismatch: string | null = null;

function authStub(user: { id: string; email: string; email_confirmed_at: string } | null, selectedRole: string | null = null) {
  return {
    initialize: async () => undefined,
    getCurrentUser: async () => user,
    getCachedCurrentUser: () => user,
    cacheAuthenticatedUser: () => undefined,
    isDeviceTrusted: (id: string) => trusted.has(id) || id === 'u1',
    trustDevice: (id: string) => void trusted.add(id),
    applyPendingGoogleRole: async () => { if (roleMismatch) throw new RoleMismatchError(roleMismatch); return selectedRole; },
    clearPendingGoogleRole: () => undefined,
    signOut: async () => ({ error: null }),
    startDeviceVerification: async (email: string) => void otpSent.push(email),
  };
}

async function run(url: string, user: Parameters<typeof authStub>[0], selectedRole: string | null = null) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: AuthService, useValue: authStub(user, selectedRole) }, { provide: VerificationService, useValue: { needsDocuments: async () => missingDocuments } }] });
  const result = await TestBed.runInInjectionContext(() => guestOnlyGuard({} as ActivatedRouteSnapshot, { url } as RouterStateSnapshot));
  const router = TestBed.inject(Router);
  return result instanceof UrlTree ? router.serializeUrl(result) : result;
}

const signedIn = { id: 'u1', email: 'ana@correo.do', email_confirmed_at: '2026-11-01T00:00:00Z' };

describe('Páginas solo de visitantes (landing y acceso)', () => {
  beforeEach(() => sessionStorage.clear());

  it('con la sesión iniciada manda a la homepage', async () => {
    expect(await run('/landing', signedIn)).toBe('/inicio');
    expect(await run('/auth/login', signedIn)).toBe('/inicio');
  });

  it('sin sesión deja ver la página', async () => {
    expect(await run('/landing', null)).toBe(true);
    expect(await run('/auth/register', null)).toBe(true);
  });

  it('respeta la página a la que la persona quería volver', async () => {
    sessionStorage.setItem('conectard.return-url', '/jornadas/abc');
    expect(await run('/landing', signedIn)).toBe('/jornadas/abc');
  });

  it('una cuenta sin correo confirmado no entra (va al login con el aviso)', async () => {
    expect(await run('/landing', { ...signedIn, email_confirmed_at: '' })).toBe('/auth/login?unverified=1');
  });
});

describe('Regreso de Google en un dispositivo nuevo', () => {
  beforeEach(() => {
    trusted = new Set();
    otpSent = [];
    sessionStorage.clear();
  });
  const fresh = { id: 'u2', email: 'luis@gmail.com', email_confirmed_at: '2026-12-01T00:00:00Z' };

  it('en la página web, al volver de Google en un dispositivo nuevo pide el código del correo', async () => {
    expect(await run('/landing?code=abc123', fresh)).toBe('/auth/verify-login');
    expect(otpSent).toEqual(['luis@gmail.com']);
    expect(trusted.has('u2')).toBe(false);
  });

  it('al elegir una institución nueva dirige a completar la verificación', async () => {
    expect(await run('/landing?code=abc123', fresh, 'institution')).toBe('/verificacion?bienvenida=1');
    expect(otpSent).toEqual([]);
  });

  it('una institución de Google que ya existía y no envió sus papeles vuelve a la verificación (igual que con correo)', async () => {
    trusted.add('u2');
    missingDocuments = true;
    try {
      expect(await run('/landing?code=abc123', fresh)).toBe('/verificacion?bienvenida=1');
    } finally {
      missingDocuments = false;
    }
  });

  it('si ya envió sus papeles, entra normal al inicio', async () => {
    trusted.add('u2');
    expect(await run('/landing?code=abc123', fresh)).toBe('/inicio');
  });

  it('una cuenta que ya existe y elige en Google un tipo que no es el suyo no entra y se le dice cuál es', async () => {
    trusted.add('u2');
    roleMismatch = 'citizen';
    try {
      expect(await run('/landing?code=abc123', fresh, 'volunteer')).toBe('/auth/login?auth_callback=failed&reason=rol_citizen');
    } finally {
      roleMismatch = null;
    }
  });

  it('entrar sin venir de Google en un dispositivo nuevo sí pide el código', async () => {
    expect(await run('/landing', fresh)).toBe('/auth/verify-login');
    expect(otpSent).toEqual(['luis@gmail.com']);
  });
});

describe('Ubicación rápida', () => {
  const position = (accuracy: number) => ({ coords: { latitude: 18.47, longitude: -69.93, accuracy } }) as GeolocationPosition;

  it('usa primero la red o el Wi-Fi (sin GPS) y responde con eso', async () => {
    const calls: PositionOptions[] = [];
    const geo = { getCurrentPosition: (ok: PositionCallback, _err: PositionErrorCallback, options: PositionOptions) => { calls.push(options); ok(position(800)); } } as unknown as Geolocation;
    const result = await quickPosition(geo);
    expect(result.coords.accuracy).toBe(800);
    expect(calls).toHaveLength(1);
    expect(calls[0].enableHighAccuracy).toBe(false);
  });

  it('si la rápida falla por tiempo, intenta con el GPS', async () => {
    const calls: PositionOptions[] = [];
    const geo = {
      getCurrentPosition: (ok: PositionCallback, err: PositionErrorCallback, options: PositionOptions) => {
        calls.push(options);
        if (!options.enableHighAccuracy) err({ code: 3 } as GeolocationPositionError);
        else ok(position(12));
      },
    } as unknown as Geolocation;
    const result = await quickPosition(geo);
    expect(result.coords.accuracy).toBe(12);
    expect(calls.map((c) => c.enableHighAccuracy)).toEqual([false, true]);
  });

  it('sin permiso no insiste', async () => {
    let count = 0;
    const geo = { getCurrentPosition: (_ok: PositionCallback, err: PositionErrorCallback) => { count++; err({ code: 1 } as GeolocationPositionError); } } as unknown as Geolocation;
    await expect(quickPosition(geo)).rejects.toMatchObject({ code: 1 });
    expect(count).toBe(1);
  });
});
