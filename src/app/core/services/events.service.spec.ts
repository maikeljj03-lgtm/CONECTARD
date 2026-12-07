import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { EventInput } from '../models/community.model';
import { AuthService } from './auth.service';
import { EventsService } from './events.service';

describe('EventsService · guardar jornadas', () => {
  const input: EventInput = {
    title: 'Limpieza de playa',
    description: 'Retiraremos los residuos de la zona.',
    starts_at: '2026-12-10T12:00:00.000Z',
    ends_at: '2026-12-10T16:00:00.000Z',
    location_name: 'Playa de Boca Chica',
    province: 'Santo Domingo',
    municipality: 'Boca Chica',
    latitude: 18.45,
    longitude: -69.6,
    capacity: 40,
  };

  function createService() {
    const rpc = vi.fn().mockResolvedValue({ data: 'event-1', error: null });
    TestBed.configureTestingModule({
      providers: [{ provide: AuthService, useValue: { supabase: vi.fn().mockResolvedValue({ rpc }) } }],
    });
    return { service: TestBed.inject(EventsService), rpc };
  }

  it('crea la jornada y sus vínculos mediante una sola operación transaccional', async () => {
    const { service, rpc } = createService();

    await expect(service.create(input, ['report-1', 'report-2'])).resolves.toBe('event-1');
    expect(rpc).toHaveBeenCalledExactlyOnceWith('save_community_event', {
      target_event: null,
      event_data: { ...input },
      target_report_ids: ['report-1', 'report-2'],
    });
  });

  it('edita la jornada y reemplaza los vínculos dentro de la misma operación', async () => {
    const { service, rpc } = createService();

    await expect(service.update('event-1', input, ['report-2'])).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledExactlyOnceWith('save_community_event', {
      target_event: 'event-1',
      event_data: { ...input },
      target_report_ids: ['report-2'],
    });
  });

  it('propaga los errores para que el formulario mantenga los cambios y avise', async () => {
    const { service, rpc } = createService();
    const failure = { message: 'La jornada no existe.' };
    rpc.mockResolvedValueOnce({ data: null, error: failure });

    await expect(service.update('missing', input, [])).rejects.toBe(failure);
  });
});
