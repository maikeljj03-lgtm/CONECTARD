import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { TOUR_STEPS, TourService } from './tour.service';

describe('Tutorial para personas nuevas', () => {
  let tour: TourService;

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
    TestBed.configureTestingModule({ providers: [{ provide: Router, useValue: { navigateByUrl: async () => true } }] });
    tour = TestBed.inject(TourService);
  });

  afterEach(() => localStorage.clear());

  it('termina con un paso de despedida sin botón que resaltar', () => {
    expect(TOUR_STEPS.at(-1)?.targets).toEqual([]);
    expect(TOUR_STEPS[0].id).toBe('reportar');
  });

  it('salta los pasos cuyo botón no está en pantalla y recorre hasta el final', () => {
    tour.start();
    // En la prueba no hay botones: solo queda el paso final.
    expect(tour.step$.value?.step.id).toBe('listo');
    expect(tour.step$.value?.total).toBe(1);
    tour.next();
    expect(tour.active).toBe(false);
  });

  it('no se vuelve a ofrecer a quien ya lo terminó o lo saltó', async () => {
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
