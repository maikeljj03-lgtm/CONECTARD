import { Injectable, NgZone, inject } from '@angular/core';
import { Router } from '@angular/router';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { BehaviorSubject } from 'rxjs';
import type { AppNotification } from '../models/engagement.model';
import { ConectaAvisos, nativeNoticesAvailable } from '../native/avisos';
import { AuthService } from './auth.service';
import { PushService, type PushSetupResult } from './push.service';
import { RolesService } from './roles.service';

const BROWSER_KEY = 'conectard.browser-notifications';
const PAGE_SIZE = 30;

/**
 * Centro de notificaciones (RF-36) y avisos del navegador (RF-34).
 * Escucha en tiempo real la tabla notifications (Realtime respeta RLS: cada quien solo recibe las suyas).
 */
@Injectable({ providedIn: 'root' })
export class NotificationsService {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly zone = inject(NgZone);
  private readonly push = inject(PushService);
  private readonly roles = inject(RolesService);
  /** Este dispositivo recibe avisos aunque la app esté cerrada (RF-34, Web Push). */
  pushActive = false;

  /** Últimas notificaciones (las más nuevas primero). */
  readonly items$ = new BehaviorSubject<AppNotification[]>([]);
  readonly unread$ = new BehaviorSubject<number>(0);
  readonly loading$ = new BehaviorSubject<boolean>(false);

  private channel?: RealtimeChannel;
  private userId: string | null = null;
  private starting?: Promise<void>;

  /** Empieza a escuchar (una sola vez por sesión). */
  start(): Promise<void> {
    this.starting ??= this.doStart().catch(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  /** Deja de escuchar y limpia (al cerrar sesión). */
  async stop(): Promise<void> {
    const client = await this.auth.supabase();
    if (this.channel) await client.removeChannel(this.channel);
    this.channel = undefined;
    this.userId = null;
    this.pushActive = false;
    this.starting = undefined;
    this.items$.next([]);
    this.unread$.next(0);
  }

  async refresh(): Promise<void> {
    const client = await this.auth.supabase();
    const user = await this.auth.getCurrentUser();
    if (!user) return;
    this.loading$.next(true);
    try {
      const [list, count] = await Promise.all([
        client.from('notifications').select('*').order('created_at', { ascending: false }).limit(PAGE_SIZE),
        client.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null),
      ]);
      if (list.error) throw list.error;
      if (count.error) throw count.error;
      this.items$.next((list.data ?? []) as AppNotification[]);
      this.unread$.next(count.count ?? 0);
      this.rememberSeen(this.items$.value[0]);
    } finally {
      this.loading$.next(false);
    }
  }

  async markRead(item: AppNotification): Promise<void> {
    if (item.read_at) return;
    const client = await this.auth.supabase();
    const now = new Date().toISOString();
    const { error } = await client.from('notifications').update({ read_at: now }).eq('id', item.id);
    if (error) throw error;
    this.items$.next(this.items$.value.map((n) => (n.id === item.id ? { ...n, read_at: now } : n)));
    this.unread$.next(Math.max(0, this.unread$.value - 1));
  }

  async markAllRead(): Promise<void> {
    const client = await this.auth.supabase();
    const { error } = await client.rpc('mark_all_notifications_read');
    if (error) throw error;
    const now = new Date().toISOString();
    this.items$.next(this.items$.value.map((n) => (n.read_at ? n : { ...n, read_at: now })));
    this.unread$.next(0);
  }

  async remove(item: AppNotification): Promise<void> {
    const client = await this.auth.supabase();
    const { error } = await client.from('notifications').delete().eq('id', item.id);
    if (error) throw error;
    this.items$.next(this.items$.value.filter((n) => n.id !== item.id));
    if (!item.read_at) this.unread$.next(Math.max(0, this.unread$.value - 1));
  }

  /** Abre el enlace interno de la notificación y la marca como leída. */
  async open(item: AppNotification): Promise<void> {
    await this.markRead(item).catch(() => undefined);
    if (item.link && item.link.startsWith('/') && !item.link.startsWith('//')) await this.router.navigateByUrl(item.link);
  }

  // ---------- Avisos con la app cerrada en Android (RF-34, sin Firebase) ----------

  get nativeSupported(): boolean {
    return nativeNoticesAvailable();
  }

  /** Estado en este teléfono: activos y si Android deja mostrarlos. */
  async nativeStatus(): Promise<{ enabled: boolean; permission: 'granted' | 'denied' | 'prompt' }> {
    if (!this.nativeSupported) return { enabled: false, permission: 'denied' };
    return ConectaAvisos.status().catch(() => ({ enabled: false, permission: 'denied' as const }));
  }

  /** Pide permiso (Android 13+) y programa la revisión. Devuelve si quedaron activos. */
  async enableNative(): Promise<boolean> {
    if (!this.nativeSupported) return false;
    const { result } = await ConectaAvisos.enable();
    if (result !== 'ok') return false;
    this.rememberSeen(this.items$.value[0]);
    return true;
  }

  async disableNative(): Promise<void> {
    if (this.nativeSupported) await ConectaAvisos.disable().catch(() => undefined);
  }

  /** Muestra un aviso de ejemplo en el teléfono. Devuelve el error o null. */
  async testNative(): Promise<string | null> {
    try {
      await ConectaAvisos.test();
      return null;
    } catch (error) {
      return (error as { message?: string })?.message || 'No se pudo mostrar el aviso de prueba.';
    }
  }

  /** Se tocó un aviso del teléfono: se marca como leído y se abre su pantalla. */
  async openFromNotice(id: string, link: string): Promise<void> {
    const safe = link && link.startsWith('/') && !link.startsWith('//') ? link : '/notificaciones';
    await this.zone.run(() => this.router.navigateByUrl(safe));
    // Marcarla como leída no debe impedir abrirla (por ejemplo, sin conexión).
    if (/^\d+$|^[0-9a-f-]{36}$/i.test(id)) {
      try {
        const client = await this.auth.supabase();
        await client.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id).is('read_at', null);
        await this.refresh();
      } catch {
        // Se quedará sin leer; la persona la puede marcar desde la campanita.
      }
    }
  }

