import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { ActivationEnd, NavigationEnd, Router } from '@angular/router';
import { NavController } from '@ionic/angular/lazy';
import { Subscription, filter } from 'rxjs';
import type { AdminDashboard } from '../../../../core/models/admin.model';
import { AdminService } from '../../../../core/services/admin.service';
import { AuthService } from '../../../../core/services/auth.service';
import { NotificationsService } from '../../../../core/services/notifications.service';
import { ProfileService } from '../../../../core/services/profile.service';
import { RolesService } from '../../../../core/services/roles.service';
import { t } from '../../../../core/i18n/i18n';
import type { MessageKey } from '../../../../core/i18n/messages';

interface NavItem {
  path: string;
  icon: string;
  label: string;
  badge?: keyof AdminDashboard['queues'];
}

/** Consola de administración: menú lateral, encabezado y contenido (RF-39). */
@Component({
  selector: 'app-admin-shell',
  templateUrl: './admin-shell.component.html',
  styleUrls: ['./admin-shell.component.scss'],
  standalone: false,
})
export class AdminShellComponent implements OnInit, OnDestroy {
  private readonly admin = inject(AdminService);
  private readonly router = inject(Router);
  private readonly nav = inject(NavController);
  private readonly auth = inject(AuthService);
  private readonly roles = inject(RolesService);
  private readonly notifications = inject(NotificationsService);
  private readonly profiles = inject(ProfileService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private subscription?: Subscription;

  readonly groups: { title: string; items: NavItem[] }[] = [
    { title: 'General', items: [{ path: 'resumen', icon: 'bar-chart', label: 'Resumen' }] },
    {
      title: 'Gestión',
      items: [
        { path: 'usuarios', icon: 'users', label: 'Usuarios' },
        { path: 'reportes', icon: 'file-text', label: 'Reportes', badge: 'stale_reports' },
      ],
    },
    {
      title: 'Moderación',
      items: [
        { path: 'denuncias', icon: 'flag', label: 'Denuncias', badge: 'flags' },
        { path: 'verificaciones', icon: 'shield-check', label: 'Verificaciones', badge: 'verifications' },
        { path: 'voluntarios', icon: 'heart', label: 'Voluntarios', badge: 'volunteers' },
      ],
    },
    {
      title: 'Ciudad',
      items: [
        { path: 'sensores', icon: 'cpu', label: 'Sensores' },
        { path: 'catastro', icon: 'layers', label: 'Catastro' },
      ],
    },
    { title: 'Control', items: [{ path: 'auditoria', icon: 'history', label: 'Auditoría' }] },
  ];

  queues: AdminDashboard['queues'] | null = null;
  title = '';
  subtitle = '';
  myName = '';
  readonly today = new Date();

  async ngOnInit(): Promise<void> {
    this.readTitle();
    this.subscription = this.router.events.pipe(filter((event) => event instanceof NavigationEnd || event instanceof ActivationEnd)).subscribe((event) => {
      if (event instanceof ActivationEnd) {
        this.readTitle();
        return;
      }
      this.readTitle();
      void this.loadQueues();
    });
    const [profile] = await Promise.allSettled([this.profiles.getMyProfile(), this.loadQueues()]);
    if (profile.status === 'fulfilled') this.myName = profile.value.full_name;
    this.changeDetector.markForCheck();
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
  }

  badge(item: NavItem): number {
    return item.badge && this.queues ? this.queues[item.badge] ?? 0 : 0;
  }

  groupKey(title: string): MessageKey {
    const keys: Record<string, MessageKey> = {
      General: 'rf56.admin.group.general', Gestión: 'rf56.admin.group.gestión',
      Moderación: 'rf56.admin.group.moderation', Ciudad: 'rf56.admin.group.ciudad', Control: 'rf56.admin.group.control',
    };
    return keys[title] ?? 'rf56.admin.group.general';
  }

  navKey(path: string): MessageKey {
    const key = `rf56.admin.nav.${path}` as MessageKey;
    return key;
  }

  async signOut(): Promise<void> {
    await this.notifications.stop().catch(() => undefined);
    await this.auth.signOut();
    this.roles.clearCache();
    // Raíz nueva: Ionic descarta las páginas en memoria (la siguiente cuenta no ve datos de esta).
    await this.nav.navigateRoot('/landing', { replaceUrl: true });
  }

  private async loadQueues(): Promise<void> {
    try {
      this.queues = (await this.admin.dashboard()).queues;
    } catch {
      this.queues = null;
    }
    this.changeDetector.markForCheck();
  }

  /** Título de la sección activa: el de la ruta más profunda (se lee desde la raíz, sin depender del momento de carga). */
  private readTitle(): void {
    let snapshot = this.router.routerState.snapshot.root;
    while (snapshot.firstChild) snapshot = snapshot.firstChild;
    const rawTitle = (snapshot.data['title'] as string) ?? 'Administración';
    const titleKeys: Record<string, MessageKey> = {
      'Resumen general': 'rf56.admin.title.resumen', Resumen: 'rf56.admin.title.resumen',
      'Usuarios y roles': 'rf56.admin.title.usuarios', Usuarios: 'rf56.admin.title.usuarios',
      Reportes: 'rf56.admin.title.reportes', Denuncias: 'rf56.admin.title.denuncias',
      Verificaciones: 'rf56.admin.title.verificaciones', Voluntarios: 'rf56.admin.title.voluntarios',
      Sensores: 'rf56.admin.title.sensores', Catastro: 'rf56.admin.title.catastro', Auditoría: 'rf56.admin.title.auditoria',
    };
    this.title = titleKeys[rawTitle] ? t(titleKeys[rawTitle]) : t('rf56.admin.heading');
    this.subtitle = (snapshot.data['subtitle'] as string) ?? '';
    this.changeDetector.markForCheck();
  }
}
