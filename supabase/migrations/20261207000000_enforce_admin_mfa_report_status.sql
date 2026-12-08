-- Cierra el acceso alternativo al cambio de estado de reportes sin completar 2FA.
-- is_admin() ya exige AAL2 para cuentas con factor verificado, pero set_report_status
-- y el disparador de secuencia comprobaban únicamente el rol almacenado en profiles.

create or replace function public.set_report_status(report_id uuid, new_status text, note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  my_role text := public.current_user_role();
  current_status text;
  clean_note text := nullif(trim(coalesce(note, '')), '');
begin
  if new_status not in ('reportado', 'en_revision', 'en_proceso', 'resuelto', 'rechazado') then
    raise exception 'Estado no válido.' using errcode = '22023';
  end if;
  if clean_note is not null and char_length(clean_note) > 500 then
    raise exception 'La nota no puede superar 500 caracteres.' using errcode = '22023';
  end if;

  select r.status into current_status from public.reports r where r.id = set_report_status.report_id for update;
  if current_status is null then
    raise exception 'El reporte no existe.' using errcode = 'P0002';
  end if;
  if current_status = new_status then
    raise exception 'El reporte ya está en ese estado.' using errcode = '22023';
  end if;

  if my_role = 'administrator' then
    if not public.mfa_satisfied() then
      raise exception 'Completa la verificación en dos pasos para moderar reportes.' using errcode = '42501';
    end if;
    if not (new_status = 'rechazado' or (current_status = 'rechazado' and new_status = 'reportado')) then
      raise exception 'Como administrador solo puedes rechazar un reporte o restaurar uno rechazado. El avance lo marca la institución responsable.' using errcode = '42501';
    end if;
  elsif my_role = 'institution' then
    if not public.can_manage_report(set_report_status.report_id) then
      raise exception 'Este reporte no pertenece a tu jurisdicción.' using errcode = '42501';
    end if;
    if new_status = 'reportado' then
      raise exception 'Un reporte no puede volver a "Reportado".' using errcode = '22023';
    end if;
  elsif my_role = 'organization' then
    if not public.participates_in_report(set_report_status.report_id) then
      raise exception 'Solo puedes actualizar reportes en los que tu organización participa.' using errcode = '42501';
    end if;
    if new_status not in ('en_proceso', 'resuelto') or current_status in ('resuelto', 'rechazado') then
      raise exception 'Una organización solo puede marcar un reporte abierto como "En proceso" o "Resuelto".' using errcode = '42501';
    end if;
  else
    raise exception 'Solo la institución responsable, una organización participante o un administrador puede cambiar el estado.' using errcode = '42501';
  end if;

  if new_status = 'rechazado' and clean_note is null then
    raise exception 'Escribe el motivo del rechazo.' using errcode = '22023';
  end if;
  if new_status = 'resuelto' and not exists (
    select 1 from public.report_evidence e where e.report_id = set_report_status.report_id
  ) then
    raise exception 'Para marcarlo como resuelto sube al menos una foto de cómo quedó.' using errcode = '22023';
  end if;

  perform set_config('conectard.status_note', coalesce(clean_note, ''), true);
  update public.reports r set status = new_status where r.id = set_report_status.report_id;
end;
$$;

create or replace function public.enforce_report_status_sequence()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_role text := public.current_user_role();
  expected_status text;
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  if actor_role = 'administrator' and not public.mfa_satisfied() then
    raise exception 'Completa la verificación en dos pasos para moderar reportes.' using errcode = '42501';
  end if;

  -- El rol por sí solo nunca da derecho a saltarse el ciclo de estados.
  if actor_role = 'administrator' and public.is_admin()
    and (new.status = 'rechazado' or (old.status = 'rechazado' and new.status = 'reportado')) then
    return new;
  end if;

  expected_status := case old.status
    when 'reportado' then 'en_revision'
    when 'en_revision' then 'en_proceso'
    when 'en_proceso' then 'resuelto'
    else null
  end;

  if expected_status is null or new.status <> expected_status then
    raise exception 'El reporte debe avanzar en orden: Reportado → En revisión → En proceso → Resuelto.'
      using errcode = '22023';
  end if;

  return new;
end;
$$;
