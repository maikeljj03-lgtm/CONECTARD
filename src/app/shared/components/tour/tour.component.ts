import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import { TourService, findTarget, type TourStep } from '../../../core/services/tour.service';

interface Box { top: number; left: number; width: number; height: number }

/** Capa del tutorial: oscurece la pantalla, deja ver el botón del paso y muestra la explicación. */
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

  @ViewChild('nextButton') nextButton?: ElementRef<HTMLButtonElement>;

  step: TourStep | null = null;
  index = 0;
  total = 0;
  spot: Box | null = null;
  /** Tarjeta arriba del botón (si el botón está en la mitad de abajo de la pantalla). */
  cardAbove = false;
  cardTop = 0;
  cardBottom = 0;

  ngOnInit(): void {
    this.subscription = this.tour.step$.subscribe((current) => {
      this.step = current?.step ?? null;
      this.index = current?.index ?? 0;
      this.total = current?.total ?? 0;
      if (this.timer) clearInterval(this.timer);
      this.timer = undefined;
      if (this.step) {
        this.place();
        // La pantalla puede moverse (carga de datos, teclado): se reubica sola.
        this.timer = setInterval(() => this.place(), 400);
        setTimeout(() => this.nextButton?.nativeElement.focus(), 60);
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

  @HostListener('window:resize')
  place(): void {
    if (!this.step) return;
    const target = this.step.targets.length ? findTarget(this.step) : null;
    const pad = 6;
    const rect = target?.getBoundingClientRect();
    const next: Box | null = rect ? { top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 } : null;
    const changed = JSON.stringify(next) !== JSON.stringify(this.spot);
    this.spot = next;
    const height = window.innerHeight;
    if (next) {
      this.cardAbove = next.top + next.height / 2 > height / 2;
      this.cardBottom = height - next.top + 14;
      this.cardTop = next.top + next.height + 14;
    }
    if (changed) this.changeDetector.markForCheck();
  }

  @HostListener('document:keydown.escape')
  close(): void {
    if (this.step) this.tour.finish();
  }
}
