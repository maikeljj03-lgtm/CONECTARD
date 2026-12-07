import { Injectable, inject } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { roleCan, type Permission } from '../constants/permissions';
import type { AdminUser, Profile, UserRole } from '../models/profile.model';
import { AuthService } from './auth.service';

/** Roles y permisos (RF-03): consultar el rol actual, solicitar voluntariado y administrar roles. */
@Injectable({ providedIn: 'root' })
export class RolesService {
  private readonly auth = inject(AuthService);
  /** Rol del usuario actual, guardado un rato para no consultarlo en cada pantalla. */
  private cache: { userId: string; role: UserRole; at: number } | null = null;
  /** El rol puede cambiar con la sesión abierta (la administración aprueba un voluntariado o una ONG). */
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

  /** Un ciudadano pide ser voluntario; queda pendiente de revisión. */
  async requestVolunteer(): Promise<Profile> {
    const client = await this.auth.supabase();
    const { data, error } = await client.rpc('request_volunteer_role');
    if (error) throw error;
    return data as Profile;
  }

  // ---------- Administrador ----------

  /** Ciudadanos que pidieron ser voluntarios y esperan revisión. */
  async listVolunteerRequests(): Promise<Profile[]> {
    const client = await this.auth.supabase();
    const { data, error } = await client
      .from('profiles')
      .select('*')
      .eq('requested_role', 'volunteer')
      .eq('verification_status', 'pending')
      .eq('role', 'citizen')
      .order('updated_at', { ascending: true });
    if (error) throw error;
    return (data ?? []) as Profile[];
  }

  async reviewVolunteer(userId: string, approve: boolean, notes: string): Promise<void> {
    const client = await this.auth.supabase();
    const { error } = await client.rpc('review_volunteer_request', {
      target_user: userId,
      approve,
      notes: notes.trim() || null,
    });
    if (error) throw error;
  }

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
