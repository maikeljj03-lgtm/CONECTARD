-- =====================================================================
-- Arreglos de datos encontrados en la depuración (2026-12-06)
-- =====================================================================
-- 1. "Este mes" y "Este año" (ranking y perfil) se cortaban a la medianoche UTC (8:00 p. m. en RD).
-- 2. Cifras de Inicio calculadas en el servidor con todos los reportes (antes, con una muestra de 150).
-- 3. Municipio, sector, dirección y biografía vacíos se guardan como "sin dato" (null), no como texto vacío.
-- Es seguro ejecutarla varias veces.

-- ---------------------------------------------------------------------
-- 1. Inicio del mes / año en hora de República Dominicana
-- ---------------------------------------------------------------------
create or replace function public.rd_period_start(unit text)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select (date_trunc(unit, now() at time zone 'America/Santo_Domingo')) at time zone 'America/Santo_Domingo';
$$;

create or replace function public.my_progress()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  total integer;
  month_points integer;
  info record;
begin
  if me is null then
    raise exception 'Inicia sesión para ver tu progreso.' using errcode = '42501';
  end if;
  select coalesce(sum(points), 0) into total from public.point_events where user_id = me;
  select coalesce(sum(points), 0) into month_points from public.point_events
  where user_id = me and created_at >= public.rd_period_start('month');
  select * into info from public.level_info(total);
  return jsonb_build_object(
    'points', total,
    'month_points', month_points,
    'level', info.level,
    'level_name', info.name,
    'level_floor', info.floor_points,
    'next_level_points', info.next_points,
    'actions', coalesce((select jsonb_object_agg(action, n) from (select action, count(*) n from public.point_events where user_id = me group by action) a), '{}'::jsonb),
    'badges', coalesce((select jsonb_agg(jsonb_build_object('badge', badge, 'earned_at', earned_at) order by earned_at) from public.user_badges where user_id = me), '[]'::jsonb)
  );
end;
$$;

create or replace function public.leaderboard(period text default 'mes', audience text default 'personas', only_province text default null, max_rows integer default 50)
returns table (rank_position integer, name text, avatar_url text, role text, province text, points integer, level_name text, is_me boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  since timestamptz := case period
    when 'mes' then public.rd_period_start('month')
    when 'anio' then public.rd_period_start('year')
    else '-infinity'::timestamptz
  end;
begin
  if period not in ('mes', 'anio', 'todo') or audience not in ('personas', 'organizaciones') then
    raise exception 'Filtro de ranking no válido.' using errcode = '22023';
  end if;
  return query
  with totals as (
    select pe.user_id, sum(pe.points)::integer as total
    from public.point_events pe
    where pe.created_at >= since
    group by pe.user_id
  ),
  lifetime as (
    select pe.user_id, sum(pe.points)::integer as total from public.point_events pe group by pe.user_id
  )
  select
    (rank() over (order by t.total desc))::integer,
    coalesce(nullif(p.full_name, ''), 'Vecino'),
    p.avatar_url,
    p.role,
    p.province,
    t.total,
    (select li.name from public.level_info(l.total) li),
    p.id = (select auth.uid())
  from totals t
  join public.profiles p on p.id = t.user_id
  join lifetime l on l.user_id = t.user_id
  where p.show_in_ranking
    and p.role <> 'administrator'
    and (case when audience = 'personas' then p.role in ('citizen', 'volunteer') else p.role in ('organization', 'institution') end)
    and (only_province is null or p.province = only_province)
  order by t.total desc, p.full_name
  limit least(greatest(coalesce(max_rows, 50), 1), 100);
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Cifras de Inicio (hoy, resueltos en 7 días y reportes por día en 14 días)
-- ---------------------------------------------------------------------
-- Usa la vista pública con los permisos de quien pregunta: cuenta lo mismo que se ve en el mapa.
create or replace function public.community_pulse(target_province text default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with today as (
    select (now() at time zone 'America/Santo_Domingo')::date as d
  ),
  scoped as (
    select r.created_at, r.status, r.status_updated_at
    from public.public_reports r
    where r.status <> 'rechazado'
      and (target_province is null or r.province = target_province)
  ),
  days as (
    select (select d from today) - offs as d from generate_series(13, 0, -1) as offs
  )
  select jsonb_build_object(
    'new_today', (select count(*) from scoped s where (s.created_at at time zone 'America/Santo_Domingo')::date = (select d from today)),
    'resolved_7d', (select count(*) from scoped s where s.status = 'resuelto' and coalesce(s.status_updated_at, s.created_at) >= now() - interval '7 days'),
    'daily_14', (
      select jsonb_agg((select count(*) from scoped s where (s.created_at at time zone 'America/Santo_Domingo')::date = days.d) order by days.d)
      from days
    )
  );
$$;

revoke execute on function public.community_pulse(text) from public;
grant execute on function public.community_pulse(text) to anon, authenticated;
revoke execute on function public.rd_period_start(text) from public, anon;
grant execute on function public.rd_period_start(text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3. Texto vacío → sin dato
-- ---------------------------------------------------------------------
create or replace function public.blank_report_fields()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.municipality := nullif(btrim(new.municipality), '');
  new.sector := nullif(btrim(new.sector), '');
  new.address := nullif(btrim(new.address), '');
  return new;
end;
$$;

-- El nombre empieza con "a_" para que corra antes que los demás disparadores (asignación, duplicados…).
drop trigger if exists a_blank_report_fields on public.reports;
create trigger a_blank_report_fields
  before insert or update of municipality, sector, address on public.reports
  for each row execute function public.blank_report_fields();

create or replace function public.blank_profile_fields()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.municipality := nullif(btrim(new.municipality), '');
  new.sector := nullif(btrim(new.sector), '');
  new.bio := nullif(btrim(new.bio), '');
  return new;
end;
$$;

drop trigger if exists a_blank_profile_fields on public.profiles;
create trigger a_blank_profile_fields
  before insert or update of municipality, sector, bio on public.profiles
  for each row execute function public.blank_profile_fields();

revoke execute on function public.blank_report_fields() from public, anon, authenticated;
revoke execute on function public.blank_profile_fields() from public, anon, authenticated;

-- Datos que ya estaban guardados con texto vacío.
update public.reports set municipality = municipality, sector = sector, address = address
where municipality = '' or sector = '' or address = ''
   or municipality <> btrim(municipality) or sector <> btrim(sector) or address <> btrim(address);
update public.profiles set municipality = municipality, sector = sector, bio = bio
where municipality = '' or sector = '' or bio = '';
