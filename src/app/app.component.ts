import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';
import { NavigationEnd, Router } from '@angular/router';
import { Subscription, filter, take } from 'rxjs';
import { ConectaAvisos, nativeNoticesAvailable } from './core/native/avisos';
import { NotificationsService } from './core/services/notifications.service';
import { applyDocumentLanguage } from './core/i18n/i18n';
import { PreferencesService } from './core/services/preferences.service';
import { PwaService } from './core/services/pwa.service';
import { NativeAuthService } from './core/services/native-auth.service';
import { removeNativeServiceWorkers } from './core/utils/push';

@Component({
  selector: 'app-root',
  templateUrl: 'app.component.html',
  styleUrls: ['app.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppComponent implements OnDestroy {
  // Crear el servicio de preferencias aplica el tema guardado (RF-49).
  private readonly preferences = inject(PreferencesService);
  private readonly pwa = inject(PwaService);
  // App nativa: escucha el regreso del inicio de sesión con Google (com.conectard.app://auth/callback).
  private readonly nativeAuth = inject(NativeAuthService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly router = inject(Router);
  private readonly notifications = inject(NotificationsService);
  private readonly subscription: Subscription;
  online = true;
  /** En la app nativa no hay caché sin conexión (el service worker solo funciona en la web). */
  readonly native = Capacitor.isNativePlatform();

  constructor() {
    applyDocumentLanguage(this.preferences.language);
    this.nativeAuth.start();
    // App nativa: con el teclado abierto, la barra inferior y el botón del asistente suben con él
    // y tapan el campo donde se escribe (por ejemplo, un comentario). Se ocultan mientras tanto.
    if (this.native) {
      void removeNativeServiceWorkers();
      void Keyboard.addListener('keyboardWillShow', () => document.body.classList.add('keyboard-open'));
      void Keyboard.addListener('keyboardWillHide', () => document.body.classList.remove('keyboard-open'));
      // Android solo desplaza hasta el campo, no hasta su botón: en formularios cortos (comentar,
      // responder) el botón "Comentar" quedaba debajo del teclado. Se muestra el formulario entero.
      void Keyboard.addListener('keyboardDidShow', () => revealActiveForm());
    }
    // En la app instalada no hay pestañas: un enlace interno con target="_blank" recargaría toda la app
    // (y se perdería lo escrito, por ejemplo en el registro). Se abre dentro de la app y se puede volver.
    if (this.native) {
      document.addEventListener('click', (event) => {
        const link = (event.target as Element | null)?.closest?.('a[target="_blank"]') as HTMLAnchorElement | null;
        if (!link || event.defaultPrevented || !link.href) return;
        const url = new URL(link.href, location.href);
        if (url.origin !== location.origin) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void this.router.navigateByUrl(url.pathname + url.search + url.hash);
      }, true);
    }
    // Se tocó un aviso del teléfono (con la app cerrada o en segundo plano): se abre su pantalla.
    if (nativeNoticesAvailable()) {
      const openPending = async () => {
        const { link, id } = await ConectaAvisos.consumeOpen().catch(() => ({ link: undefined, id: undefined }));
        if (id) await this.notifications.openFromNotice(id, link ?? '').catch(() => undefined);
      };
      this.router.events.pipe(filter((event) => event instanceof NavigationEnd), take(1)).subscribe(() => void openPending());
      void ConectaAvisos.addListener('open', () => void openPending());
    }
    this.subscription = this.pwa.online$.subscribe((online) => {
      this.online = online;
      this.changeDetector.markForCheck();
    });
  }

  ngOnDestroy(): void {
    this.subscription.unsubscribe();
  }

  /** "Saltar al contenido" (RF-54): lleva el foco al contenido principal de la página visible. */
  skipToContent(event: Event): void {
    event.preventDefault();
    const pages = Array.from(document.querySelectorAll<HTMLElement>('ion-router-outlet > .ion-page:not(.ion-page-hidden)'));
    const page = pages.at(-1) ?? document.body;
    const main = page.querySelector<HTMLElement>('main') ?? page.querySelector<HTMLElement>('ion-content');
    if (!main) return;
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
    main.focus();
  }
}

/** Desplaza para que se vea completo el formulario corto donde se está escribiendo (campo + botón de enviar). */
function revealActiveForm(): void {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.matches('input, textarea')) return;
  const form = active.closest('form');
  const visibleHeight = window.visualViewport?.height ?? window.innerHeight;
  // Un formulario largo (como "Nuevo reporte") no cabe: ahí se deja solo el campo a la vista.
  if (!form || form.getBoundingClientRect().height > visibleHeight * 0.8) return;
  form.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
