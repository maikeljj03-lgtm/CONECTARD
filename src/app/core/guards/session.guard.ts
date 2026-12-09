import { Capacitor } from '@capacitor/core';
import { inject } from '@angular/core';
import { CanActivateFn, Router, UrlTree } from '@angular/router';
import { AuthService, RoleMismatchError } from '../services/auth.service';
import { VerificationService } from '../services/verification.service';
import { consumeReturnUrl } from '../utils/return-url';
import { requireTrustedDevice } from './device-verification';

/**
 * Para páginas públicas: deja pasar siempre, pero antes resuelve la sesión
 * (incluido el regreso de Google con ?code=...) para mostrar al usuario.
 */
export const sessionGuard: CanActivateFn = async (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  const verificationService = inject(VerificationService);
  const isAuthCallback = state.url.includes('code=');

  // Si la red social rechaza el acceso, Supabase vuelve con ?error_description=...
  // Se envía al login para mostrar un mensaje claro en vez de dejarlo en la URL.
  const params = new URLSearchParams(state.url.split('?')[1]?.split('#')[0] ?? '');
  const providerError = params.get('error_description') ?? params.get('error');
  if (providerError) {
    auth.clearPendingGoogleRole();
    return router.createUrlTree(['/auth/login'], { queryParams: { auth_callback: 'failed', reason: providerError.slice(0, 200) } });
  }

  try {
    await auth.initialize();
    const user = await auth.getCurrentUser();
    if (user && !user.email_confirmed_at) {
      await auth.signOut('local');
      return router.createUrlTree(['/auth/login'], { queryParams: { unverified: '1' } });
    }
    if (user) {
      const selectedGoogleRole = isAuthCallback ? await auth.applyPendingGoogleRole() : null;
      if (isAuthCallback) {
        // La versión nativa confía el dispositivo en NativeAuthService; la web conserva el OTP.
        if (Capacitor.isNativePlatform()) auth.trustDevice(user.id);
        // Cuenta nueva de Google que eligió organización o institución: se acaba de crear aquí y Google
        // ya confirmó el correo, así que va directo a llenar sus datos para que la administración la apruebe.
        else if (selectedGoogleRole === 'organization' || selectedGoogleRole === 'institution') auth.trustDevice(user.id);
      }
      const verification = await requireTrustedDevice(auth, router, user);
      if (verification) return verification;
      auth.cacheAuthenticatedUser(user);
      // Al volver de Google (?code=...) se entra directo a la homepage.
      // Al volver de Google: a la página de origen (si la había) o al inicio.
      if (isAuthCallback) {
        // Igual que al entrar con correo: quien pidió ser organización o institución y aún no envió
        // sus documentos va a la verificación (la primera vez y también en los siguientes ingresos).
        const needsDocuments = selectedGoogleRole === 'organization' || selectedGoogleRole === 'institution'
          || await verificationService.needsDocuments();
        if (needsDocuments) return router.parseUrl('/verificacion?bienvenida=1');
        return router.parseUrl(consumeReturnUrl() ?? '/inicio');
      }
    }
    return true;
  } catch (error) {
    if (isAuthCallback) auth.clearPendingGoogleRole();
    // Eligió un tipo de cuenta que no es el suyo: no entra y se le dice cuál es.
    if (error instanceof RoleMismatchError) {
      await auth.signOut('local').catch(() => undefined);
      return router.createUrlTree(['/auth/login'], { queryParams: { auth_callback: 'failed', reason: `rol_${error.actualRole}` } });
    }
    // Si Supabase no responde, la página pública sigue funcionando sin sesión.
    return isAuthCallback
      ? router.createUrlTree(['/auth/login'], { queryParams: { auth_callback: 'failed' } })
      : true;
  }
};

/**
 * Para páginas solo de visitantes (la página de inicio pública y el acceso): si ya hay una
 * sesión completa, manda a la homepage en vez de mostrar el login o la bienvenida pública.
 * Los regresos de Google o de un enlace de confirmación (?code=...) se resuelven igual que antes.
 */
export const guestOnlyGuard: CanActivateFn = async (route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  // sessionGuard siempre devuelve una promesa de true o de una redirección.
  const result = (await sessionGuard(route, state)) as boolean | UrlTree;
  if (result !== true) return result;
  // Los enlaces de confirmación del correo llegan al acceso con ?code=: la página los procesa.
  if (state.url.includes('code=') || state.url.includes('token_hash=')) return true;
  return auth.getCachedCurrentUser() ? router.parseUrl(consumeReturnUrl() ?? '/inicio') : true;
};
