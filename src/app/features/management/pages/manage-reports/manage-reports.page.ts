import { ChangeDetectorRef, Component, OnInit, ViewChild, inject } from '@angular/core';
import { REPORT_CATEGORIES, REPORT_STATUS_LABELS } from '../../../../core/constants/catalogs';
import {
  STATUS_DESCRIPTIONS, allowedNextStatuses, statusNeedsEvidence, statusNeedsNote,
} from '../../../../core/constants/report-rules';
import type { Profile } from '../../../../core/models/profile.model';
import type { PublicReport, ReportEvidence, ReportStatus } from '../../../../core/models/report.model';
import { ProfileService } from '../../../../core/services/profile.service';
import { ReportMediaService } from '../../../../core/services/report-media.service';
import { ReportsService } from '../../../../core/services/reports.service';
import { friendlyDataError } from '../../../../core/utils/data-errors';
import { timeAgo } from '../../../../core/utils/geo';
import { MediaPickerComponent } from '../../../../shared/components/media-picker/media-picker.component';
import type { ProcessedMedia } from '../../../../core/utils/media';
import { STATUS_COLORS } from '../../../../shared/components/community-scene/community-scene.component';

type Filter = 'activos' | ReportStatus;

const STATUS_ORDER: ReportStatus[] = ['en_revision', 'en_proceso', 'resuelto', 'rechazado'];

/**
 * Gestión de reportes (RF-16, RF-17).
 * - Institución: los reportes que tiene asignados (RF-42); cambia el estado y sube la evidencia del "Después".
 * - Administrador: revisa reportes nuevos, los acepta y publica, o los rechaza/restaura.
 */
@Component({
  selector: 'app-manage-reports',
  templateUrl: './manage-reports.page.html',
  styleUrls: ['./manage-reports.page.scss'],
  standalone: false,
})
export class ManageReportsPage implements OnInit {
  private readonly profiles = inject(ProfileService);
  private readonly reportsService = inject(ReportsService);
  private readonly media = inject(ReportMediaService);
  private readonly changeDetector = inject(ChangeDetectorRef);

  readonly statusLabels = REPORT_STATUS_LABELS;
  readonly statusColors = STATUS_COLORS;
  readonly statusDescriptions = STATUS_DESCRIPTIONS;
  readonly statusOrder = STATUS_ORDER;

  profile: Profile | null = null;
  reports: PublicReport[] = [];
  loading = true;
  error = '';
  feedback = '';
  /** Reporte que la administración está aprobando con el botón directo. */
  approvingId: string | null = null;
  filter: Filter = 'activos';
  search = '';

  /** Reporte abierto para gestionar. */
  openId: string | null = null;
  target: ReportStatus | null = null;
  note = '';
  newEvidence: ProcessedMedia[] = [];
  @ViewChild(MediaPickerComponent) private evidencePicker?: MediaPickerComponent;
  evidenceProcessing = false;
  evidence: (ReportEvidence & { url: string | null })[] = [];
  loadingEvidence = false;
  saving = false;
  actionError = '';
  /** Reporte en la vista previa (historial y antes/después). */
  preview: PublicReport | null = null;

  private viewEntered = false;

  /** Ionic deja la página en memoria: al volver a ella se recargan los datos (la primera vez ya cargó ngOnInit). */
  ionViewWillEnter(): void {
    if (this.viewEntered && this.profile) void this.load();
    this.viewEntered = true;
  }

  async ngOnInit(): Promise<void> {
    try {
      this.profile = await this.profiles.getMyProfile();
      await this.load();
    } catch (error) {
      this.error = friendlyDataError(error);
      this.loading = false;
      this.changeDetector.markForCheck();
    }
  }

  get isAdmin(): boolean {
    return this.profile?.role === 'administrator';
  }

  get isOrganization(): boolean {
    return this.profile?.role === 'organization';
  }

  /** La institución necesita una provincia en su perfil para saber qué reportes le tocan. */
  get missingJurisdiction(): boolean {
    return this.profile?.role === 'institution' && !this.profile.province;
  }

  get jurisdiction(): string {
    const p = this.profile;
    if (!p) return '';
    if (this.isAdmin) return 'todo el país';
    return [...new Set([p.municipality?.trim(), p.province].filter(Boolean))].join(', ');
  }

  /** Categorías que atiende la institución (RF-42); vacío = todas. */
  get serviceCategories(): string {
    const values = this.profile?.service_categories;
    if (!values?.length) return '';
    return values.map((value) => REPORT_CATEGORIES.find((category) => category.value === value)?.label ?? value).join(', ');
  }

  count(filter: Filter): number {
    if (filter === 'activos') return this.reports.filter((report) => isActive(report.status)).length;
    return this.reports.filter((report) => report.status === filter).length;
  }

  get visible(): PublicReport[] {
    const term = normalize(this.search);
    return this.reports
      .filter((report) => (this.filter === 'activos' ? isActive(report.status) : report.status === this.filter))
      .filter((report) => !term || normalize([report.title, report.description, report.sector, report.municipality, report.address].join(' ')).includes(term))
      // Lo más antiguo primero entre los activos: es lo que más tiempo lleva esperando.
      .sort((a, b) => (this.filter === 'activos' ? a.created_at.localeCompare(b.created_at) : b.created_at.localeCompare(a.created_at)));
  }

  categoryOf(report: PublicReport) {
    return REPORT_CATEGORIES.find((item) => item.value === report.category) ?? REPORT_CATEGORIES[REPORT_CATEGORIES.length - 1];
  }

