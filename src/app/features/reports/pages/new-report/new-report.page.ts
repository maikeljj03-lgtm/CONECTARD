import { AfterViewInit, ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { FormBuilder, Validators } from '@angular/forms';
import * as L from 'leaflet';
import { Subscription, debounceTime } from 'rxjs';
import { REPORT_CATEGORIES, REPORT_STATUS_LABELS, type ReportCategoryValue } from '../../../../core/constants/catalogs';
import { DR_COUNTRY_BOUNDARY, DR_PROVINCES, isInsideDominicanRepublic } from '../../../../core/constants/geography';
import type { MyReport, PublicReport, SimilarReport } from '../../../../core/models/report.model';
import { AiError, AiService, type PhotoSuggestion } from '../../../../core/services/ai.service';
import { CommunityService } from '../../../../core/services/community.service';
import { ProfileService } from '../../../../core/services/profile.service';
import { ReportMediaService } from '../../../../core/services/report-media.service';
import { ReportsService } from '../../../../core/services/reports.service';
import { ReportDraftService, type OfflineReportDraft } from '../../../../core/services/report-draft.service';
import { ReverseGeocodingService } from '../../../../core/services/reverse-geocoding.service';
import { AuthService } from '../../../../core/services/auth.service';
import type { ProcessedMedia } from '../../../../core/utils/media';
import { MediaPickerComponent } from '../../../../shared/components/media-picker/media-picker.component';
import { friendlyDataError } from '../../../../core/utils/data-errors';
import { normalizeText } from '../../../../core/utils/report-filters';
import { locationErrorMessage, precisePosition, quickPosition } from '../../../../core/utils/geo';
import { t } from '../../../../core/i18n/i18n';

@Component({
  selector: 'app-new-report',
  templateUrl: './new-report.page.html',
  standalone: false,
})
export class NewReportPage implements OnInit, AfterViewInit, OnDestroy {
  private readonly formBuilder = inject(FormBuilder);
  private readonly reports = inject(ReportsService);
  private readonly reportDrafts = inject(ReportDraftService);
  private readonly auth = inject(AuthService);
  private readonly reverseGeocoding = inject(ReverseGeocodingService);
  private readonly mediaService = inject(ReportMediaService);
  private readonly profiles = inject(ProfileService);
  private readonly ai = inject(AiService);
  private readonly community = inject(CommunityService);
  private readonly zone = inject(NgZone);
  private readonly changeDetector = inject(ChangeDetectorRef);

  @ViewChild('pickerMap') private pickerMap?: ElementRef<HTMLDivElement>;
  @ViewChild(MediaPickerComponent) private mediaPicker?: MediaPickerComponent;

  /** Fotos y videos listos para subir (RF-10, RF-11, ya comprimidos según RF-12). */
  media: ProcessedMedia[] = [];
  mediaProcessing = false;
  /** Archivos que no se pudieron subir tras crear el reporte (se pueden reintentar). */
  failedMedia: ProcessedMedia[] = [];
  uploadedMediaUrls: { url: string; kind: 'image' | 'video' }[] = [];
  uploadingMedia = false;
  mediaError = '';
  private map?: L.Map;
  private marker?: L.Marker;
  private resizeObserver?: ResizeObserver;
  private addressLookupVersion = 0;
  /** Para descartar respuestas viejas de "Usar mi ubicación" y no pisar un punto marcado a mano. */
  private locationRequest = 0;
  private manualPointVersion = 0;
  private formSubscription?: Subscription;
  private draftSubscription?: Subscription;
  private draftOwnerId: string | null = null;
  private restoringDraft = false;
  draftStatus = '';

  /** RF-45: reportes parecidos y abiertos a menos de 150 m (para apoyarlos en vez de repetirlos). */
  similar: SimilarReport[] = [];
  similarLoading = false;
  similarError = '';
  private similarKey = '';
  private similarVersion = 0;

  /** RF-44: categoría y título sugeridos a partir de la primera foto. */
  suggestion: PhotoSuggestion | null = null;
  suggesting = false;
  suggestionNote = '';
  suggestionApplied = false;
  private suggestedBlob: Blob | null = null;

  readonly categories = REPORT_CATEGORIES;
  readonly provinces = DR_PROVINCES;
  readonly statusLabels = REPORT_STATUS_LABELS;

  authorName = '';
  sending = false;
  locating = false;
  message = '';
  locationHint = '';
  created: MyReport | null = null;
  publicView: PublicReport | null = null;

  readonly form = this.formBuilder.nonNullable.group({
    title: ['', [Validators.required, Validators.minLength(5), Validators.maxLength(120)]],
    category: ['' as ReportCategoryValue | '', Validators.required],
    description: ['', [Validators.required, Validators.minLength(10), Validators.maxLength(2000)]],
    latitude: [null as number | null, Validators.required],
    longitude: [null as number | null, Validators.required],
    address: ['', Validators.maxLength(200)],
    province: [''],
    municipality: ['', Validators.maxLength(80)],
    sector: ['', Validators.maxLength(80)],
    is_anonymous: [false],
  });

  async ngOnInit(): Promise<void> {
    // Al cambiar el lugar, la categoría o el título, se buscan reportes parecidos cerca (RF-45).
    this.formSubscription = this.form.valueChanges.pipe(debounceTime(700)).subscribe(() => void this.checkSimilar());
    this.draftSubscription = this.form.valueChanges.pipe(debounceTime(900)).subscribe(() => void this.saveDraft());
    this.draftOwnerId = (await this.auth.getCurrentUser())?.id ?? null;
    const saved = this.draftOwnerId ? await this.reportDrafts.load(this.draftOwnerId).catch(() => null) : null;
    // Si la persona ya empezó a escribir mientras se cargaba (teléfonos lentos), se respeta lo que escribió.
    const draft = saved && !this.form.dirty ? saved : null;
    if (draft) this.restoreDraft(draft);
    else if (saved) void this.saveDraft();
    try {
      const profile = await this.profiles.getMyProfile();
      this.authorName = profile.full_name || 'Tu nombre';
      // Rellena la zona con la del perfil para ahorrar pasos.
      if (!draft) {
        const zone = this.form.getRawValue();
        this.form.patchValue({
          province: zone.province || (profile.province ?? ''),
          municipality: zone.municipality || (profile.municipality ?? ''),
          sector: zone.sector || (profile.sector ?? ''),
        });
      }
    } catch {
      this.authorName = 'Tu nombre';
    }
    if (draft) void this.checkSimilar();
    this.changeDetector.markForCheck();
  }

  ngAfterViewInit(): void {
    this.initMap();
    if (this.media.length) this.mediaPicker?.restore(this.media);
  }

  ngOnDestroy(): void {
    this.formSubscription?.unsubscribe();
    this.draftSubscription?.unsubscribe();
    void this.saveDraft();
    this.resizeObserver?.disconnect();
    this.map?.remove();
  }

  get descriptionLength(): number {
    return this.form.controls.description.value.length;
  }

  get hasLocation(): boolean {
    return this.form.controls.latitude.value !== null;
  }

  selectCategory(value: ReportCategoryValue): void {
    this.form.controls.category.setValue(value);
    this.form.controls.category.markAsTouched();
  }

  useMyLocation(): void {
    if (!navigator.geolocation) {
      this.locationHint = 'Tu navegador no permite obtener la ubicación. Marca el lugar en el mapa.';
      return;
    }
    this.locating = true;
    this.locationHint = '';
    const request = ++this.locationRequest;
    quickPosition()
      .then(({ coords }) => this.zone.run(() => {
        if (request !== this.locationRequest) return;
        this.locating = false;
        if (!isInsideDominicanRepublic(coords.latitude, coords.longitude)) {
          this.locationHint = 'Tu ubicación está fuera de República Dominicana. Marca el lugar en el mapa.';
          this.changeDetector.markForCheck();
          return;
        }
        this.setLocation(coords.latitude, coords.longitude, 16, `Ubicación obtenida con una precisión aproximada de ${Math.round(coords.accuracy)} m.`);
        // Si fue poco precisa (red o Wi-Fi), se afina con el GPS sin hacer esperar; solo si nadie movió el marcador.
        if (coords.accuracy > 150) {
          const pointVersion = this.manualPointVersion;
          precisePosition()
            .then((precise) => this.zone.run(() => {
              const better = precise.coords;
              if (request !== this.locationRequest || pointVersion !== this.manualPointVersion) return;
              if (better.accuracy >= coords.accuracy || !isInsideDominicanRepublic(better.latitude, better.longitude)) return;
              this.setLocation(better.latitude, better.longitude, 17, `Ubicación afinada con el GPS: precisión aproximada de ${Math.round(better.accuracy)} m.`);
            }))
            .catch(() => undefined);
        }
      }))
      .catch((error: unknown) => this.zone.run(() => {
        if (request !== this.locationRequest) return;
        this.locating = false;
        this.locationHint = locationErrorMessage(error);
        this.changeDetector.markForCheck();
      }));
  }

  async submit(): Promise<void> {
    // Evita reportes duplicados por doble toque o Enter repetido.
    if (this.sending || this.created) return;
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      if (!this.hasLocation) {
        this.message = 'Marca en el mapa dónde está el problema.';
      } else {
        const labels: Record<string, string> = {
          title: t('new.titleLabel'),
          category: t('new.category'),
          description: t('new.description'),
          latitude: t('new.step3'),
          longitude: t('new.step3'),
          address: t('new.reference'),
          province: t('new.province'),
          municipality: t('new.municipality'),
          sector: t('new.sector'),
        };
        const invalidFields = [...new Set(Object.entries(this.form.controls)
          .filter(([, control]) => control.invalid)
          .map(([name]) => labels[name] ?? name))];
        this.message = invalidFields.length
          ? t('new.invalidFields', { fields: invalidFields.join(', ') })
          : 'Revisa los campos marcados.';
      }
      return;
    }
    if (this.mediaProcessing) {
      this.message = 'Espera a que terminen de procesarse las fotos.';
      return;
    }
    this.sending = true;
    this.message = '';
    try {
      const value = this.form.getRawValue();
      this.created = await this.reports.create({
        title: value.title,
        description: value.description,
        category: value.category as ReportCategoryValue,
        latitude: value.latitude!,
        longitude: value.longitude!,
        address: value.address,
        province: value.province || null,
        municipality: value.municipality,
        sector: value.sector,
        is_anonymous: value.is_anonymous,
      });
      await this.clearDraft();
      this.similarVersion++;
      this.similar = [];
      // Las fotos se suben después de crear el reporte: se guardan en la carpeta de ese reporte.
      if (this.media.length) await this.uploadMedia(this.media, 0);
      // Se lee desde la vista pública para mostrar exactamente lo que verán los demás.
      this.publicView = await this.reports.getPublic(this.created.id).catch(() => null);
    } catch (error) {
      this.message = friendlyDataError(error);
    } finally {
      this.sending = false;
      this.changeDetector.markForCheck();
    }
  }

  /** Vuelve a intentar subir los archivos que fallaron. */
  async retryMedia(): Promise<void> {
    if (!this.created || !this.failedMedia.length) return;
    await this.uploadMedia(this.failedMedia, this.uploadedMediaUrls.length);
    this.changeDetector.markForCheck();
  }

  private async uploadMedia(items: ProcessedMedia[], startPosition: number): Promise<void> {
    if (!this.created) return;
    this.uploadingMedia = true;
    this.mediaError = '';
    this.changeDetector.markForCheck();
    try {
      const result = await this.mediaService.upload(this.created.id, items, startPosition);
      for (const media of result.uploaded) {
        this.uploadedMediaUrls.push({ url: await this.mediaService.publicUrl(media.path), kind: media.kind });
      }
      this.failedMedia = result.failed.map((index) => items[index]);
      if (this.failedMedia.length) {
        this.mediaError = `${this.failedMedia.length === 1 ? 'Un archivo no se pudo subir' : this.failedMedia.length + ' archivos no se pudieron subir'}: ${friendlyDataError(result.firstError)}`;
      }
    } catch (error) {
      this.failedMedia = items;
      this.mediaError = friendlyDataError(error);
    } finally {
      this.uploadingMedia = false;
    }
  }

  /** Si se vuelve a "Reportar" después de enviar uno, se empieza un reporte nuevo (salvo que falte reintentar archivos). */
  ionViewWillEnter(): void {
    if (this.created && !this.uploadingMedia && !this.failedMedia.length) this.startAnother();
  }

  startAnother(): void {
    this.restoringDraft = true;
    this.addressLookupVersion++;
    this.locationHint = '';
    this.created = null;
    this.publicView = null;
    this.failedMedia = [];
    this.uploadedMediaUrls = [];
    this.mediaError = '';
    this.similarVersion++;
    this.similar = [];
    this.similarKey = '';
    this.mediaPicker?.clear();
    this.form.reset({ ...this.form.getRawValue(), title: '', description: '', category: '', latitude: null, longitude: null, address: '', is_anonymous: false }, { emitEvent: false });
    this.restoringDraft = false;
    void this.clearDraft();
    this.marker?.remove();
    this.marker = undefined;
    this.changeDetector.markForCheck();
    setTimeout(() => this.map?.invalidateSize(), 0);
  }

  /** Fotos listas: se guardan y, si cambió la primera foto, se pide la sugerencia de categoría (RF-44). */
  onMediaReady(items: ProcessedMedia[]): void {
    this.media = items;
    void this.saveDraft();
    void this.suggestFromFirstPhoto();
  }

  private restoreDraft(draft: OfflineReportDraft): void {
    if (draft.ownerId !== this.draftOwnerId) return;
    this.restoringDraft = true;
    this.form.patchValue(draft.values, { emitEvent: false });
    this.media = draft.media ?? [];
    this.restoringDraft = false;
    const { latitude, longitude } = draft.values;
    if (this.map && latitude !== null && latitude !== undefined && longitude !== null && longitude !== undefined) {
      this.showMarker(latitude, longitude);
      this.map.setView([latitude, longitude], 16);
    }
    this.draftStatus = t('new.draftRestored');
  }

  private async saveDraft(): Promise<void> {
    const ownerId = this.draftOwnerId;
    if (!ownerId || this.restoringDraft || this.created) return;
    const values = this.form.getRawValue();
    const hasContent = !!(
      values.title.trim() || values.description.trim() || values.category || values.latitude !== null ||
      values.longitude !== null || values.address.trim() || this.media.length
    );
    if (!hasContent) {
      await this.reportDrafts.clear(ownerId).catch(() => undefined);
      this.draftStatus = '';
      return;
    }
    try {
      await this.reportDrafts.save({ ownerId, savedAt: new Date().toISOString(), values, media: this.media });
      this.draftStatus = t('new.draftSaved');
    } catch {
      this.draftStatus = t('new.draftFailed');
    }
    this.changeDetector.markForCheck();
  }

  private async clearDraft(): Promise<void> {
    if (this.draftOwnerId) await this.reportDrafts.clear(this.draftOwnerId).catch(() => undefined);
    this.draftStatus = '';
  }

  /** Usa la categoría sugerida y, si se pide, el título sugerido (solo si el título está vacío). */
  applySuggestion(withTitle: boolean): void {
    if (!this.suggestion) return;
    this.selectCategory(this.suggestion.category);
    if (withTitle && this.suggestion.title && !this.form.controls.title.value.trim()) {
      this.form.controls.title.setValue(this.suggestion.title);
      this.form.controls.title.markAsTouched();
    }
    this.suggestionApplied = true;
  }

  dismissSuggestion(): void {
    this.suggestion = null;
    this.suggestionNote = '';
  }

  /** Apoyar un reporte parecido ("Me afecta") en vez de crear uno nuevo (RF-45 + RF-24). */
  async supportSimilar(report: SimilarReport): Promise<void> {
    if (report.is_mine) return;
    this.similarError = '';
    try {
      const supported = await this.community.toggleSupport(report.id);
      report.supported_by_me = supported;
      report.support_count = Math.max(0, report.support_count + (supported ? 1 : -1));
      this.similar = [...this.similar];
    } catch (error) {
      this.similarError = friendlyDataError(error);
    }
    this.changeDetector.markForCheck();
  }

  distanceLabel(meters: number): string {
    return meters < 15 ? 'en el mismo punto' : t('card.away', { d: `${Math.round(meters / 5) * 5} m` });
  }

  coverUrl(path: string | null): string | null {
    return this.mediaService.coverUrl(path);
  }

  private async checkSimilar(): Promise<void> {
    const value = this.form.getRawValue();
    if (this.created || value.latitude === null || value.longitude === null || !value.category) {
      this.similarVersion++;
      this.similarKey = '';
      if (this.similar.length || this.similarLoading) {
        this.similar = [];
        this.similarLoading = false;
        this.changeDetector.markForCheck();
      }
      return;
    }
    const key = [value.latitude.toFixed(5), value.longitude.toFixed(5), value.category, normalizeText(value.title), normalizeText(value.description).slice(0, 200)].join('|');
    if (key === this.similarKey) return;
    this.similarKey = key;
    const version = ++this.similarVersion;
    this.similarLoading = true;
    this.changeDetector.markForCheck();
    try {
      const list = await this.reports.nearbySimilar({
        latitude: value.latitude,
        longitude: value.longitude,
        category: value.category,
        title: value.title,
        description: value.description,
      });
      if (version !== this.similarVersion) return;
      this.similar = list;
    } catch {
      // Es solo una ayuda: si falla, el formulario sigue funcionando igual.
      if (version !== this.similarVersion) return;
      this.similar = [];
      this.similarKey = '';
    } finally {
      if (version === this.similarVersion) {
        this.similarLoading = false;
        this.changeDetector.markForCheck();
      }
    }
  }

  private async suggestFromFirstPhoto(): Promise<void> {
    const first = this.media.find((item) => item.kind === 'image');
    if (!first) {
      this.suggestedBlob = null;
      this.suggestion = null;
      this.suggesting = false;
      this.suggestionNote = '';
      return;
    }
    if (first.blob === this.suggestedBlob || !this.ai.photoSuggestionsEnabled) return;
    const blob = first.blob;
    this.suggestedBlob = blob;
    this.suggestion = null;
    this.suggestionNote = '';
    this.suggestionApplied = false;
    this.suggesting = true;
    this.changeDetector.markForCheck();
    try {
      const suggestion = await this.ai.suggestFromPhoto(blob);
      if (this.suggestedBlob !== blob) return;
      this.suggestion = suggestion;
    } catch (error) {
      if (this.suggestedBlob !== blob) return;
      // Si la función no está activada no se muestra nada; otros errores se explican sin bloquear.
      this.suggestionNote = error instanceof AiError && !error.unavailable ? error.message : '';
    } finally {
      if (this.suggestedBlob === blob) {
        this.suggesting = false;
        this.changeDetector.markForCheck();
      }
    }
  }

  categoryLabel(value: string): string {
    return this.categories.find((category) => category.value === value)?.label ?? value;
  }

  private initMap(): void {
    if (!this.pickerMap) return;
    const countryOutline = DR_COUNTRY_BOUNDARY.map(([lng, lat]) => L.latLng(lat, lng));
    const countryBounds = L.latLngBounds(countryOutline);
    const element = this.pickerMap.nativeElement;
    this.map = L.map(element, {
      zoomControl: true,
      minZoom: 6,
      maxZoom: 18,
      zoomSnap: 0.5,
      maxBounds: countryBounds.pad(0.03),
      maxBoundsViscosity: 1,
    });
    // Vista inicial provisional; se encuadra el país cuando el contenedor ya tiene tamaño real.
    this.map.setView(countryBounds.getCenter(), 7);
    let framed = false;
    const frame = () => {
      this.map?.invalidateSize();
      if (!framed && element.clientWidth > 0 && element.clientHeight > 0) {
        framed = true;
        const latitude = this.form.controls.latitude.value;
        const longitude = this.form.controls.longitude.value;
        if (latitude !== null && longitude !== null) this.map?.setView([latitude, longitude], 16);
        else this.map?.fitBounds(countryBounds, { padding: [10, 10] });
      }
    };
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
    }).addTo(this.map);

    const maskRing = (bounds: L.LatLngBounds): L.LatLngTuple[] => {
      const southWest = bounds.getSouthWest();
      const northEast = bounds.getNorthEast();
      return [
        [southWest.lat, southWest.lng],
        [southWest.lat, northEast.lng],
        [northEast.lat, northEast.lng],
        [northEast.lat, southWest.lng],
        [southWest.lat, southWest.lng],
      ];
    };
    const outsideMask = L.polygon([maskRing(countryBounds.pad(2)), countryOutline], {
      stroke: false,
      fillColor: '#f8f6f1',
      fillOpacity: 1,
      fillRule: 'evenodd',
      interactive: false,
    }).addTo(this.map);
    const refreshMask = () => outsideMask.setLatLngs([maskRing(this.map!.getBounds().pad(2)), countryOutline]);
    this.map.on('moveend zoomend', refreshMask);
    L.polyline([...countryOutline, countryOutline[0]], {
      color: '#00a99d',
      weight: 2,
      opacity: 0.9,
      interactive: false,
    }).addTo(this.map);

    // Un borrador puede traer coordenadas guardadas antes de que Leaflet exista.
    // Vuelve a dibujar el marcador para que el punto restaurado sea visible y editable.
    const latitude = this.form.controls.latitude.value;
    const longitude = this.form.controls.longitude.value;
    if (latitude !== null && longitude !== null) this.showMarker(latitude, longitude);

    this.map.on('click', (event: L.LeafletMouseEvent) => this.zone.run(() => {
      if (!isInsideDominicanRepublic(event.latlng.lat, event.latlng.lng)) {
        this.locationHint = 'Elige un punto dentro de República Dominicana.';
        return;
      }
      this.manualPointVersion++;
      // Con el país entero a la vista, un toque con el dedo cae a kilómetros del lugar real:
      // acercamos el mapa al punto para que se pueda afinar arrastrando el marcador.
      const zoom = this.map && this.map.getZoom() < 13 ? 15 : undefined;
      this.setLocation(event.latlng.lat, event.latlng.lng, zoom);
    }));
    this.resizeObserver = new ResizeObserver(frame);
    this.resizeObserver.observe(element);
    requestAnimationFrame(frame);
  }

  private setLocation(lat: number, lng: number, zoom?: number, hintPrefix = ''): void {
    this.form.patchValue({ latitude: lat, longitude: lng });
    void this.fillAdministrativeAddress(lat, lng, hintPrefix);
    if (!this.map) return;
    this.showMarker(lat, lng);
    if (zoom) this.map.flyTo([lat, lng], zoom, { duration: .6 });
    this.changeDetector.markForCheck();
  }

  private showMarker(lat: number, lng: number): void {
    if (!this.map) return;
    const icon = L.divIcon({ className: 'pick-marker', html: '<span></span>', iconSize: [30, 30], iconAnchor: [15, 28] });
    if (this.marker) {
      this.marker.setLatLng([lat, lng]);
    } else {
      this.marker = L.marker([lat, lng], { icon, draggable: true }).addTo(this.map);
      this.marker.on('dragend', () => this.zone.run(() => {
        const position = this.marker!.getLatLng();
        if (isInsideDominicanRepublic(position.lat, position.lng)) {
          this.manualPointVersion++;
          this.setLocation(position.lat, position.lng);
        } else {
          this.marker!.setLatLng([
            this.form.controls.latitude.value ?? lat,
            this.form.controls.longitude.value ?? lng,
          ]);
        }
      }));
    }
  }

  private async fillAdministrativeAddress(lat: number, lng: number, hintPrefix = ''): Promise<void> {
    const lookupVersion = ++this.addressLookupVersion;
    this.form.patchValue({ province: '', municipality: '', sector: '' });
    this.locationHint = [hintPrefix, 'Buscando provincia, municipio y sector…'].filter(Boolean).join(' ');
    this.changeDetector.markForCheck();

    const address = await this.reverseGeocoding.reverse(lat, lng);
    if (lookupVersion !== this.addressLookupVersion) return;
    if (!address) {
      this.locationHint = [hintPrefix, 'No pudimos identificar la zona automáticamente. Puedes completar los campos manualmente.'].filter(Boolean).join(' ');
      this.changeDetector.markForCheck();
      return;
    }

    const province = this.findProvince(address.province);
    const municipality = address.municipality;
    const sector = address.sector;
    const current = this.form.getRawValue();
    this.form.patchValue({
      province: current.province || province,
      municipality: current.municipality || municipality,
      sector: current.sector || sector,
    });

    const found = [
      this.form.controls.sector.value,
      this.form.controls.municipality.value,
      this.form.controls.province.value,
    ].filter(Boolean).join(', ');
    this.locationHint = found
      ? [hintPrefix, `Zona detectada: ${found}. Puedes ajustar los campos si hace falta.`].filter(Boolean).join(' ')
      : [hintPrefix, 'No encontramos datos administrativos para este punto. Completa los campos manualmente.'].filter(Boolean).join(' ');
    this.changeDetector.markForCheck();
  }

  private findProvince(value: string): string {
    const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const normalized = normalize(value).replace(/^provincia(?:\s+de)?\s+/, '').replace(/\s+province$/, '');
    return this.provinces.find((province) => normalize(province) === normalized) ?? '';
  }
}
