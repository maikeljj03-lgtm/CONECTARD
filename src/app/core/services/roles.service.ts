import { Injectable, inject } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { roleCan, type Permission } from '../constants/permissions';
import type { AdminUser, Profile, UserRole } from '../models/profile.model';
import { AuthService } from './auth.service';

/** Roles y permisos (RF-03): consultar el rol actual, activar voluntariado y administrar roles. */
@Injectable({ providedIn: 'root' })
export class RolesService {
  private readonly auth = inject(AuthService);
  /** Rol del usuario actual, guardado un rato para no consultarlo en cada pantalla. */
  private cache: { userId: string; role: UserRole; at: number } | null = null;
  /** El rol puede cambiar con la sesión abierta (la persona activa voluntariado o se verifica una ONG). */
  static readonly MAX_AGE_MS = 60_000;
  /** Avisa cuando el rol cambia, para que menús y permisos se actualicen solos. */
  readonly role$ = new BehaviorSubject<UserRole | null>(null);

  /** Rol de quien tiene la sesión iniciada, o null si no hay sesión. */
  async currentRole(refresh = false): Promise<UserRole | null> {
    const user = await this.auth.getCurrentUser();
    if (!user) {
      this.setCache(null);
      return null;
    }
    const fresh = this.cache?.userId === user.id && Date.now() - this.cache.at < RolesService.MAX_AGE_MS;
    if (!refresh && fresh) return this.cache!.role;
    const client = await this.auth.supabase();
    const { data, error } = await client.from('profiles').select('role').eq('id', user.id).single();
    if (error) throw error;
    this.setCache({ userId: user.id, role: (data as { role: UserRole }).role, at: Date.now() });
    return this.cache!.role;
  }

  private setCache(value: { userId: string; role: UserRole; at: number } | null): void {
    const before = this.cache?.role ?? null;
    this.cache = value;
    const after = value?.role ?? null;
    if (before !== after || this.role$.value !== after) this.role$.next(after);
  }

  async can(permission: Permission): Promise<boolean> {
    try {
      return roleCan(await this.currentRole(), permission);
    } catch {
      return false;
    }
  }

  clearCache(): void {
    this.setCache(null);
  }

  // ---------- Usuario ----------

  /** Un ciudadano activa el rol de voluntario inmediatamente. */
  async activateVolunteer(): Promise<Profile> {
    const client = await this.auth.supabase();
    const { data, error } = await client.rpc('activate_volunteer_role');
    if (error) throw error;
    const profile = data as Profile;
    const user = await this.auth.getCurrentUser();
    if (user) this.setCache({ userId: user.id, role: profile.role, at: Date.now() });
    return profile;
  }

  // ---------- Administrador ----------

  async listUsers(search: string, role: UserRole | ''): Promise<AdminUser[]> {
    const client = await this.auth.supabase();
    const { data, error } = await client.rpc('admin_list_users', {
      search: search.trim() || null,
      role_filter: role || null,
      max_rows: 200,
    });
    if (error) throw error;
    return (data ?? []) as AdminUser[];
  }

  async setUserRole(userId: string, role: UserRole, notes = ''): Promise<void> {
    const client = await this.auth.supabase();
    const { error } = await client.rpc('admin_set_user_role', {
      target_user: userId,
      new_role: role,
      notes: notes.trim() || null,
    });
    if (error) throw error;
  }
}
