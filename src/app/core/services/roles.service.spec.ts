import { TestBed } from '@angular/core/testing';
import { AuthService } from './auth.service';
import { RolesService } from './roles.service';

describe('Rol de la sesión (se actualiza si la administración lo cambia)', () => {
  let role = 'citizen';
  let queries = 0;
  let roles: RolesService;

  beforeEach(() => {
    role = 'citizen';
    queries = 0;
    const client = {
      from: () => ({ select: () => ({ eq: () => ({ single: async () => { queries++; return { data: { role }, error: null }; } }) }) }),
    };
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: AuthService, useValue: { getCurrentUser: async () => ({ id: 'u1' }), supabase: async () => client } }],
    });
    roles = TestBed.inject(RolesService);
  });

  it('guarda el rol un rato para no consultarlo en cada pantalla', async () => {
    expect(await roles.currentRole()).toBe('citizen');
    expect(await roles.currentRole()).toBe('citizen');
    expect(queries).toBe(1);
  });

  it('pasado el minuto vuelve a consultarlo y ve el rol nuevo', async () => {
    const realNow = Date.now;
    try {
      let now = 1_000_000;
      Date.now = () => now;
      await roles.currentRole();
      role = 'volunteer';
      now += RolesService.MAX_AGE_MS + 1;
      expect(await roles.currentRole()).toBe('volunteer');
      expect(queries).toBe(2);
    } finally {
      Date.now = realNow;
    }
  });

  it('avisa a los menús cuando el rol cambia (y no cuando sigue igual)', async () => {
    const seen: (string | null)[] = [];
    roles.role$.subscribe((value) => seen.push(value));
    await roles.currentRole();
    await roles.currentRole(true);
    role = 'organization';
    await roles.currentRole(true);
    expect(seen).toEqual([null, 'citizen', 'organization']);
  });

  it('al cerrar sesión se olvida el rol', async () => {
    await roles.currentRole();
    roles.clearCache();
    expect(roles.role$.value).toBeNull();
  });
});
