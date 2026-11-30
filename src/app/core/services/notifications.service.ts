import { Injectable, NgZone, inject } from '@angular/core';
import { Router } from '@angular/router';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { BehaviorSubject, firstValueFrom } from 'rxjs';
import { SwPush } from '@angular/service-worker';
import type { AppNotification } from '../models/engagement.model';
import { AuthService } from './auth.service';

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
  private readonly swPush = inject(SwPush);

  /** Últimas notificaciones (las más nuevas primero). */
  readonly items$ = new BehaviorSubject<AppNotification[]>([]);
  readonly unread$ = new BehaviorSubject<number>(0);
  readonly loading$ = new BehaviorSubject<boolean>(false);

  private channel?: RealtimeChannel;
  private userId: string | null = null;
  private starting?: Promise<void>;

  get pushSupported(): boolean { return this.swPush.isEnabled && !!this.auth.pushPublicKey; }

  /** Empieza a escuchar (una sola vez por sesión). */
  start(): Promise<void> {
    this.starting ??= this.doStart().catch(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  /** Deja de escuchar y limpia (al cerrar sesión). */
  async stop(): Promise<void> {
    // La suscripción push está vinculada a la cuenta que acaba de cerrar sesión.
    // También hay que limpiar el indicador local: no debe aparecer activa en la
    // siguiente cuenta aunque este navegador ya no tenga una suscripción.
    this.setBrowserEnabled(false);
    if (this.pushSupported && await firstValueFrom(this.swPush.subscription)) await this.removePushSubscription().catch(() => undefined);
    const client = await this.auth.supabase();
    if (this.channel) await client.removeChannel(this.channel);
    this.channel = undefined;
    this.userId = null;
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

  // ---------- Avisos del navegador (RF-34) ----------

  get browserSupported(): boolean {
    return this.pushSupported && typeof window !== 'undefined' && 'Notification' in window;
  }

  get browserEnabled(): boolean {
    try { return this.pushSupported && localStorage.getItem('conectard.push-enabled') === 'on'; } catch { return false; }
  }

  get browserBlocked(): boolean {
    return this.browserSupported && Notification.permission === 'denied';
  }

  /** Pide permiso al navegador y activa los avisos. Devuelve si quedaron activos. */
  async enableBrowser(): Promise<boolean> {
    if (!this.browserSupported) return false;
    try {
      const subscription = await this.swPush.requestSubscription({ serverPublicKey: this.auth.pushPublicKey });
      const client = await this.auth.supabase();
      const user = await this.auth.getCurrentUser();
      if (!user) return false;
      const { error } = await client.from('push_subscriptions').upsert({
        user_id: user.id, endpoint: subscription.endpoint,
        p256dh: this.key(subscription, 'p256dh'), auth: this.key(subscription, 'auth'),
      }, { onConflict: 'endpoint' });
      if (error) throw error;
      this.setBrowserEnabled(true);
      return true;
    } catch { return false; }
  }

  disableBrowser(): void {
    this.setBrowserEnabled(false);
    void this.removePushSubscription();
  }

  private setBrowserEnabled(enabled: boolean): void {
    try { localStorage.setItem('conectard.push-enabled', enabled ? 'on' : 'off'); } catch { /* Persistencia opcional. */ }
  }

  private async doStart(): Promise<void> {
    const client = await this.auth.supabase();
    const user = await this.auth.getCurrentUser();
    if (!user) return;
    if (this.userId === user.id && this.channel) return;
    this.userId = user.id;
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
    this.items$.next([item, ...this.items$.value].slice(0, PAGE_SIZE));
    this.unread$.next(this.unread$.value + 1);
  }

  private key(subscription: PushSubscription, name: 'p256dh' | 'auth'): string {
    const value = subscription.getKey(name);
    if (!value) throw new Error(`Falta la clave ${name} de la suscripción push.`);
    return btoa(String.fromCharCode(...new Uint8Array(value)));
  }

  private async removePushSubscription(): Promise<void> {
    const subscription = await firstValueFrom(this.swPush.subscription);
    if (!subscription) return;
    const client = await this.auth.supabase();
    await client.from('push_subscriptions').delete().eq('endpoint', subscription.endpoint);
    await this.swPush.unsubscribe();
  }
}
