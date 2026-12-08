import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../services/auth.service';
import { requireTrustedDevice } from './device-verification';
import { rememberReturnUrl } from '../utils/return-url';

/** Exige una sesión con correo confirmado. Para pantallas privadas. */
export const authGuard: CanActivateFn = async (_route, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);

  try {
    // The app can return from Supabase directly to /landing with ?code=...
    // Wait for Supabase to exchange that PKCE code before checking the user.
    await auth.initialize();
    const user = await auth.getCurrentUser();
    if (user?.email_confirmed_at) {
      const verification = await requireTrustedDevice(auth, router, user);
      if (verification) return verification;
      auth.cacheAuthenticatedUser(user);
      return true;
    }
    if (user) await auth.signOut();
    // Tras iniciar sesión, vuelve a la acción que intentaba hacer (p. ej. crear un reporte).
    rememberReturnUrl(state.url);
    return router.createUrlTree(['/auth/login'], {
      queryParams: {
        ...(user ? { unverified: '1' } : {}),
        ...(state.url.includes('code=') ? { auth_callback: 'failed' } : {}),
      },
    });
  } catch {
    // Conserva también el destino si Auth no respondió temporalmente.
    rememberReturnUrl(state.url);
    return router.createUrlTree(['/auth/login'], {
      queryParams: state.url.includes('code=') ? { auth_callback: 'failed' } : undefined,
    });
  }
};
