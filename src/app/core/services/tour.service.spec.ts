import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { TOUR_STEPS, TourService } from './tour.service';

describe('Tutorial para cuentas nuevas (crear el primer reporte)', () => {
  let tour: TourService;
  let navigated: string[];

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
    navigated = [];
    TestBed.configureTestingModule({ providers: [{ provide: Router, useValue: { navigateByUrl: async (url: string) => navigated.push(url) } }] });
    tour = TestBed.inject(TourService);
  });

  afterEach(() => localStorage.clear());

  it('va de «Reportar» a «Crear reporte» y al formulario, y termina con un mensaje de felicitación', () => {
    expect(TOUR_STEPS[0].skipTo).toBe('/reportes/mios');
    expect(TOUR_STEPS[1].skipTo).toBe('/reportes/nuevo');
    expect(TOUR_STEPS.map((step) => step.id)).toEqual(['empezar', 'crear', 'categoria', 'titulo', 'descripcion', 'foto', 'lugar', 'enviar', 'listo']);
    expect(TOUR_STEPS.at(-1)?.targets).toEqual([]);
  });

  it('«Siguiente» lleva a «Mis reportes» y luego al formulario de nuevo reporte', () => {
    tour.start();
    tour.next();
    tour.next();
    expect(navigated).toEqual(['/reportes/mios', '/reportes/nuevo']);
    expect(tour.step$.value?.step.id).toBe('categoria');
  });

  it('cuando la persona completa un paso, avanza solo; al final se cierra', () => {
    tour.start();
    for (let i = 0; i < TOUR_STEPS.length; i++) tour.completeCurrent();
    expect(tour.active).toBe(false);
  });

  it('no se vuelve a ofrecer a quien ya lo terminó o lo saltó', () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, pathname: '/inicio' } });
      tour.offer('persona-1');
      vi.advanceTimersByTime(1000);
      expect(tour.active).toBe(true);
      tour.finish();
      tour.offer('persona-1');
      vi.advanceTimersByTime(1000);
      expect(tour.active).toBe(false);
      // Otra persona en el mismo teléfono sí lo ve.
      tour.offer('persona-2');
      vi.advanceTimersByTime(1000);
      expect(tour.active).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
