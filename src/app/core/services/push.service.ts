import { Injectable, inject } from '@angular/core';
import { FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js';
import { appServiceWorker, base64UrlToBytes, forgetPushDevice, sameServerKey, within } from '../utils/push';
import { AuthService } from './auth.service';

export type PushSetupResult = 'ok' | 'unsupported' | 'denied' | 'not-configured' | 'error';

/**
 * Avisos con la app cerrada (RF-34) con Web Push, sin Firebase.
 * El service worker de Angular (ngsw) recibe el aviso, lo muestra y, al tocarlo, abre la pantalla correcta.
 */
@Injectable({ providedIn: 'root' })
export class PushService {
  private readonly auth = inject(AuthService);
  private publicKey: string | null = null;

  get supported(): boolean {
    return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }

  /** ¿Este dispositivo está suscrito? */
  async isSubscribed(): Promise<boolean> {
    if (!this.supported) return false;
    const registration = await within(appServiceWorker(), 3000);
    return !!(registration && (await within(registration.pushManager.getSubscription(), 3000)));
  }

  /** Suscribe este dispositivo (o renueva la suscripción) y la guarda en el servidor. Requiere permiso concedido. */
  async subscribe(): Promise<PushSetupResult> {
    if (!this.supported) return 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    const registration = await within(appServiceWorker(), 8000);
    if (!registration) return 'unsupported';
    const publicKey = await this.loadPublicKey();
    if (!publicKey) return 'not-configured';
    try {
      await within(navigator.serviceWorker.ready, 8000);
      let subscription = await registration.pushManager.getSubscription();
      if (subscription && !sameServerKey(subscription, publicKey)) {
        await subscription.unsubscribe().catch(() => false);
        subscription = null;
      }
      subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(publicKey) });
      const client = await this.auth.supabase();
      const { error } = await client.functions.invoke('send-push', { body: { action: 'subscribe', subscription: subscription.toJSON() } });
      if (error) {
        if ((await this.statusOf(error)) === 503) return 'not-configured';
        return 'error';
      }
      return 'ok';
    } catch (error) {
      return error instanceof DOMException && error.name === 'NotAllowedError' ? 'denied' : 'error';
    }
  }

  /** Quita este dispositivo. */
  async unsubscribe(): Promise<void> {
    const client = await this.auth.supabase();
    await forgetPushDevice(client);
  }

  /** Envía un aviso de prueba a los dispositivos de la persona. Devuelve el mensaje de error o null si salió bien. */
  async sendTest(): Promise<string | null> {
    const client = await this.auth.supabase();
    const { error } = await client.functions.invoke('send-push', { body: { action: 'test' } });
    if (!error) return null;
    return (await this.messageOf(error)) || 'No se pudo enviar el aviso de prueba.';
  }

  private async loadPublicKey(): Promise<string | null> {
    if (this.publicKey) return this.publicKey;
    try {
      const client = await this.auth.supabase();
      const { data, error } = await client.functions.invoke<{ publicKey?: string }>('send-push', { method: 'GET' });
      if (error || !data?.publicKey) return null;
      this.publicKey = data.publicKey;
      return this.publicKey;
    } catch {
      return null;
    }
  }

  private async statusOf(error: unknown): Promise<number> {
    return error instanceof FunctionsHttpError || error instanceof FunctionsRelayError
      ? ((error.context as Response | undefined)?.status ?? 0)
      : 0;
  }

  private async messageOf(error: unknown): Promise<string> {
    if (!(error instanceof FunctionsHttpError || error instanceof FunctionsRelayError)) return '';
    try {
      const payload = (await (error.context as Response).json()) as { error?: string };
      return payload.error ?? '';
    } catch {
      return '';
    }
  }
}
