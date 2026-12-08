import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';

/** Un paso del tutorial: resalta el primer elemento visible de `targets` (o ninguno, en el paso final). */
export interface TourStep {
  id: string;
  title: string;
  text: string;
  targets: string[];
}

const PAGE = 'ion-router-outlet > .ion-page:not(.ion-page-hidden)';
const DONE_KEY = 'conectard.tutorial.v1';

/** Tutorial para personas nuevas: un recorrido corto por los botones principales. */
export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: 'reportar',
    title: 'Reporta un problema',
    text: 'Toca este botón para reportar un bache, basura o lo que afecte a tu comunidad. Tomas una foto, marcas el lugar en el mapa y listo.',
    targets: [`${PAGE} app-bottom-nav .bottom-nav__report`, `${PAGE} app-topbar a[href="/reportes/nuevo"]`],
  },
  {
    id: 'explorar',
    title: 'Mira lo que pasa cerca',
    text: 'En Explorar ves en el mapa lo que reportan tus vecinos y en qué va cada caso.',
    targets: [`${PAGE} app-bottom-nav a[href="/explorar"]`, `${PAGE} app-topbar a[href="/explorar"]`],
  },
  {
    id: 'jornadas',
    title: 'Súmate a una jornada',
    text: 'En Jornadas encuentras actividades para mejorar tu barrio junto a otros voluntarios.',
    targets: [`${PAGE} app-bottom-nav a[href="/jornadas"]`, `${PAGE} app-topbar a[href="/jornadas"]`],
  },
  {
    id: 'avisos',
    title: 'Te avisamos',
    text: 'Aquí verás cuando tu reporte cambie de estado o alguien lo comente.',
    targets: [`${PAGE} app-notification-bell button`],
  },
  {
    id: 'asistente',
    title: '¿Tienes dudas?',
    text: 'Pregúntale al asistente de ConectaRD cuando quieras. Te ayuda a reportar y a seguir tus casos.',
    targets: ['app-assistant-chat .chat-fab'],
  },
  {
    id: 'listo',
    title: '¡Perfecto!',
    text: 'Ya sabes lo básico. Empieza reportando lo que veas en tu comunidad.',
    targets: [],
  },
];

@Injectable({ providedIn: 'root' })
export class TourService {
  private readonly router = inject(Router);
  private steps: TourStep[] = [];
  private userId: string | null = null;

  /** Paso actual (null = tutorial cerrado). */
  readonly step$ = new BehaviorSubject<{ step: TourStep; index: number; total: number } | null>(null);

  get active(): boolean {
    return this.step$.value !== null;
  }

  /** Muestra el tutorial la primera vez que esta persona llega a Inicio. */
  private pending = false;

  offer(userId: string | null | undefined): void {
    if (!userId || this.active || this.pending || this.isDone(userId)) return;
    this.userId = userId;
    this.pending = true;
    // Se espera a que Inicio termine de aparecer para que los botones estén en su lugar.
    setTimeout(() => {
      this.pending = false;
      if (!this.active && location.pathname === '/inicio') this.start();
    }, 900);
  }

  /** Vuelve a mostrarlo (desde Ajustes). */
  async replay(userId: string | null | undefined): Promise<void> {
    this.userId = userId ?? null;
    if (location.pathname !== '/inicio') await this.router.navigateByUrl('/inicio');
    setTimeout(() => this.start(), 900);
  }

  start(): void {
    // Solo los pasos cuyo botón se ve en esta pantalla (p. ej. en la computadora no hay barra inferior).
    this.steps = TOUR_STEPS.filter((step) => !step.targets.length || !!findTarget(step));
    this.show(0);
  }

  next(): void {
    const current = this.step$.value;
    if (!current) return;
    if (current.index + 1 >= this.steps.length) this.finish();
    else this.show(current.index + 1);
  }

  back(): void {
    const current = this.step$.value;
    if (current && current.index > 0) this.show(current.index - 1);
  }

  /** Cerrar o terminar: no se vuelve a mostrar solo. */
  finish(): void {
    if (this.userId) this.markDone(this.userId);
    this.step$.next(null);
  }

  private show(index: number): void {
    const step = this.steps[index];
    if (!step) return this.finish();
    this.step$.next({ step, index, total: this.steps.length });
  }

  private isDone(userId: string): boolean {
    try {
      return (JSON.parse(localStorage.getItem(DONE_KEY) ?? '[]') as string[]).includes(userId);
    } catch {
      return false;
    }
  }

  private markDone(userId: string): void {
    try {
      const done = new Set(JSON.parse(localStorage.getItem(DONE_KEY) ?? '[]') as string[]);
      done.add(userId);
      localStorage.setItem(DONE_KEY, JSON.stringify([...done].slice(-20)));
    } catch {
      // Sin almacenamiento: se podría volver a mostrar, no pasa nada grave.
    }
  }
}

/** Primer elemento visible del paso. */
export function findTarget(step: TourStep): HTMLElement | null {
  for (const selector of step.targets) {
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      const rect = element.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden') return element;
    }
  }
  return null;
}
