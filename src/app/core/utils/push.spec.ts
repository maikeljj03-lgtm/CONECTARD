import { pushNoteFor } from '../../features/notifications/pages/notifications/notifications.page';
import { base64UrlToBytes, forgetPushDevice, sameServerKey, within } from './push';

describe('Avisos con la app cerrada (RF-34): utilidades', () => {
  it('convierte la clave pública base64url en bytes', () => {
    expect(Array.from(base64UrlToBytes('AQID_-8'))).toEqual([1, 2, 3, 255, 239]);
    expect(base64UrlToBytes('BA'.padEnd(87, 'A')).length).toBe(65);
  });

  it('detecta si la suscripción se hizo con otra clave (hay que renovarla)', () => {
    const key = 'AQID';
    const sub = (bytes: number[] | null) => ({ options: { applicationServerKey: bytes ? new Uint8Array(bytes).buffer : null } }) as unknown as PushSubscription;
    expect(sameServerKey(sub([1, 2, 3]), key)).toBe(true);
    expect(sameServerKey(sub([1, 2, 4]), key)).toBe(false);
    expect(sameServerKey(sub([1, 2]), key)).toBe(false);
    expect(sameServerKey(sub(null), key)).toBe(true);
  });

  it('within devuelve null si la promesa tarda demasiado', async () => {
    expect(await within(new Promise((resolve) => setTimeout(() => resolve('tarde'), 50)), 5)).toBeNull();
    expect(await within(Promise.resolve('a tiempo'), 50)).toBe('a tiempo');
  });

  it('al cerrar sesión quita el dispositivo del servidor y del navegador', async () => {
    const calls: unknown[] = [];
    let unsubscribed = false;
    const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', unsubscribe: async () => (unsubscribed = true) };
    const registration = { pushManager: { getSubscription: async () => subscription } };
    const original = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => registration } });
    try {
      const client = { functions: { invoke: async (name: string, options: unknown) => { calls.push({ name, options }); return { data: {}, error: null }; } } };
      await forgetPushDevice(client as never);
      expect(calls).toEqual([{ name: 'send-push', options: { body: { action: 'unsubscribe', endpoint: 'https://fcm.googleapis.com/fcm/send/abc' } } }]);
      expect(unsubscribed).toBe(true);
    } finally {
      if (original) Object.defineProperty(navigator, 'serviceWorker', original);
      else delete (navigator as unknown as Record<string, unknown>)['serviceWorker'];
    }
  });

  it('sin service worker (por ejemplo en desarrollo) no falla al cerrar sesión', async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => undefined, register: async () => { throw new Error('no hay ngsw-worker.js'); } } });
    try {
      const client = { functions: { invoke: async () => { throw new Error('no debía llamar'); } } };
      await expect(forgetPushDevice(client as never)).resolves.toBeUndefined();
    } finally {
      if (original) Object.defineProperty(navigator, 'serviceWorker', original);
      else delete (navigator as unknown as Record<string, unknown>)['serviceWorker'];
    }
  });

  it('explica en palabras simples por qué no quedaron activos', () => {
    expect(pushNoteFor('ok')).toBe('');
    expect(pushNoteFor(null)).toBe('');
    expect(pushNoteFor('unsupported')).toContain('instálala');
    expect(pushNoteFor('not-configured')).toContain('servidor');
    expect(pushNoteFor('denied')).toContain('no permitió');
    expect(pushNoteFor('error')).toContain('más tarde');
  });
});
