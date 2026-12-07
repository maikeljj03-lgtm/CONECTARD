-- Guarda una jornada y sus reportes enlazados en una sola transacción.
-- Evita dejar jornadas sin vínculos cuando falla una petición secundaria.
create or replace function public.save_community_event(
  target_event uuid,
  event_data jsonb,
  target_report_ids uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  saved_event_id uuid;
  event_row public.community_events%rowtype;
  event_title text;
  event_description text;
  event_starts_at timestamptz;
  event_ends_at timestamptz;
  event_location text;
  event_province text;
  event_municipality text;
  event_latitude double precision;
  event_longitude double precision;
  event_capacity integer;
  report_ids uuid[] := coalesce(target_report_ids, '{}'::uuid[]);
  report_count integer;
  distinct_report_count integer;
begin
  if current_user_id is null then
    raise exception 'Inicia sesión para organizar una jornada.' using errcode = '42501';
  end if;
  if not public.has_any_role(array['organization', 'institution', 'administrator']) then
    raise exception 'Tu cuenta no tiene permiso para organizar jornadas.' using errcode = '42501';
  end if;
  if jsonb_typeof(event_data) is distinct from 'object' then
    raise exception 'Los datos de la jornada no son válidos.' using errcode = '22023';
  end if;

  event_title := btrim(coalesce(event_data ->> 'title', ''));
  event_description := btrim(coalesce(event_data ->> 'description', ''));
  event_starts_at := nullif(event_data ->> 'starts_at', '')::timestamptz;
  event_ends_at := nullif(event_data ->> 'ends_at', '')::timestamptz;
  event_location := btrim(coalesce(event_data ->> 'location_name', ''));
  event_province := nullif(btrim(coalesce(event_data ->> 'province', '')), '');
  event_municipality := nullif(btrim(coalesce(event_data ->> 'municipality', '')), '');
  event_latitude := nullif(event_data ->> 'latitude', '')::double precision;
  event_longitude := nullif(event_data ->> 'longitude', '')::double precision;
  event_capacity := nullif(event_data ->> 'capacity', '')::integer;

  if char_length(event_title) not between 5 and 120
    or char_length(event_description) not between 10 and 2000
    or char_length(event_location) not between 3 and 200
    or event_starts_at is null
    or event_ends_at is null
    or event_ends_at <= event_starts_at
    or event_ends_at > event_starts_at + interval '3 days'
    or (event_capacity is not null and event_capacity not between 1 and 5000)
    or ((event_latitude is null) <> (event_longitude is null)) then
    raise exception 'Revisa el título, la descripción, la fecha, el lugar y el cupo de la jornada.' using errcode = '22023';
  end if;

  select count(*), count(distinct requested.report_id)
  into report_count, distinct_report_count
  from unnest(report_ids) as requested(report_id);
  if report_count > 10 or report_count <> distinct_report_count then
    raise exception 'Una jornada puede enlazar hasta 10 reportes distintos.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from unnest(report_ids) as requested(report_id)
    left join public.reports r on r.id = requested.report_id
    where r.id is null or r.status = 'rechazado'
  ) then
    raise exception 'Uno de los reportes enlazados no existe o no está disponible.' using errcode = '22023';
  end if;

  if target_event is null then
    if event_starts_at <= now() - interval '1 hour' then
      raise exception 'La jornada no puede empezar en el pasado.' using errcode = '22023';
    end if;
    insert into public.community_events (
      organizer_id, title, description, starts_at, ends_at, location_name,
      province, municipality, latitude, longitude, capacity
    ) values (
      current_user_id, event_title, event_description, event_starts_at, event_ends_at,
      event_location, event_province, event_municipality, event_latitude, event_longitude, event_capacity
    ) returning id into saved_event_id;
  else
    select * into event_row
    from public.community_events e
    where e.id = target_event
    for update;
    if not found then
      raise exception 'La jornada no existe.' using errcode = 'P0002';
    end if;
    if event_row.organizer_id <> current_user_id and not public.is_admin() then
      raise exception 'Solo quien organiza la jornada puede editarla.' using errcode = '42501';
    end if;
    if event_row.status <> 'programado' then
      raise exception 'Esta jornada ya terminó o fue cancelada: no se puede editar.' using errcode = '22023';
    end if;
    update public.community_events e
    set title = event_title,
        description = event_description,
        starts_at = event_starts_at,
        ends_at = event_ends_at,
        location_name = event_location,
        province = event_province,
        municipality = event_municipality,
        latitude = event_latitude,
        longitude = event_longitude,
        capacity = event_capacity
    where e.id = target_event
    returning e.id into saved_event_id;
  end if;

  delete from public.event_reports er
  where er.event_id = saved_event_id
    and not (er.report_id = any(report_ids));

  insert into public.event_reports (event_id, report_id)
  select saved_event_id, requested.report_id
  from unnest(report_ids) as requested(report_id)
  on conflict (event_id, report_id) do nothing;

  return saved_event_id;
end;
$$;

revoke all on function public.save_community_event(uuid, jsonb, uuid[]) from public, anon;
grant execute on function public.save_community_event(uuid, jsonb, uuid[]) to authenticated;
