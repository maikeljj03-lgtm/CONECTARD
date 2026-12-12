import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostListener, NgZone, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { Subscription, filter } from 'rxjs';
import { t } from '../../../core/i18n/i18n';
import { AiError, AiService, type ChatTurn } from '../../../core/services/ai.service';
import { AuthService } from '../../../core/services/auth.service';

/** Pantallas de la app que el asistente puede mencionar; se convierten en enlaces. */
const APP_ROUTES = ['/reportes/nuevo', '/reportes/mios', '/explorar', '/jornadas', '/ranking', '/notificaciones', '/perfil', '/gestion'];
const ROUTE_PATTERN = new RegExp(`(${APP_ROUTES.map((route) => route.replace(/\//g, '\\/')).join('|')})(?![\\w/-])`, 'g');
const MAX_STORED_TURNS = 30;
/** Pantallas donde no tiene sentido (acceso, bienvenida y textos legales). */
const HIDDEN_ON = [/^\/$/, /^\/landing/, /^\/auth/, /^\/terminos/, /^\/privacidad/];

export interface MessagePart {
  text: string;
  route: string | null;
}

/** Divide un texto en partes normales y enlaces a pantallas de la app (sin HTML: nada se inyecta). */
export function splitRoutes(text: string): MessagePart[] {
  const parts: MessagePart[] = [];
  let last = 0;
  for (const match of text.matchAll(ROUTE_PATTERN)) {
    const index = match.index ?? 0;
    if (index > last) parts.push({ text: text.slice(last, index), route: null });
    parts.push({ text: match[0], route: match[0] });
    last = index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), route: null });
  return parts;
}

/** Quita marcas de Markdown sueltas (**negrita**, # títulos) que a veces aparecen en la respuesta. */
export function plainText(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .trim();
}

/**
 * Asistente de ConectaRD (RF-47): botón flotante con un chat que responde dudas sobre la
 * plataforma y sobre los reportes de la propia persona. Solo aparece con la sesión iniciada.
 */
