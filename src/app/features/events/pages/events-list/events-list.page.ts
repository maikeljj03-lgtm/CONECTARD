import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { ROLE_LABELS } from '../../../../core/constants/catalogs';
import { DR_PROVINCES } from '../../../../core/constants/geography';
import type { CommunityEvent } from '../../../../core/models/community.model';
import { AuthService } from '../../../../core/services/auth.service';
import { EventsService } from '../../../../core/services/events.service';
import { friendlyDataError } from '../../../../core/utils/data-errors';

type Tab = 'proximas' | 'mias' | 'pasadas';

/** Jornadas comunitarias (RF-27): próximas, las mías (organizo o me inscribí) y pasadas. Pública. */
@Component({
  selector: 'app-events-list',
  templateUrl: './events-list.page.html',
  styleUrls: ['./events-list.page.scss'],
  standalone: false,
})
export class EventsListPage implements OnInit {
  private readonly eventsService = inject(EventsService);
  private readonly auth = inject(AuthService);
  private readonly changeDetector = inject(ChangeDetectorRef);

  readonly provinces = DR_PROVINCES;
  readonly roleLabels = ROLE_LABELS;

  signedIn = false;
  tab: Tab = 'proximas';
  province = '';
  events: CommunityEvent[] = [];
  loading = true;
  error = '';
  private loadRequest = 0;

  async ngOnInit(): Promise<void> {
    this.signedIn = !!this.auth.getCachedCurrentUser();
    await this.load();
  }

  async setTab(tab: Tab): Promise<void> {
    this.tab = tab;
    await this.load();
  }

  async setProvince(province: string): Promise<void> {
    this.province = province;
    await this.load();
  }

  spotsLeft(event: CommunityEvent): number | null {
    return event.capacity === null ? null : Math.max(0, event.capacity - event.attendee_count);
  }

  private viewEntered = false;

  /** Ionic deja la página en memoria: al volver a ella se recargan los datos (la primera vez ya cargó ngOnInit). */
  ionViewWillEnter(): void {
    // La sesión pudo cambiar mientras la página estaba en memoria (por ejemplo, inició sesión desde otra pantalla).
    this.signedIn = !!this.auth.getCachedCurrentUser();
    if (this.viewEntered) void this.load();
    this.viewEntered = true;
  }

  private async load(): Promise<void> {
    const request = ++this.loadRequest;
    this.loading = true;
    this.error = '';
    this.changeDetector.markForCheck();
    try {
      const events = await this.eventsService.list({
        past: this.tab === 'pasadas',
        mine: this.tab === 'mias',
        province: this.province || null,
      });
      if (request === this.loadRequest) this.events = events;
    } catch (error) {
      if (request === this.loadRequest) {
        this.error = friendlyDataError(error);
        this.events = [];
      }
    } finally {
      if (request === this.loadRequest) {
        this.loading = false;
        this.changeDetector.markForCheck();
      }
    }
  }
}
