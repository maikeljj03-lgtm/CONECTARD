import { Injectable, NgZone, inject } from '@angular/core';
import { Router } from '@angular/router';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';
import { parseNativeAuthUrl, takeNativeAuthNext } from '../utils/native-auth';
import { AuthService, RoleMismatchError } from './auth.service';
import { VerificationService } from './verification.service';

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
  private readonly verification = inject(VerificationService);
  private started = false;

  start(): void {
    if (this.started || !Capacitor.isNativePlatform()) return;
    this.started = true;
    void App.addListener('appUrlOpen', ({ url }) => this.zone.run(() => void this.handle(url)));
    // Botón "atrás" de Android. Android avisa primero a Capacitor (backButton) y luego a Ionic (ionBackButton).
    // - Si hay una ventana abierta (cámara, QR, vista previa, asistente, tutorial, menús), solo se cierra.
    // - Si no, se vuelve a la pantalla anterior; en la pantalla principal se sale de la app.
    // Todo se decide en un solo lugar (con más prioridad que Ionic) para no retroceder dos veces.
    let closedOverlayAt = 0;
    let canGoBack = true;
    void App.addListener('backButton', (event) => this.zone.run(() => {
      canGoBack = event.canGoBack;
      if (openOverlay()) {
        closedOverlayAt = Date.now();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
    }));
    document.addEventListener('ionBackButton', (event) => {
      const register = (event as CustomEvent<{ register: (priority: number, handler: () => void) => void }>).detail.register;
      register(200, () => this.zone.run(() => {
        // El mismo toque que cerró la ventana no debe además cambiar de pantalla.
        const justClosed = closedOverlayAt > 0 && Date.now() - closedOverlayAt < 5000;
        closedOverlayAt = 0;
        if (justClosed || openOverlay()) return;
        const path = location.pathname;
        if (!canGoBack || ['/inicio', '/landing', '/'].includes(path)) void App.exitApp();
        else history.back();
      }));
    });
    // Si Android cerró la app mientras la persona estaba en el navegador (pasa en teléfonos con poca
    // memoria), el enlace de regreso la abre desde cero: ahí llega como dirección de arranque.
    void App.getLaunchUrl().then((launch) => {
      if (launch?.url) this.zone.run(() => void this.handle(launch.url));
    }).catch(() => undefined);
  }

  async handle(url: string): Promise<void> {
    const result = parseNativeAuthUrl(url);
    if (result.kind === 'other') return;
    await Browser.close().catch(() => undefined);
    if (result.kind === 'error') {
      this.auth.clearPendingGoogleRole();
      await this.router.navigate(['/auth/login'], { queryParams: { auth_callback: 'failed', reason: result.reason } });
      return;
    }
    try {
      const selectedRole = await this.auth.completeNativeOAuth(result.code);
      // Conserva destinos de confirmación y recuperación; el rol recién elegido completa su alta.
      const next = takeNativeAuthNext();
      // Igual que con correo: si pidió ser organización o institución y no ha enviado sus documentos, a la verificación.
      const needsDocuments = selectedRole === 'organization' || selectedRole === 'institution' || await this.verification.needsDocuments();
      const destination = next === '/inicio' && needsDocuments ? '/verificacion?bienvenida=1' : next;
      await this.router.navigateByUrl(destination, { replaceUrl: true });
    } catch (error) {
      this.auth.clearPendingGoogleRole();
      if (error instanceof RoleMismatchError) {
        // Eligió un tipo de cuenta que no es el suyo: no entra y se le dice cuál es.
        await this.auth.signOut('local').catch(() => undefined);
        await this.router.navigate(['/auth/login'], { queryParams: { auth_callback: 'failed', reason: `rol_${error.actualRole}` } });
        return;
      }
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
    'app-tour .tour',
  ];
  return [...document.querySelectorAll<HTMLElement>(selectors.join(','))].some((element) => element.getClientRects().length > 0);
}
