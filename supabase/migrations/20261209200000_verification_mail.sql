-- Verificación de organizaciones e instituciones: avisos a la administración y correos.
-- 1. Cuando alguien envía una solicitud, cada administrador recibe un aviso en la campanita
--    (y en el celular), con enlace directo a Administración → Verificaciones.
-- 2. Marcas para que la función verification-mail mande cada correo una sola vez
--    (aviso a la administración al recibirla; respuesta a la organización al revisarla).

alter table public.verification_requests add column if not exists admin_mailed_at timestamptz;
alter table public.verification_requests add column if not exists result_mailed_at timestamptz;

create or replace function public.notify_admins_verification_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  admin_id uuid;
begin
  for admin_id in select id from public.profiles where role = 'administrator' and id <> new.user_id loop
    perform public.notify_user(
      admin_id, 'verificacion',
      'Nueva solicitud de verificación',
      new.organization_name || ' pide entrar como ' || case when new.requested_role = 'institution' then 'institución' else 'organización' end || '. Revisa sus documentos para aprobarla.',
      '/admin/verificaciones'
    );
  end loop;
  return null;
end;
$$;

revoke execute on function public.notify_admins_verification_request() from public, anon, authenticated;

drop trigger if exists verification_requests_notify_admins on public.verification_requests;
create trigger verification_requests_notify_admins
  after insert on public.verification_requests
  for each row execute function public.notify_admins_verification_request();
