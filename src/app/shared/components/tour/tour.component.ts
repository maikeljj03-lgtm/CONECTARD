import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import { TourService, findTarget, type TourStep } from '../../../core/services/tour.service';

interface Box { top: number; left: number; width: number; height: number }

/**
 * Capa del tutorial: oscurece la pantalla y deja libre el elemento del paso, que se puede tocar o
 * escribir de verdad. Cuando la persona completa el paso, avanza solo.
 */
@Component({
  selector: 'app-tour',
  templateUrl: './tour.component.html',
  styleUrls: ['./tour.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TourComponent implements OnInit, OnDestroy {
  readonly tour = inject(TourService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private subscription?: Subscription;
  private timer?: ReturnType<typeof setInterval>;
  private scrolledFor: TourStep | null = null;
  private awayTicks = 0;
  private scrollTries = 0;

  @ViewChild('nextButton') nextButton?: ElementRef<HTMLButtonElement>;

  step: TourStep | null = null;
  index = 0;
  total = 0;
  spot: Box | null = null;
  /** Tarjeta arriba del elemento (si hay más espacio arriba que abajo). */
  cardAbove = false;
  cardTop = 0;
  cardBottom = 0;
  viewportWidth = window.innerWidth;
  viewportHeight = window.innerHeight;

  ngOnInit(): void {
    this.subscription = this.tour.step$.subscribe((current) => {
      this.step = current?.step ?? null;
      this.index = current?.index ?? 0;
      this.total = current?.total ?? 0;
      this.scrolledFor = null;
      this.awayTicks = 0;
      if (this.timer) clearInterval(this.timer);
      this.timer = undefined;
      this.spot = null;
      if (this.step) {
        this.tick();
        // Se reubica (la pantalla se mueve, cambia de página, se abre el teclado) y se revisa si el paso ya se hizo.
        this.timer = setInterval(() => this.tick(), 400);
      }
      this.changeDetector.markForCheck();
    });
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
    if (this.timer) clearInterval(this.timer);
  }

  get isLast(): boolean {
    return this.index + 1 >= this.total;
  }

  get canGoBack(): boolean {
    return !this.isLast && this.tour.canGoBack(this.index);
  }

  /**
   * Botones de la tarjeta. No le quitan el foco al campo al apretarlos (mousedown sin efecto): si el
   * teclado se cerrara en medio del toque, la pantalla se movería y el toque se perdería. Se cierra después.
   */
  act(action: 'next' | 'back' | 'finish'): void {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.matches('input, textarea')) active.blur();
    if (action === 'next') this.tour.next();
    else if (action === 'back') this.tour.back();
    else this.tour.finish();
  }

  private tick(): void {
    const step = this.step;
    if (!step) return;
    if (step.done?.()) {
      this.tour.completeCurrent();
      return;
    }
    // Si la persona se fue a otra pantalla en medio del tutorial, se cierra.
    if (step.path && location.pathname !== step.path) {
      if (++this.awayTicks > 8) this.tour.finish();
    } else {
      this.awayTicks = 0;
    }
    this.place();
  }

  @HostListener('window:resize')
  place(): void {
    const step = this.step;
    if (!step) return;
    this.viewportWidth = window.innerWidth;
    this.viewportHeight = window.innerHeight;
    const target = step.targets.length && (!step.path || location.pathname === step.path) ? findTarget(step) : null;
    if (target) {
      // Si el elemento está fuera de la pantalla (p. ej. el botón «Enviar reporte», más abajo), se lleva a la
      // vista. Se reintenta unas veces: Ionic desplaza su propio contenedor y a veces el primer intento no alcanza.
      if (this.scrolledFor !== step) {
        this.scrolledFor = step;
        this.scrollTries = 0;
      }
      const box = target.getBoundingClientRect();
      const outOfView = box.top < 70 || box.bottom > window.innerHeight - 90;
      if (outOfView && this.scrollTries < 6) {
        this.scrollTries++;
        scrollIntoCenter(target);
      }
    }
    const pad = 6;
    const rect = target?.getBoundingClientRect();
    const next: Box | null = rect
      ? { top: Math.round(rect.top - pad), left: Math.round(rect.left - pad), width: Math.round(rect.width + pad * 2), height: Math.round(rect.height + pad * 2) }
      : null;
    const changed = JSON.stringify(next) !== JSON.stringify(this.spot);
    this.spot = next;
    if (next) {
      const height = window.innerHeight;
      const spaceAbove = next.top;
      const spaceBelow = height - (next.top + next.height);
      this.cardAbove = spaceAbove > spaceBelow;
      this.cardBottom = Math.max(12, height - next.top + 14);
      this.cardTop = Math.min(height - 180, next.top + next.height + 14);
    }
    if (changed) this.changeDetector.markForCheck();
  }

  @HostListener('document:keydown.escape')
  close(): void {
    if (this.step) this.tour.finish();
  }
}

/** Lleva el elemento al centro de la pantalla, también dentro del contenedor con desplazamiento de Ionic. */
function scrollIntoCenter(element: HTMLElement): void {
  const content = element.closest('ion-content') as (HTMLElement & { getScrollElement?: () => Promise<HTMLElement> }) | null;
  if (content?.getScrollElement) {
    void content.getScrollElement().then((scroller) => {
      const box = element.getBoundingClientRect();
      const frame = scroller.getBoundingClientRect();
      const offset = box.top - frame.top - (frame.height - box.height) / 2;
      scroller.scrollBy({ top: offset });
    });
    return;
  }
  element.scrollIntoView({ block: 'center' });
}
