import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import { FormBuilder, Validators } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { REPORT_CATEGORIES, REPORT_STATUS_LABELS, ROLE_LABELS } from '../../../../core/constants/catalogs';
import { DR_PROVINCES } from '../../../../core/constants/geography';
import { PERMISSION_LABELS, ROLE_PERMISSIONS } from '../../../../core/constants/permissions';
import type { Profile } from '../../../../core/models/profile.model';
import type { MyReport, PublicReport } from '../../../../core/models/report.model';
import type { VerificationRequest } from '../../../../core/models/verification.model';
import { ProfileService } from '../../../../core/services/profile.service';
import { ReportsService } from '../../../../core/services/reports.service';
import { RolesService } from '../../../../core/services/roles.service';
import { VerificationService } from '../../../../core/services/verification.service';
import { friendlyDataError } from '../../../../core/utils/data-errors';
import { BADGES, levelProgress, type BadgeId, type Progress } from '../../../../core/models/engagement.model';
import type { MessageKey } from '../../../../core/i18n/messages';
import { EngagementService } from '../../../../core/services/engagement.service';
import { initialsOf } from '../../../../core/utils/text';

@Component({
  selector: 'app-profile',
  templateUrl: './profile.page.html',
  styleUrls: ['./profile.page.scss'],
  standalone: false,
})
export class ProfilePage implements OnInit {
  private readonly formBuilder = inject(FormBuilder);
  private readonly profiles = inject(ProfileService);
  private readonly reports = inject(ReportsService);
  private readonly verification = inject(VerificationService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly roles = inject(RolesService);
  private readonly route = inject(ActivatedRoute);
  private readonly engagement = inject(EngagementService);

  /** Llegó aquí porque intentó entrar a una sección sin permiso. */
  readonly noPermission = this.route.snapshot.queryParamMap.has('sinPermiso');
  requestingVolunteer = false;

  readonly provinces = DR_PROVINCES;
  readonly roleLabels = ROLE_LABELS;
  readonly statusLabels = REPORT_STATUS_LABELS;

  profile: Profile | null = null;
  myReports: MyReport[] = [];
  joinedReports: PublicReport[] = [];
  joinedReportsError = '';
  lastRequest: VerificationRequest | null = null;
  loading = true;
  loadError = '';
  saving = false;
  uploading = false;
  message = '';
  notice = '';
  /** Puntos, nivel y medallas (RF-37). */
  progress: Progress | null = null;
  readonly badges = BADGES;
  selectedBadgeId: BadgeId | null = null;
  readonly badgeGuideKeys: Record<BadgeId, MessageKey> = {
    primer_reporte: 'profile.badges.guide.firstReport',
    reportero: 'profile.badges.guide.reporter',
    problema_resuelto: 'profile.badges.guide.solved',
    barrio_mejor: 'profile.badges.guide.neighborhood',
    solidario: 'profile.badges.guide.supporter',
    voz_comunidad: 'profile.badges.guide.voice',
    manos_a_la_obra: 'profile.badges.guide.attendance',
    voluntario_constante: 'profile.badges.guide.volunteer',
    organizador: 'profile.badges.guide.organizer',
    solucionador: 'profile.badges.guide.solver',
  };
  savingPreference = false;
  preferenceMessage = '';

  readonly form = this.formBuilder.nonNullable.group({
    full_name: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(80)]],
    province: [''],
    municipality: ['', [Validators.maxLength(80)]],
    sector: ['', [Validators.maxLength(80)]],
    bio: ['', [Validators.maxLength(280)]],
  });

  async ngOnInit(): Promise<void> {
    await this.loadProfile(true);
  }

  private viewEntered = false;

  /** Ionic deja la página en memoria: al volver a ella se recargan los datos (la primera vez ya cargó ngOnInit). */
  ionViewWillEnter(): void {
    // No pisa el formulario si la persona tiene cambios sin guardar.
    if (this.viewEntered) void this.loadProfile(!this.form.dirty);
    this.viewEntered = true;
  }

  private async loadProfile(fillForm: boolean): Promise<void> {
    try {
      this.profile = await this.profiles.getMyProfile();
      if (fillForm) this.fillForm(this.profile);
      // Lo demás no bloquea la página si aún no se aplicaron sus migraciones.
      const [reports, requests, progress, joinedReports] = await Promise.allSettled([
        this.reports.getMyReports(), this.verification.getMyRequests(), this.engagement.myProgress(),
        this.profile.role === 'volunteer' ? this.reports.listJoined() : Promise.resolve([] as PublicReport[]),
      ]);
      if (reports.status === 'fulfilled') this.myReports = reports.value;
      if (requests.status === 'fulfilled') this.lastRequest = requests.value[0] ?? null;
      if (progress.status === 'fulfilled') this.progress = progress.value;
      if (joinedReports.status === 'fulfilled') this.joinedReports = joinedReports.value;
      else this.joinedReportsError = friendlyDataError(joinedReports.reason);
    } catch (error) {
      this.loadError = friendlyDataError(error);
    } finally {
      this.loading = false;
      this.changeDetector.markForCheck();
    }
  }

  get levelPercent(): number {
    return this.progress ? levelProgress(this.progress) : 0;
  }

  get pointsToNext(): number | null {
    const p = this.progress;
    return p && p.next_level_points !== null ? Math.max(0, p.next_level_points - p.points) : null;
  }

  hasBadge(id: string): boolean {
    return !!this.progress?.badges.some((badge) => badge.badge === id);
  }

  /** Cuántas acciones lleva hacia una medalla (para mostrar "3/10"). */
  badgeCount(action: string): number {
    return (this.progress?.actions as Record<string, number> | undefined)?.[action] ?? 0;
  }

  selectBadge(id: BadgeId): void {
    this.selectedBadgeId = id;
  }

  get selectedBadge() {
    return this.badges.find((badge) => badge.id === this.selectedBadgeId) ?? null;
  }

  badgeProgress(badge: (typeof BADGES)[number]): number {
    return Math.min(this.badgeCount(badge.action), badge.needed);
  }

  /** Preferencias de privacidad y correo (RF-35, RF-38). */
  async setPreference(key: 'show_in_ranking' | 'weekly_digest', value: boolean): Promise<void> {
    if (!this.profile) return;
    this.savingPreference = true;
    this.preferenceMessage = '';
    const previous = this.profile[key];
    this.profile = { ...this.profile, [key]: value };
    try {
      await this.engagement.updatePreferences({ [key]: value });
      this.preferenceMessage = 'Preferencia guardada.';
    } catch (error) {
      this.profile = { ...this.profile, [key]: previous };
      this.preferenceMessage = friendlyDataError(error);
    } finally {
      this.savingPreference = false;
      this.changeDetector.markForCheck();
    }
  }

  get initials(): string {
    const name = this.profile?.full_name?.trim() || '?';
    return initialsOf(name);
  }

  get bioLength(): number {
    return this.form.controls.bio.value.length;
  }

  /** ¿Puede solicitar verificación? Cuentas que quieren representar una ONG/institución. */
  get canRequestVerification(): boolean {
    const profile = this.profile;
    if (!profile || ['organization', 'institution', 'administrator'].includes(profile.role)) return false;
    return this.lastRequest?.status !== 'pending';
  }

  /** Lo que el rol actual permite hacer (RF-03). */
  get myPermissions(): string[] {
    return this.profile ? ROLE_PERMISSIONS[this.profile.role].map((permission) => PERMISSION_LABELS[permission]) : [];
  }

  /** Un ciudadano puede activar su perfil de voluntario sin aprobación. */
  get canRequestVolunteer(): boolean {
    return this.profile?.role === 'citizen';
  }

  async activateVolunteer(): Promise<void> {
    this.requestingVolunteer = true;
    this.message = '';
    this.notice = '';
    try {
      this.profile = await this.roles.activateVolunteer();
      this.notice = 'Tu perfil ya está activo como voluntario.';
    } catch (error) {
      this.message = friendlyDataError(error);
    } finally {
      this.requestingVolunteer = false;
      this.changeDetector.markForCheck();
    }
  }

  categoryLabel(value: string): string {
    return REPORT_CATEGORIES.find((category) => category.value === value)?.label ?? value;
  }

  async save(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this.saving = true;
    this.message = '';
    this.notice = '';
    try {
      const value = this.form.getRawValue();
      this.profile = await this.profiles.updateMyProfile({
        full_name: value.full_name,
        province: value.province || null,
        municipality: value.municipality,
        sector: value.sector,
        bio: value.bio,
      });
      this.fillForm(this.profile);
      this.form.markAsPristine();
      this.notice = 'Perfil actualizado.';
    } catch (error) {
      this.message = friendlyDataError(error);
    } finally {
      this.saving = false;
      this.changeDetector.markForCheck();
    }
  }

  async onAvatarSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const problem = this.profiles.validateAvatar(file);
    if (problem) {
      this.message = problem;
      return;
    }
    this.uploading = true;
    this.message = '';
    this.notice = '';
    try {
      this.profile = await this.profiles.uploadAvatar(file);
      this.notice = 'Foto actualizada.';
    } catch (error) {
      this.message = friendlyDataError(error);
    } finally {
      this.uploading = false;
      this.changeDetector.markForCheck();
    }
  }

  private fillForm(profile: Profile): void {
    this.form.reset({
      full_name: profile.full_name ?? '',
      province: profile.province ?? '',
      municipality: profile.municipality ?? '',
      sector: profile.sector ?? '',
      bio: profile.bio ?? '',
    });
  }
}
