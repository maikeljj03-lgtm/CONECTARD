import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { NATIVE_AUTH_CALLBACK, parseNativeAuthUrl } from '../utils/native-auth';
import { AuthService } from './auth.service';
import { NativeAuthService } from './native-auth.service';

describe('Inicio de sesión con Google en la app nativa: enlace de regreso', () => {
  it('reconoce el código que trae el regreso', () => {
    expect(parseNativeAuthUrl(`${NATIVE_AUTH_CALLBACK}?code=abc123-def_456`)).toEqual({ kind: 'code', code: 'abc123-def_456' });
  });

  it('reconoce cuando la persona canceló o hubo un error', () => {
    expect(parseNativeAuthUrl(`${NATIVE_AUTH_CALLBACK}?error=access_denied&error_description=User%20cancelled`)).toEqual({ kind: 'error', reason: 'User cancelled' });
    expect(parseNativeAuthUrl(`${NATIVE_AUTH_CALLBACK}#error=server_error`)).toEqual({ kind: 'error', reason: 'server_error' });
  });

  it('un regreso sin código es un error', () => {
    expect(parseNativeAuthUrl(NATIVE_AUTH_CALLBACK)).toEqual({ kind: 'error', reason: 'missing_code' });
    expect(parseNativeAuthUrl(`${NATIVE_AUTH_CALLBACK}?code=<script>`)).toEqual({ kind: 'error', reason: 'missing_code' });
  });

  it('ignora enlaces que no son el regreso del acceso', () => {
    expect(parseNativeAuthUrl('https://conectard.do/reporte/1')).toEqual({ kind: 'other' });
    expect(parseNativeAuthUrl('com.conectard.app://otra/cosa?code=abc12345')).toEqual({ kind: 'other' });
  });
});

describe('Inicio de sesión con Google en la app nativa: qué hace la app', () => {
  let exchanged: string[];
  let navigations: unknown[];
  let fail: boolean;
  let selectedRole: string | null;
  let service: NativeAuthService;

  beforeEach(() => {
    exchanged = [];
    navigations = [];
    fail = false;
    selectedRole = null;
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthService, useValue: { completeNativeOAuth: async (code: string) => { if (fail) throw new Error('código vencido'); exchanged.push(code); return selectedRole; }, clearPendingGoogleRole: () => undefined } },
        { provide: Router, useValue: { navigateByUrl: async (url: string) => navigations.push(url), navigate: async (commands: unknown[], extras: unknown) => navigations.push({ commands, extras }) } },
      ],
    });
    service = TestBed.inject(NativeAuthService);
  });

  it('con el código inicia la sesión y va a Inicio', async () => {
    await service.handle(`${NATIVE_AUTH_CALLBACK}?code=abc12345`);
    expect(exchanged).toEqual(['abc12345']);
    expect(navigations).toEqual(['/inicio']);
  });

  it('si el usuario nuevo elige ONG, dirige al formulario de verificación', async () => {
    selectedRole = 'organization';
    await service.handle(`${NATIVE_AUTH_CALLBACK}?code=abc12345`);
    expect(navigations).toEqual(['/verificacion?bienvenida=1']);
  });

  it('si el código no sirve, vuelve al acceso con un aviso', async () => {
    fail = true;
    await service.handle(`${NATIVE_AUTH_CALLBACK}?code=abc12345`);
    expect(navigations).toEqual([{ commands: ['/auth/login'], extras: { queryParams: { auth_callback: 'failed' } } }]);
  });

  it('si la persona canceló, vuelve al acceso explicando el motivo', async () => {
    await service.handle(`${NATIVE_AUTH_CALLBACK}?error=access_denied&error_description=cancelled`);
    expect(exchanged).toEqual([]);
    expect(navigations).toEqual([{ commands: ['/auth/login'], extras: { queryParams: { auth_callback: 'failed', reason: 'cancelled' } } }]);
  });

  it('no hace nada con otros enlaces', async () => {
    await service.handle('https://conectard.do/reporte/1');
    expect(navigations).toEqual([]);
  });
});
