import { Injectable, NgZone, inject } from '@angular/core';
import { Router } from '@angular/router';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { parseNativeAuthUrl, takeNativeAuthNext } from '../utils/native-auth';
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
    // Si Android cerró la app mientras la persona estaba en el navegador (pasa en teléfonos con poca
    // memoria), el enlace de regreso la abre desde cero: ahí llega como dirección de arranque.
    // Botón "atrás" de Android: vuelve a la pantalla anterior; en la pantalla principal sale de la app
    // (sin esto se quedaba en la página de inicio pública o volvía al acceso con la sesión abierta).
    void App.addListener('backButton', ({ canGoBack }) => this.zone.run(() => {
      // Si hay una ventana abierta (cámara, QR, vista previa, asistente, menús), "atrás" la cierra.
      if (openOverlay()) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return;
      }
      const path = location.pathname;
      if (!canGoBack || ['/inicio', '/landing', '/'].includes(path)) void App.exitApp();
      else history.back();
    }));
    void App.getLaunchUrl().then((launch) => {
      if (launch?.url) this.zone.run(() => void this.handle(launch.url));
    }).catch(() => undefined);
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
      // Inicio, o la pantalla para crear la contraseña nueva si venía del correo de recuperación.
      await this.router.navigateByUrl(takeNativeAuthNext(), { replaceUrl: true });
    } catch {
      await this.router.navigate(['/auth/login'], { queryParams: { auth_callback: 'failed' } });
    }
  }
}

/** ¿Hay una ventana o menú abierto en la pantalla actual? */
function openOverlay(): boolean {
  const selectors = [
    '.ion-page:not(.ion-page-hidden) [aria-modal="true"]',
    'app-assistant-chat .chat',
    '.share__menu',
    '.flag__menu',
    'app-notification-bell .panel',
  ];
  return [...document.querySelectorAll<HTMLElement>(selectors.join(','))].some((element) => element.getClientRects().length > 0);
}
