import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree, provideRouter } from '@angular/router';
import { RolesService } from '../services/roles.service';
import { notAdminGuard } from './not-admin.guard';

async function run(url: string, role: string | null) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: RolesService, useValue: { currentRole: async () => role } }] });
  const result = await TestBed.runInInjectionContext(() => notAdminGuard({} as ActivatedRouteSnapshot, { url } as RouterStateSnapshot));
  return result instanceof UrlTree ? TestBed.inject(Router).serializeUrl(result) : result;
}

describe('La cuenta de administración solo usa Gestión y Admin', () => {
  it('el administrador que entra a una sección de la comunidad va a su panel', async () => {
    for (const url of ['/inicio', '/explorar', '/jornadas', '/jornadas/nueva', '/ranking', '/perfil', '/reportes/mios', '/reportes/nuevo', '/verificacion']) {
      expect(await run(url, 'administrator')).toBe('/admin');
    }
  });

  it('el administrador sí abre la ficha de un reporte o de una jornada que revisa', async () => {
    expect(await run('/reporte/870ff9f4-98f8-464f-8378-fa0ff46d9be2', 'administrator')).toBe(true);
    expect(await run('/jornadas/870ff9f4-98f8-464f-8378-fa0ff46d9be2', 'administrator')).toBe(true);
  });

  it('el resto de roles y los visitantes entran normal', async () => {
    for (const role of ['citizen', 'volunteer', 'organization', 'institution', null]) {
      expect(await run('/inicio', role)).toBe(true);
      expect(await run('/explorar', role)).toBe(true);
    }
  });
});