@Component({
  selector: 'app-assistant-chat',
  templateUrl: './assistant-chat.component.html',
  styleUrls: ['./assistant-chat.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AssistantChatComponent implements OnInit, OnDestroy {
  private readonly ai = inject(AiService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly zone = inject(NgZone);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly subscriptions = new Subscription();
  private stopAuthListener?: () => void;
  @ViewChild('input') private input?: ElementRef<HTMLTextAreaElement>;
  @ViewChild('log') private log?: ElementRef<HTMLElement>;
  @ViewChild('photoInput') private photoInput?: ElementRef<HTMLInputElement>;

  /** Foto elegida para la próxima pregunta y su vista previa. */
  photo: Blob | null = null;
  photoPreview = '';
  /** Foto que acompaña la pregunta pendiente (para reintentar con la misma foto). */
  private pendingPhoto: Blob | null = null;

  readonly suggestions = [t('chat.q1'), t('chat.q2'), t('chat.q3'), t('chat.q4')];

  visible = false;
  /** Hay sesión iniciada (el botón solo se muestra con sesión y fuera de las pantallas de acceso). */
  signedIn = false;
  private hiddenHere = true;
  private userId: string | null = null;
  open = false;
  messages: ChatTurn[] = [];
  draft = '';
  sending = false;
  error = '';
  unavailable = false;
  remaining: number | null = null;
  private storageKey = '';
  /** Identifica cada solicitud para ignorar respuestas que llegan después de borrar o cambiar de cuenta. */
  private requestVersion = 0;

  async ngOnInit(): Promise<void> {
    this.hiddenHere = this.isHidden(this.router.url);
    this.subscriptions.add(this.router.events.pipe(filter((event) => event instanceof NavigationEnd)).subscribe((event) => {
      this.hiddenHere = this.isHidden(event.urlAfterRedirects);
      if (this.hiddenHere) this.open = false;
      this.refreshVisibility();
    }));
    const user = await this.auth.getCurrentUser().catch(() => null);
    this.setUser(user?.id ?? null);
    try {
      const client = await this.auth.supabase();
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        this.zone.run(() => this.setUser(session?.user?.id ?? null));
      });
      this.stopAuthListener = () => data.subscription.unsubscribe();
    } catch {
      // Sin configuración de Supabase el asistente simplemente no aparece.
    }
  }

  ngOnDestroy(): void {
    this.requestVersion++;
    this.releasePhotos();
    this.subscriptions.unsubscribe();
    this.stopAuthListener?.();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.open) this.close();
  }

  toggle(): void {
    if (this.open) this.close();
    else {
      this.open = true;
      this.scrollSoon(true);
    }
  }

  close(): void {
    this.open = false;
    this.changeDetector.markForCheck();
  }

  parts(turn: ChatTurn): MessagePart[] {
    return splitRoutes(turn.role === 'assistant' ? plainText(turn.content) : turn.content);
  }

  onKeydown(event: KeyboardEvent): void {
    // Enter envía; Shift+Enter hace un salto de línea.
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void this.send();
    }
  }

  async ask(question: string): Promise<void> {
    this.draft = question;
    await this.send();
  }

  get canSend(): boolean {
    return !this.sending && !this.unavailable && (!!this.draft.trim() || !!this.photo);
  }

  get canRetry(): boolean {
    const last = this.messages.at(-1);
    return !this.sending && !this.unavailable && last?.role === 'user' && !(last.hadPhoto && !this.pendingPhoto);
  }

  get needsPhotoAgain(): boolean {
    const last = this.messages.at(-1);
    return !this.sending && last?.role === 'user' && !!last.hadPhoto && !this.pendingPhoto;
  }

  pickPhoto(): void {
    this.photoInput?.nativeElement.click();
  }

  onPhotoSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      this.error = t('chat.photoType');
      this.changeDetector.markForCheck();
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      this.error = t('chat.photoBig');
      this.changeDetector.markForCheck();
      return;
    }
    this.removePhoto();
    this.photo = file;
    this.photoPreview = URL.createObjectURL(file);
    this.error = '';
    this.scrollSoon(true);
  }

  removePhoto(): void {
    if (this.photoPreview) URL.revokeObjectURL(this.photoPreview);
    this.photo = null;
    this.photoPreview = '';
    this.changeDetector.markForCheck();
  }

  async send(): Promise<void> {
    const photo = this.photo;
    const text = this.draft.trim() || (photo ? t('chat.photoQuestion') : '');
    if (!text || this.sending || this.unavailable) return;
    if (text.length > 1500) {
      this.error = 'Tu mensaje es muy largo: usa hasta 1500 caracteres.';
      return;
    }
    const turn: ChatTurn = { role: 'user', content: text };
    if (photo) {
      // La vista previa pasa al mensaje; ya no es de la caja de escribir.
      turn.photoUrl = this.photoPreview;
      turn.hadPhoto = true;
      this.photo = null;
      this.photoPreview = '';
    }
    this.pendingPhoto = photo;
    this.messages = [...this.messages, turn];
    this.draft = '';
    await this.request();
  }

  /** Reintenta la última pregunta que no tuvo respuesta. */
  async retry(): Promise<void> {
    if (this.needsPhotoAgain) return;
    if (this.canRetry) await this.request();
  }

  clear(): void {
    // Una respuesta que llegue después de limpiar no debe volver a poblar el chat.
    this.requestVersion++;
    this.sending = false;
    this.releasePhotos();
    this.messages = [];
    this.error = '';
    this.persist();
    this.changeDetector.markForCheck();
  }

  private async request(): Promise<void> {
    const requestVersion = ++this.requestVersion;
    const requestUserId = this.userId;
    const photo = this.pendingPhoto;
    this.sending = true;
    this.error = '';
    this.persist();
    this.scrollSoon();
    try {
      const { reply, remaining } = await this.ai.chat(this.messages.slice(-12), photo);
      if (!this.isCurrentRequest(requestVersion, requestUserId)) return;
      this.pendingPhoto = null;
      this.messages = [...this.messages, { role: 'assistant', content: reply }];
      this.remaining = remaining;
      this.persist();
    } catch (error) {
      if (!this.isCurrentRequest(requestVersion, requestUserId)) return;
      if (error instanceof AiError && error.unavailable) this.unavailable = true;
      this.error = error instanceof AiError ? error.message : 'El asistente no pudo responder ahora.';
    } finally {
      if (this.isCurrentRequest(requestVersion, requestUserId)) {
        this.sending = false;
        this.scrollSoon(true);
      }
    }
  }

  private isCurrentRequest(version: number, userId: string | null): boolean {
    return version === this.requestVersion && userId === this.userId;
  }

  private setUser(id: string | null): void {
    if (id === this.userId) return;
    // Invalida cualquier respuesta de la cuenta anterior y permite usar el chat de la nueva cuenta.
    this.requestVersion++;
    this.sending = false;
    // Al cerrar sesión se borra la conversación guardada en este navegador (por si es un equipo compartido).
    if (!id && this.storageKey) {
      try {
        sessionStorage.removeItem(this.storageKey);
      } catch {
        // Sin almacenamiento: no hay nada que borrar.
      }
    }
    this.releasePhotos();
    this.userId = id;
    this.signedIn = !!id;
    this.open = false;
    this.error = '';
    this.unavailable = false;
    this.remaining = null;
    this.storageKey = id ? `conectard-asistente:${id}` : '';
    // Al cambiar de cuenta (o salir) no queda nada de la conversación anterior en pantalla.
    this.messages = id ? this.restore() : [];
    this.refreshVisibility();
  }

  /** Libera las vistas previas de fotos (memoria del navegador). */
  private releasePhotos(): void {
    for (const turn of this.messages) if (turn.photoUrl) URL.revokeObjectURL(turn.photoUrl);
    this.messages = this.messages.map(({ photoUrl: _photoUrl, ...turn }) => turn);
    this.pendingPhoto = null;
    this.removePhoto();
  }

  private refreshVisibility(): void {
    this.visible = this.signedIn && !this.hiddenHere;
    this.changeDetector.markForCheck();
  }

  private isHidden(url: string): boolean {
    const path = url.split(/[?#]/)[0] || '/';
    return HIDDEN_ON.some((pattern) => pattern.test(path));
  }

  private scrollSoon(focus = false): void {
    this.changeDetector.markForCheck();
    setTimeout(() => {
      const log = this.log?.nativeElement;
      if (log) log.scrollTop = log.scrollHeight;
      if (focus && this.open && !this.unavailable) this.input?.nativeElement.focus();
    });
  }

  private restore(): ChatTurn[] {
    if (!this.storageKey) return [];
    try {
      const raw = sessionStorage.getItem(this.storageKey);
      const parsed = raw ? (JSON.parse(raw) as ChatTurn[]) : [];
      return Array.isArray(parsed)
        ? parsed
            .filter((turn) => (turn?.role === 'user' || turn?.role === 'assistant') && typeof turn.content === 'string')
            .map((turn) => ({ role: turn.role, content: turn.content, ...(turn.hadPhoto === true ? { hadPhoto: true } : {}) }))
            .slice(-MAX_STORED_TURNS)
        : [];
    } catch {
      return [];
    }
  }

  private persist(): void {
    if (!this.storageKey) return;
    try {
      // Las fotos no se guardan: solo queda la marca de que la pregunta llevaba una.
      const stored = this.messages.slice(-MAX_STORED_TURNS).map(({ photoUrl: _photoUrl, ...turn }) => turn);
      sessionStorage.setItem(this.storageKey, JSON.stringify(stored));
    } catch {
      // Sin almacenamiento (modo privado): la conversación solo dura mientras la página siga abierta.
    }
  }
}