  place(report: PublicReport): string {
    return [...new Set([report.sector, report.municipality, report.province].filter(Boolean))].join(', ') || 'Sin zona indicada';
  }

  waiting(report: PublicReport): string {
    return timeAgo(report.status_updated_at ?? report.created_at);
  }

  coverOf(report: PublicReport): string | null {
    return this.media.coverUrl(report.cover_path);
  }

  nextStatuses(report: PublicReport): ReportStatus[] {
    return allowedNextStatuses(this.profile?.role, report.status);
  }

  needsNote(status: ReportStatus | null): boolean {
    return !!status && statusNeedsNote(status);
  }

  needsEvidence(status: ReportStatus | null): boolean {
    return !!status && statusNeedsEvidence(status);
  }

  setFilter(filter: Filter): void {
    this.filter = filter;
    this.close();
  }

  async toggle(report: PublicReport): Promise<void> {
    if (this.openId === report.id) {
      this.close();
      return;
    }
    this.close();
    this.openId = report.id;
    this.feedback = '';
    if (report.evidence_count) await this.loadEvidence(report);
  }

  close(): void {
    this.openId = null;
    this.target = null;
    this.note = '';
    this.newEvidence = [];
    this.evidence = [];
    this.actionError = '';
  }

  choose(status: ReportStatus): void {
    this.target = this.target === status ? null : status;
    this.actionError = '';
  }

  /** ¿Este reporte espera la aprobación de la administración? */
  isPending(report: PublicReport): boolean {
    return report.status === 'en_revision' || report.status === 'reportado';
  }

  /** Botón directo de la administración: acepta el reporte y lo publica (pasa a «En proceso»). */
  async quickApprove(report: PublicReport): Promise<void> {
    if (this.approvingId || this.saving) return;
    this.approvingId = report.id;
    this.feedback = '';
    this.error = '';
    this.changeDetector.markForCheck();
    try {
      await this.reportsService.setStatus(report.id, 'en_proceso', 'Aprobado por administración');
      this.feedback = `Reporte aprobado: «${report.title}». Ya es visible para la comunidad.`;
      this.close();
      await this.load();
    } catch (error) {
      this.error = friendlyDataError(error);
    } finally {
      this.approvingId = null;
      this.changeDetector.markForCheck();
    }
  }

  /** Aplica el cambio de estado; si es "Resuelto", sube antes las fotos de evidencia. */
  async apply(report: PublicReport): Promise<void> {
    const status = this.target;
    if (!status || this.saving) return;
    if (this.needsNote(status) && !this.note.trim()) {
      this.actionError = 'Escribe el motivo del rechazo: la persona que reportó lo verá.';
      return;
    }
    if (this.needsEvidence(status) && !this.newEvidence.length && !this.evidence.length) {
      this.actionError = 'Sube al menos una foto de cómo quedó el lugar.';
      return;
    }
    if (this.evidenceProcessing) {
      this.actionError = 'Espera a que terminen de procesarse las fotos.';
      return;
    }

    this.saving = true;
    this.actionError = '';
    try {
      if (this.needsEvidence(status) && this.newEvidence.length) {
        const result = await this.media.uploadEvidence(report.id, this.newEvidence);
        // Lo que ya subió no se vuelve a subir si el cambio de estado falla y se reintenta.
        const failed = result.failed.map((index) => this.newEvidence[index]).filter(Boolean);
        if (result.evidence.length) {
          this.evidencePicker?.clear();
          this.newEvidence = failed;
          await this.loadEvidence(report);
        }
        if (result.failed.length && !result.evidence.length && !this.evidence.length) {
          throw result.firstError ?? new Error('No se pudo subir la evidencia.');
        }
      }
      await this.reportsService.setStatus(report.id, status, this.note);
      this.feedback = `“${report.title}” pasó a ${this.statusLabels[status]}.`;
      this.close();
      await this.load();
    } catch (error) {
      this.actionError = friendlyDataError(error);
    } finally {
      this.saving = false;
      this.changeDetector.markForCheck();
    }
  }

  async removeEvidence(report: PublicReport, item: ReportEvidence): Promise<void> {
    try {
      await this.media.removeEvidence(item);
      await this.loadEvidence(report);
    } catch (error) {
      this.actionError = friendlyDataError(error);
      this.changeDetector.markForCheck();
    }
  }

  private async loadEvidence(report: PublicReport): Promise<void> {
    this.loadingEvidence = true;
    this.changeDetector.markForCheck();
    try {
      const items = await this.media.listEvidence(report.id);
      this.evidence = items.map((item) => ({ ...item, url: this.media.coverUrl(item.path) }));
    } catch {
      this.evidence = [];
    } finally {
      this.loadingEvidence = false;
      this.changeDetector.markForCheck();
    }
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.error = '';
    try {
      const profile = this.profile;
      if (!profile || this.missingJurisdiction) {
        this.reports = [];
      } else if (this.isOrganization) {
        this.reports = await this.reportsService.listJoined();
      } else {
        this.reports = await this.reportsService.listManaged(this.isAdmin ? 'all' : 'assigned');
      }
    } catch (error) {
      this.error = friendlyDataError(error);
    } finally {
      this.loading = false;
      this.changeDetector.markForCheck();
    }
  }
}

function isActive(status: ReportStatus): boolean {
  return status !== 'resuelto' && status !== 'rechazado';
}

function normalize(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}
