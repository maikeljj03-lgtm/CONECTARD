import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { RolesService } from '../services/roles.service';

/** Fichas que la administración sí abre desde su panel (ver un reporte o una jornada que está revisando). */
const ADMIN_ALLOWED = [/^\/reporte\/[^/?#]+/, /^\/jornadas\/[0-9a-f-]{36}(?:[?#].*)?$/i];

/**
 * La cuenta de administración es de gestión (como en un SaaS): solo usa Gestión y Admin.
 * Si entra a una sección de la comunidad (inicio, explorar, jornadas, reportar, ranking, perfil…),
 * se la lleva a su panel. A cualquier otra persona (con o sin sesión) la deja pasar.
 */
export const notAdminGuard: CanActivateFn = async (_route, state) => {
  const roles = inject(RolesService);
  const router = inject(Router);
  if (ADMIN_ALLOWED.some((pattern) => pattern.test(state.url))) return true;
  try {
    return (await roles.currentRole()) === 'administrator' ? router.createUrlTree(['/admin']) : true;
  } catch {
    return true;
  }
};
