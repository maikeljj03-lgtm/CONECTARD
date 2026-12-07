import { ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { FormBuilder, Validators } from '@angular/forms';
import * as L from 'leaflet';
import { ActivatedRoute, Router } from '@angular/router';
import { REPORT_STATUS_LABELS } from '../../../../core/constants/catalogs';
import { DR_COUNTRY_BOUNDARY, DR_PROVINCES, isInsideDominicanRepublic } from '../../../../core/constants/geography';
import type { EventInput } from '../../../../core/models/community.model';
import type { PublicReport } from '../../../../core/models/report.model';
import { EventsService } from '../../../../core/services/events.service';
import { ProfileService } from '../../../../core/services/profile.service';
import { ReportsService } from '../../../../core/services/reports.service';
import { ReverseGeocodingService } from '../../../../core/services/reverse-geocoding.service';
import { friendlyDataError } from '../../../../core/utils/data-errors';
import { validateEventSchedule } from '../../../../core/utils/event-validation';

/** Crear o editar una jornada comunitaria ligada a uno o más reportes (RF-27). */
@Component({
  selector: 'app-event-form',
  templateUrl: './event-form.page.html',
  styleUrls: ['./event-form.page.scss'],
  standalone: false,
})
export class EventFormPage implements OnInit, OnDestroy {
  private readonly formBuilder = inject(FormBuilder);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly eventsService = inject(EventsService);
  private readonly reportsService = inject(ReportsService);
  private readonly profiles = inject(ProfileService);
  private readonly reverseGeocoding = inject(ReverseGeocodingService);
  private readonly zone = inject(NgZone);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private mapElement?: ElementRef<HTMLDivElement>;

  @ViewChild('eventMap') set eventMapElement(element: ElementRef<HTMLDivElement> | undefined) {
    this.mapElement = element;
    if (element && !this.map) requestAnimationFrame(() => this.initMap());
  }

  readonly provinces = DR_PROVINCES;
  readonly statusLabels = REPORT_STATUS_LABELS;
  readonly today = toDateInput(new Date());

  eventId: string | null = null;
  linked: PublicReport[] = [];
  search = '';
  results: PublicReport[] = [];
  searching = false;
  loading = true;
  saving = false;
  blocked = '';
  message = '';
  private searchTimer?: ReturnType<typeof setTimeout>;
  private map?: L.Map;
  private marker?: L.Marker;
  private resizeObserver?: ResizeObserver;
  private selectedLatitude: number | null = null;
  private selectedLongitude: number | null = null;
  private addressLookupVersion = 0;
  locationHint = 'Haz clic en el mapa para elegir el punto de encuentro.';

  readonly form = this.formBuilder.nonNullable.group({
    title: ['', [Validators.required, Validators.minLength(5), Validators.maxLength(120)]],
    description: ['', [Validators.required, Validators.minLength(10), Validators.maxLength(2000)]],
    date: ['', Validators.required],
    start: ['08:00', Validators.required],
    end: ['12:00', Validators.required],
    location_name: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(200)]],
    province: [''],
    municipality: ['', Validators.maxLength(80)],
    capacity: ['' as string | number],
  });

  /** Ya se guardó: si la persona vuelve a esta pantalla, empieza con el formulario limpio. */
  private saved = false;

  ionViewWillEnter(): void {
    if (!this.saved) return;
    this.saved = false;
    this.form.reset();
    this.linked = [];
    this.results = [];
    this.search = '';
    this.blocked = '';
    this.message = '';
    this.loading = true;
    this.changeDetector.markForCheck();
    void this.ngOnInit();
  }

  get isEdit(): boolean {
    return !!this.eventId;
  }

  async ngOnInit(): Promise<void> {
    this.eventId = this.route.snapshot.paramMap.get('id');
    try {
      if (this.eventId) {
        const event = await this.eventsService.get(this.eventId);
        if (!event) {
          this.blocked = 'La jornada no existe.';
        } else if (!event.is_organizer && (await this.profiles.getMyProfile()).role !== 'administrator') {
          this.blocked = 'Solo quien organiza la jornada puede editarla.';
        } else if (event.status !== 'programado') {
          this.blocked = 'Esta jornada ya terminó o fue cancelada: no se puede editar.';
        } else {
          const start = new Date(event.starts_at);
          const end = new Date(event.ends_at);
          this.form.setValue({
            title: event.title,
            description: event.description,
            date: toDateInput(start),
            start: toTimeInput(start),
            end: toTimeInput(end),
            location_name: event.location_name,
            province: event.province ?? '',
            municipality: event.municipality ?? '',
            capacity: event.capacity ?? '',
          });
          this.selectedLatitude = event.latitude;
          this.selectedLongitude = event.longitude;
          const linkedReportIds = await this.eventsService.reportIds(event.id);
          this.linked = await this.reportsService.listPublicByIds(linkedReportIds);
        }
      } else {
        // Nueva jornada: si viene desde un reporte, se liga y se toma su zona.
        const reportId = this.route.snapshot.queryParamMap.get('reporte');
        const report = reportId ? await this.reportsService.getPublic(reportId).catch(() => null) : null;
        if (report) {
          this.linked = [report];
          this.form.patchValue({
            title: `Jornada: ${report.title}`.slice(0, 120),
            location_name: [report.address, report.sector].filter(Boolean).join(', ').slice(0, 200),
            province: report.province ?? '',
            municipality: report.municipality ?? '',
          });
          this.selectedLatitude = report.latitude;
          this.selectedLongitude = report.longitude;
        } else {
          const profile = await this.profiles.getMyProfile().catch(() => null);
          this.form.patchValue({ province: profile?.province ?? '', municipality: profile?.municipality ?? '' });
        }
      }
    } catch (error) {
      this.blocked = friendlyDataError(error);
    } finally {
      this.loading = false;
      this.changeDetector.markForCheck();
    }
  }

  ngOnDestroy(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.resizeObserver?.disconnect();
    this.map?.remove();
  }

  private initMap(): void {
    const element = this.mapElement?.nativeElement;
    if (!element || this.map) return;

    const countryOutline = DR_COUNTRY_BOUNDARY.map(([lng, lat]) => L.latLng(lat, lng));
    const countryBounds = L.latLngBounds(countryOutline);
    this.map = L.map(element, {
      zoomControl: true,
      minZoom: 6,
      maxZoom: 18,
      maxBounds: countryBounds.pad(0.03),
      maxBoundsViscosity: 1,
    });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>',
    }).addTo(this.map);
    L.polyline([...countryOutline, countryOutline[0]], {
      color: '#00a99d', weight: 2, opacity: 0.9, interactive: false,
    }).addTo(this.map);

    if (this.selectedLatitude !== null && this.selectedLongitude !== null) {
      this.map.setView([this.selectedLatitude, this.selectedLongitude], 15);
      this.setMapMarker(this.selectedLatitude, this.selectedLongitude);
    } else {
      this.map.fitBounds(countryBounds, { padding: [12, 12] });
    }

    this.map.on('click', (event: L.LeafletMouseEvent) => this.zone.run(() => {
      if (!isInsideDominicanRepublic(event.latlng.lat, event.latlng.lng)) {
        this.locationHint = 'Elige un punto dentro de República Dominicana.';
        this.changeDetector.markForCheck();
        return;
      }
      this.selectLocation(event.latlng.lat, event.latlng.lng);
    }));
    this.resizeObserver = new ResizeObserver(() => this.map?.invalidateSize());
    this.resizeObserver.observe(element);
    requestAnimationFrame(() => this.map?.invalidateSize());
  }

  private setMapMarker(latitude: number, longitude: number): void {
    if (!this.map) return;
    const icon = L.divIcon({ className: 'pick-marker', html: '<span></span>', iconSize: [30, 30], iconAnchor: [15, 28] });
    if (this.marker) this.marker.setLatLng([latitude, longitude]);
    else {
      this.marker = L.marker([latitude, longitude], { icon, draggable: true }).addTo(this.map);
      this.marker.on('dragend', () => this.zone.run(() => {
        const point = this.marker!.getLatLng();
        if (isInsideDominicanRepublic(point.lat, point.lng)) this.selectLocation(point.lat, point.lng, false);
        else if (this.selectedLatitude !== null && this.selectedLongitude !== null) this.marker!.setLatLng([this.selectedLatitude, this.selectedLongitude]);
      }));
    }
  }

  private selectLocation(latitude: number, longitude: number, moveMap = true): void {
    this.selectedLatitude = latitude;
    this.selectedLongitude = longitude;
    this.setMapMarker(latitude, longitude);
    if (moveMap) this.map?.flyTo([latitude, longitude], 15, { duration: 0.5 });
    void this.fillLocationFromCoordinates(latitude, longitude);
  }

  private async fillLocationFromCoordinates(latitude: number, longitude: number): Promise<void> {
    const lookupVersion = ++this.addressLookupVersion;
    this.locationHint = 'Buscando provincia, municipio y punto de referencia…';
    this.changeDetector.markForCheck();
    const address = await this.reverseGeocoding.reverse(latitude, longitude);
    if (lookupVersion !== this.addressLookupVersion) return;
    if (!address) {
      this.locationHint = 'Punto seleccionado. No pudimos identificar la zona; completa los campos manualmente.';
      this.changeDetector.markForCheck();
      return;
    }
    const province = this.provinces.find((item) => normalizePlace(item) === normalizePlace(address.province)) ?? address.province;
    const municipality = address.municipality;
    const locationName = [address.sector, municipality, province].filter(Boolean).join(', ').slice(0, 200);
    this.form.patchValue({ province, municipality, ...(locationName ? { location_name: locationName } : {}) });
    this.locationHint = locationName
      ? `Ubicación seleccionada: ${locationName}`
      : 'Punto seleccionado. Completa el punto de encuentro y la zona si hace falta.';
    this.changeDetector.markForCheck();
  }

  // ---------- Reportes ligados ----------

  onSearch(value: string): void {
    this.search = value;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    if (!value.trim()) {
      this.results = [];
      return;
    }
    this.searchTimer = setTimeout(() => void this.runSearch(), 300);
  }

  isLinked(report: PublicReport): boolean {
    return this.linked.some((item) => item.id === report.id);
  }

  link(report: PublicReport): void {
    if (!this.isLinked(report) && this.linked.length < 10) this.linked = [...this.linked, report];
  }

  unlink(report: PublicReport): void {
    this.linked = this.linked.filter((item) => item.id !== report.id);
  }

  place(report: PublicReport): string {
    return [...new Set([report.sector, report.municipality, report.province].filter(Boolean))].join(', ');
  }

  private async runSearch(): Promise<void> {
    this.searching = true;
    this.changeDetector.markForCheck();
    try {
      const found = await this.reportsService.listPublic({
        search: this.search,
        province: this.form.controls.province.value || null,
        limit: 12,
      });
      this.results = found.filter((report) => report.status !== 'rechazado' && report.status !== 'resuelto');
    } catch {
      this.results = [];
    } finally {
      this.searching = false;
      this.changeDetector.markForCheck();
    }
  }

  // ---------- Guardar ----------

  async save(): Promise<void> {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.message = 'Revisa los campos marcados.';
      return;
    }
    const value = this.form.getRawValue();
    const starts = new Date(`${value.date}T${value.start}`);
    const ends = new Date(`${value.date}T${value.end}`);
    const scheduleError = validateEventSchedule(starts.getTime(), ends.getTime(), !this.isEdit);
    if (scheduleError) {
      this.message = scheduleError;
      return;
    }
    const capacity = value.capacity === '' || value.capacity === null ? null : Number(value.capacity);
    if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1 || capacity > 5000)) {
      this.message = 'El cupo debe ser un número entre 1 y 5000 (o déjalo vacío si no hay límite).';
      return;
    }
    // Usa el punto elegido en el mapa; al crear desde un reporte se conserva su coordenada inicial.
    const anchor = this.linked[0];
    const input: EventInput = {
      title: value.title,
      description: value.description,
      starts_at: starts.toISOString(),
      ends_at: ends.toISOString(),
      location_name: value.location_name,
      province: value.province || null,
      municipality: value.municipality || null,
      latitude: this.selectedLatitude ?? anchor?.latitude ?? null,
      longitude: this.selectedLongitude ?? anchor?.longitude ?? null,
      capacity,
    };

    this.saving = true;
    this.message = '';
    try {
      const ids = this.linked.map((report) => report.id);
      if (this.eventId) {
        await this.eventsService.update(this.eventId, input, ids);
        this.saved = true;
        await this.router.navigate(['/jornadas', this.eventId]);
      } else {
        const id = await this.eventsService.create(input, ids);
        this.saved = true;
        await this.router.navigate(['/jornadas', id]);
      }
    } catch (error) {
      this.message = friendlyDataError(error);
    } finally {
      this.saving = false;
      this.changeDetector.markForCheck();
    }
  }
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function toDateInput(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function toTimeInput(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function normalizePlace(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLocaleLowerCase('es');
}
