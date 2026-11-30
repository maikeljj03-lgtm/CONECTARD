import { NgModule } from '@angular/core';
import { CanActivateFn, RouterModule, Routes } from '@angular/router';
import { guestOnlyGuard } from '../../core/guards/session.guard';
import { AuthPage } from './pages/auth/auth.page';

/**
 * Con la sesión iniciada, el login y el registro mandan a la homepage.
 * El cambio de contraseña (sesión temporal de recuperación) y los enlaces del correo se dejan pasar siempre.
 */
const authPagesGuard: CanActivateFn = (route, state) => {
  // Los enlaces del correo (confirmar cuenta, ?code=...) los procesa la propia página, como antes.
  if (route.paramMap.get('mode') === 'reset-password' || state.url.includes('code=')) return true;
  return guestOnlyGuard(route, state);
};

const routes: Routes = [
  { path: '', redirectTo: 'login', pathMatch: 'full' },
  // /auth/login, /auth/register, /auth/verify-email, /auth/verify-login, /auth/forgot-password, /auth/reset-password
  { path: ':mode', component: AuthPage, canActivate: [authPagesGuard] },
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule],
})
export class AuthRoutingModule {}
