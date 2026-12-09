-- La base real tenía una versión distinta de la regla profiles_role_check que rechaza el rol
-- 'administrator', y cualquier actualización de un perfil de administrador fallaba
-- (error 23514 al aplicar las migraciones del 2026-12-08). Se deja la regla como la usa la app:
-- los cinco roles. Si algún perfil tuviera un rol distinto, falla y no cambia nada.
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check
  check (role in ('citizen', 'volunteer', 'organization', 'institution', 'administrator'));
