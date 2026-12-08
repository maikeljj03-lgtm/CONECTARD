import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { Subscription } from 'rxjs';
import { NOTIFICATION_ICONS, type AppNotification } from '../../../../core/models/engagement.model';
import { NotificationsService } from '../../../../core/services/notifications.service';
import type { PushSetupResult } from '../../../../core/services/push.service';
import { friendlyDataError } from '../../../../core/utils/data-errors';
import { timeAgo } from '../../../../core/utils/geo';

type Filter = 'todas' | 'sin_leer';

/** Explica por qué no quedaron activos los avisos con la app cerrada (los avisos con la app abierta sí funcionan). */
export function pushNoteFor(result: PushSetupResult | null): string {
  switch (result) {
    case 'unsupported':
      return 'Este navegador solo avisa mientras ConectaRD está abierto. Para recibir avisos con la app cerrada, instálala (en iPhone: Compartir → Agregar a inicio).';
    case 'not-configured':
      return 'Los avisos con la app cerrada aún no están activados en el servidor. Mientras tanto te avisamos con la app abierta.';
    case 'denied':
      return 'El navegador no permitió los avisos con la app cerrada.';
    case 'error':
      return 'No se pudieron activar los avisos con la app cerrada. Te avisamos con la app abierta; inténtalo de nuevo más tarde.';
    default:
      return '';
  }
}

/** Centro de notificaciones (RF-36) y activación de avisos del navegador (RF-34). */
@Component({
  selector: 'app-notifications',
  templateUrl: './notifications.page.html',
  styleUrls: ['./notifications.page.scss'],
  standalone: false,
})
export class NotificationsPage implements OnInit, OnDestroy {
  readonly notifications = inject(NotificationsService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly subscriptions = new Subscription();

  readonly icons = NOTIFICATION_ICONS;
  items: AppNotification[] = [];
  unread = 0;
  loading = true;
  filter: Filter = 'todas';
  error = '';
  browserEnabled = false;
  /** Dentro de la app de Android o iPhone (Capacitor) no hay Web Push: los avisos llegan con la app abierta. */
  readonly nativeApp = Capacitor.isNativePlatform();
  /** Avisos con la app cerrada activos en este dispositivo (RF-34). */
  pushActive = false;
  pushNote = '';
  testing = false;
  testResult: { ok: boolean; text: string } | null = null;
  /** Avisos con la app cerrada en Android (sin Firebase). */
  nativeEnabled = false;
  nativePermission: 'granted' | 'denied' | 'prompt' = 'prompt';
  nativeBusy = false;

  async ngOnInit(): Promise<void> {
    this.browserEnabled = this.notifications.browserEnabled;
    this.pushActive = this.notifications.pushActive;
    if (this.notifications.nativeSupported) void this.loadNativeStatus();
    this.subscriptions.add(this.notifications.items$.subscribe((items) => {
      this.items = items;
      this.changeDetector.markForCheck();
    }));
    this.subscriptions.add(this.notifications.unread$.subscribe((count) => {
      this.unread = count;
      this.changeDetector.markForCheck();
    }));
    try {
      await this.notifications.start();
      await this.notifications.refresh();
      this.pushActive = this.notifications.pushActive;
    } catch (error) {
      this.error = friendlyDataError(error);
    } finally {
      this.loading = false;
      this.changeDetector.markForCheck();
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  get visible(): AppNotification[] {
    return this.filter === 'sin_leer' ? this.items.filter((item) => !item.read_at) : this.items;
  }

  age(item: AppNotification): string {
    return timeAgo(item.created_at);
  }

  async open(item: AppNotification): Promise<void> {
    await this.notifications.open(item).catch((error) => (this.error = friendlyDataError(error)));
  }

  async markAll(): Promise<void> {
    await this.notifications.markAllRead().catch((error) => (this.error = friendlyDataError(error)));
  }

  async remove(item: AppNotification, event: Event): Promise<void> {
    event.stopPropagation();
    await this.notifications.remove(item).catch((error) => (this.error = friendlyDataError(error)));
  }

  async toggleBrowser(): Promise<void> {
    this.testResult = null;
    this.pushNote = '';
    if (this.browserEnabled) {
      this.browserEnabled = false;
      this.pushActive = false;
      this.changeDetector.markForCheck();
      await this.notifications.disableBrowser();
    } else {
      this.browserEnabled = await this.notifications.enableBrowser();
      this.pushActive = this.notifications.pushActive;
      if (!this.browserEnabled) this.error = 'El navegador no dio permiso para mostrar avisos. Puedes activarlo en la configuración del sitio (ícono del candado).';
      else this.pushNote = pushNoteFor(this.notifications.lastPushResult);
    }
    this.changeDetector.markForCheck();
  }

  /** Al volver de los ajustes del teléfono se actualiza el estado del permiso. */
  ionViewWillEnter(): void {
    if (this.notifications.nativeSupported) void this.loadNativeStatus();
  }

  private async loadNativeStatus(): Promise<void> {
    const status = await this.notifications.nativeStatus();
    this.nativeEnabled = status.enabled;
    this.nativePermission = status.permission;
    this.changeDetector.markForCheck();
  }

  async toggleNative(): Promise<void> {
    if (this.nativeBusy) return;
    this.nativeBusy = true;
    this.testResult = null;
    this.error = '';
    this.changeDetector.markForCheck();
    try {
      if (this.nativeEnabled) {
        await this.notifications.disableNative();
      } else if (!(await this.notifications.enableNative())) {
        this.error = 'El teléfono no dio permiso para mostrar avisos. Actívalo en Ajustes del teléfono > Apps > ConectaRD > Notificaciones.';
      }
    } catch {
      this.error = 'No se pudieron cambiar los avisos. Inténtalo de nuevo.';
    }
    await this.loadNativeStatus();
    this.nativeBusy = false;
    this.changeDetector.markForCheck();
  }

  async sendNativeTest(): Promise<void> {
    if (this.testing) return;
    this.testing = true;
    this.changeDetector.markForCheck();
    const problem = await this.notifications.testNative();
    this.testResult = problem ? { ok: false, text: problem } : { ok: true, text: 'Listo. Revisa la barra de notificaciones del teléfono.' };
    this.testing = false;
    this.changeDetector.markForCheck();
  }

  async sendTest(): Promise<void> {
    if (this.testing) return;
    this.testing = true;
    this.testResult = null;
    this.changeDetector.markForCheck();
    const problem = await this.notifications.sendTestPush().catch(() => 'No se pudo enviar el aviso de prueba.');
    this.testResult = problem ? { ok: false, text: problem } : { ok: true, text: 'Aviso enviado. Si no lo ves, revisa que el sistema permita las notificaciones del navegador.' };
    this.testing = false;
    this.changeDetector.markForCheck();
  }
}
