import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { BehaviorSubject } from 'rxjs';

/**
 * Un paso del tutorial. Se resalta el primer elemento visible de `targets` y la persona puede tocarlo
 * o escribir en él de verdad (el recorrido enseña haciendo).
 */
export interface TourStep {
  id: string;
  title: string;
  text: string;
  /** Pantalla donde ocurre el paso (si la persona se va a otra, el tutorial se cierra). */
  path?: string;
  targets: string[];
  /** El paso se completa solo cuando la persona hace esto (por ejemplo, elegir una categoría). */
  done?: () => boolean;
  /** Qué hacer al tocar «Siguiente» sin haber completado el paso (por ejemplo, ir a la pantalla). */
  skipTo?: string;
}

const PAGE = 'ion-router-outlet > .ion-page:not(.ion-page-hidden)';
const DONE_KEY = 'conectard.tutorial.v1';
const NEW_REPORT = '/reportes/nuevo';
const MY_REPORTS = '/reportes/mios';

/** Tutorial para cuentas nuevas: crea paso a paso el primer reporte. */
export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: 'empezar',
    title: 'Vamos a crear tu primer reporte',
    text: 'Toca «Reportar» para empezar.',
    path: '/inicio',
    targets: [`${PAGE} app-bottom-nav .bottom-nav__report`, `${PAGE} app-topbar a[href="${MY_REPORTS}"]`],
    done: () => location.pathname === MY_REPORTS || location.pathname === NEW_REPORT,
    skipTo: MY_REPORTS,
  },
  {
    id: 'crear',
    title: 'Aquí están tus reportes',
    text: 'Desde aquí sigues cada uno. Toca «Crear reporte» para hacer el primero.',
    path: MY_REPORTS,
    targets: [`${PAGE} .my-reports__create`, `${PAGE} a[href="${NEW_REPORT}"]`],
    done: () => location.pathname === NEW_REPORT,
    skipTo: NEW_REPORT,
  },
  {
    id: 'categoria',
    title: '¿Qué tipo de problema es?',
    text: 'Elige una categoría: basura, baches, alumbrado, agua…',
    path: NEW_REPORT,
    targets: [`${PAGE} .category-grid`],
    done: () => !!document.querySelector(`${PAGE} .category-pick.is-selected`),
  },
  {
    id: 'titulo',
    title: 'Ponle un título',
    text: 'Escribe en pocas palabras qué pasa. Por ejemplo: «Bache grande en la calle Duarte». Luego toca Siguiente.',
    path: NEW_REPORT,
    targets: [`${PAGE} #r-title`],
  },
  {
    id: 'descripcion',
    title: 'Cuenta un poco más',
    text: 'Describe el problema: desde cuándo está, a quién afecta, si es peligroso.',
    path: NEW_REPORT,
    targets: [`${PAGE} #r-description`],
  },
  {
    id: 'foto',
    title: 'Agrega una foto',
    text: 'Una foto ayuda a que lo resuelvan más rápido. Tómala con la cámara o elígela de la galería. Si no tienes, toca Siguiente.',
    path: NEW_REPORT,
    targets: [`${PAGE} app-media-picker`],
  },
  {
    id: 'lugar',
    title: '¿Dónde está?',
    text: 'Toca el mapa en el lugar exacto del problema, o usa «Usar mi ubicación».',
    path: NEW_REPORT,
    targets: [`${PAGE} .picker__map`],
    done: () => !!document.querySelector(`${PAGE} .picker__map .leaflet-marker-icon`),
  },
  {
    id: 'enviar',
    title: '¡Ya casi!',
    text: 'Revisa que todo esté bien y toca «Enviar reporte».',
    path: NEW_REPORT,
    targets: [`${PAGE} form button[type=submit]`],
    done: () => !!document.querySelector(`${PAGE} .result__icon--ok`),
  },
  {
    id: 'listo',
    title: '¡Perfecto!',
    text: 'Así se crea un reporte. La administración lo revisa y, cuando lo apruebe, se publica y te avisamos en la campanita. Lo puedes seguir en «Reportar».',
    targets: [],
  },
];

@Injectable({ providedIn: 'root' })
export class TourService {
  private readonly router = inject(Router);
  private userId: string | null = null;
  private pending = false;

  /** Paso actual (null = tutorial cerrado). */
  readonly step$ = new BehaviorSubject<{ step: TourStep; index: number; total: number } | null>(null);

  get active(): boolean {
    return this.step$.value !== null;
  }

  /** Se ofrece una sola vez por persona (cuentas nuevas: quien todavía no tiene reportes). */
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
    this.show(0);
  }

  /** «Siguiente»: si el paso lleva a otra pantalla, se va a ella. */
  next(): void {
    const current = this.step$.value;
    if (!current) return;
    const { step, index } = current;
    if (step.skipTo && location.pathname !== step.skipTo) void this.router.navigateByUrl(step.skipTo);
    if (index + 1 >= TOUR_STEPS.length) this.finish();
    else this.show(index + 1);
  }

  back(): void {
    const current = this.step$.value;
    if (!current || current.index === 0) return;
    // No se vuelve a un paso de otra pantalla (por ejemplo, del formulario a Inicio).
    const previous = TOUR_STEPS[current.index - 1];
    if (previous.path && previous.path !== location.pathname) return;
    this.show(current.index - 1);
  }

  /** La persona ya hizo lo que pedía el paso: se pasa al siguiente sin tocar nada más. */
  completeCurrent(): void {
    const current = this.step$.value;
    if (!current) return;
    if (current.index + 1 >= TOUR_STEPS.length) this.finish();
    else this.show(current.index + 1);
  }

  /** Cerrar o terminar: no se vuelve a mostrar solo. */
  finish(): void {
    if (this.userId) this.markDone(this.userId);
    this.step$.next(null);
  }

  /** ¿Se puede volver al paso anterior? (solo dentro de la misma pantalla) */
  canGoBack(index: number): boolean {
    const previous = TOUR_STEPS[index - 1];
    return index > 0 && !!previous && (!previous.path || previous.path === location.pathname) && !previous.done;
  }

  private show(index: number): void {
    const step = TOUR_STEPS[index];
    if (!step) return this.finish();
    this.step$.next({ step, index, total: TOUR_STEPS.length });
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
