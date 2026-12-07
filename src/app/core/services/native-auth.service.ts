import { Injectable, NgZone, inject } from '@angular/core';
import { Router } from '@angular/router';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { parseNativeAuthUrl } from '../utils/native-auth';
import { AuthService } from './auth.service';

/**
 * App nativa (Android / iPhone): recibe el regreso del inicio de sesión con redes sociales.
 * Cuando el navegador abre com.conectard.app://auth/callback?code=..., la app vuelve al frente,
 * se cambia el código por la sesión y se sigue el camino normal (verificación del dispositivo e inicio).
 */
@Injectable({ providedIn: 'root' })
export class NativeAuthService {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly zone = inject(NgZone);
  private started = false;

  start(): void {
    if (this.started || !Capacitor.isNativePlatform()) return;
    this.started = true;
    void App.addListener('appUrlOpen', ({ url }) => this.zone.run(() => void this.handle(url)));
  }

  async handle(url: string): Promise<void> {
    const result = parseNativeAuthUrl(url);
    if (result.kind === 'other') return;
    await Browser.close().catch(() => undefined);
    if (result.kind === 'error') {
      await this.router.navigate(['/auth/login'], { queryParams: { auth_callback: 'failed', reason: result.reason } });
      return;
    }
    try {
      await this.auth.completeNativeOAuth(result.code);
      // authGuard de /inicio se encarga de pedir el código del dispositivo si es la primera vez.
      await this.router.navigateByUrl('/inicio', { replaceUrl: true });
    } catch {
      await this.router.navigate(['/auth/login'], { queryParams: { auth_callback: 'failed' } });
    }
  }
}