  private rememberSeen(item: AppNotification | undefined): void {
    if (item && this.nativeSupported) void ConectaAvisos.setLastSeen({ at: item.created_at }).catch(() => undefined);
  }

  // ---------- Avisos del navegador (RF-34) ----------

  get browserSupported(): boolean {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  get browserEnabled(): boolean {
    if (!this.browserSupported) return false;
    try {
      return Notification.permission === 'granted' && localStorage.getItem(BROWSER_KEY) !== 'off';
    } catch {
      return false;
    }
  }

  get browserBlocked(): boolean {
    return this.browserSupported && Notification.permission === 'denied';
  }

  /** Pide permiso al navegador y activa los avisos. Devuelve si quedaron activos. */
  async enableBrowser(): Promise<boolean> {
    if (!this.browserSupported) return false;
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    try {
      localStorage.setItem(BROWSER_KEY, permission === 'granted' ? 'on' : 'off');
    } catch {
      // Sin almacenamiento: queda según el permiso del navegador.
    }
    if (permission === 'granted') this.lastPushResult = await this.enablePush();
    return permission === 'granted';
  }

  /** Resultado del último intento de activar los avisos con la app cerrada. */
  lastPushResult: PushSetupResult | null = null;

  async disableBrowser(): Promise<void> {
    try {
      localStorage.setItem(BROWSER_KEY, 'off');
    } catch {
      // Nada que guardar.
    }
    this.pushActive = false;
    await this.push.unsubscribe().catch(() => undefined);
  }

  /** Aviso de prueba con la app cerrada. Devuelve el error o null. */
  sendTestPush(): Promise<string | null> {
    return this.push.sendTest();
  }

  get pushSupported(): boolean {
    return this.push.supported;
  }

  private async enablePush(): Promise<PushSetupResult> {
    const result = await this.push.subscribe().catch((): PushSetupResult => 'error');
    this.pushActive = result === 'ok';
    return result;
  }

  private async doStart(): Promise<void> {
    const client = await this.auth.supabase();
    const user = await this.auth.getCurrentUser();
    if (!user) return;
    if (this.userId === user.id && this.channel) return;
    this.userId = user.id;
    // Si los avisos ya estaban activos en este dispositivo, se renueva la suscripción para esta cuenta.
    if (this.browserEnabled) void this.enablePush();
    await this.refresh();
    this.channel = client
      .channel(`notifications:${user.id}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${user.id}` }, ({ new: row }) =>
        this.zone.run(() => this.onNew(row as AppNotification)),
      )
      .subscribe();
  }

  private onNew(item: AppNotification): void {
    if (this.items$.value.some((n) => n.id === item.id)) return;
    // Con la app abierta ya se ve en la campanita: el revisor de Android no la repite.
    if (document.visibilityState === 'visible') this.rememberSeen(item);
    this.items$.next([item, ...this.items$.value].slice(0, PAGE_SIZE));
    this.unread$.next(this.unread$.value + 1);
    // Cambió el rol o se revisó una verificación: se vuelve a leer el rol para que menús y permisos se actualicen.
    if (item.kind === 'rol' || item.kind === 'verificacion') void this.roles.currentRole(true).catch(() => null);
    // Aviso del sistema solo si la app no está a la vista (si está a la vista, se ve la campanita).
    // Con Web Push activo, el service worker ya muestra el aviso (evita avisos dobles).
    if (this.browserEnabled && !this.pushActive && document.visibilityState !== 'visible') {
      try {
        const notice = new Notification(item.title, { body: item.body ?? undefined, icon: '/assets/icon/favicon.png', tag: `crd-${item.id}` });
        notice.onclick = () => this.zone.run(() => {
          window.focus();
          void this.open(item);
          notice.close();
        });
      } catch {
        // Algunos navegadores móviles solo permiten avisos desde un service worker.
      }
    }
  }
}
