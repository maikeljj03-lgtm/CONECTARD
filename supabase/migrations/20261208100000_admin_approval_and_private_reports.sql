-- Los reportes nuevos esperan revisión administrativa antes de publicarse.
-- Solo su autor y administración pueden consultar el contenido en revisión o rechazado.

create or replace function public.report_is_visible(target_report uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.reports r
    where r.id = target_report
      and (
        r.status in ('en_proceso', 'resuelto')
        or r.author_id = (select auth.uid())
        or exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'administrator')
      )
  );
$$;

create or replace function public.report_is_published(target_report uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.reports r
    where r.id = target_report and r.status in ('en_proceso', 'resuelto')
  );
$$;

revoke all on function public.report_is_visible(uuid) from public;
revoke all on function public.report_is_published(uuid) from public;
grant execute on function public.report_is_visible(uuid) to anon, authenticated;
grant execute on function public.report_is_published(uuid) to authenticated;

-- Los registros existentes en "Reportado" aún no habían pasado por aprobación.
-- Se ponen en revisión y quedan privados hasta que administración los acepte.
update public.reports set status = 'en_revision' where status = 'reportado';
alter table public.reports alter column status set default 'en_revision';

drop policy if exists "Users create their own reports" on public.reports;
create policy "Users create their own reports"
  on public.reports for insert to authenticated
  with check (author_id = (select auth.uid()) and status = 'en_revision');

-- La ventana de edición sigue disponible mientras el reporte está pendiente.
create or replace function public.report_is_editable(target uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.reports r
    where r.id = target
      and r.author_id = (select auth.uid())
      and r.status = 'en_revision'
      and r.created_at > now() - public.report_edit_window()
  );
$$;

-- Aceptar publica el reporte directamente en "En proceso". Las organizaciones y la
-- institución asignada solo pueden registrar la resolución después de esa aprobación.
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
    if not (
      ((current_status in ('en_revision', 'reportado')) and new_status = 'en_proceso')
      or (current_status not in ('resuelto', 'rechazado') and new_status = 'rechazado')
      or (current_status = 'rechazado' and new_status = 'en_revision')
    ) then
      raise exception 'Como administrador puedes aceptar un reporte pendiente, rechazarlo o devolver uno rechazado a revisión.' using errcode = '42501';
    end if;
  elsif exists (
    select 1 from public.reports r where r.id = set_report_status.report_id and r.author_id = (select auth.uid())
  ) then
    if current_status <> 'en_proceso' or new_status <> 'resuelto' then
      raise exception 'Solo puedes confirmar la solución de tu propio reporte aprobado.' using errcode = '42501';
    end if;
  elsif my_role = 'institution' then
    if not public.can_manage_report(set_report_status.report_id) then
      raise exception 'Este reporte no pertenece a tu jurisdicción.' using errcode = '42501';
    end if;
    if current_status <> 'en_proceso' or new_status <> 'resuelto' then
      raise exception 'La institución puede resolver un reporte después de que administración lo haya aprobado.' using errcode = '42501';
    end if;
  elsif my_role = 'organization' then
    if not public.participates_in_report(set_report_status.report_id) then
      raise exception 'Solo puedes actualizar reportes en los que tu organización participa.' using errcode = '42501';
    end if;
    if current_status <> 'en_proceso' or new_status <> 'resuelto' then
      raise exception 'La organización participante puede resolver un reporte aprobado.' using errcode = '42501';
    end if;
  else
    raise exception 'Solo administración puede aprobar reportes.' using errcode = '42501';
  end if;

  if new_status = 'rechazado' and clean_note is null then
    raise exception 'Escribe el motivo del rechazo.' using errcode = '22023';
  end if;
  if new_status = 'resuelto'
     and not exists (select 1 from public.reports r where r.id = set_report_status.report_id and r.author_id = (select auth.uid()))
     and not exists (select 1 from public.report_evidence e where e.report_id = set_report_status.report_id) then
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
declare actor_role text := public.current_user_role();
begin
  if new.status is not distinct from old.status then return new; end if;
  if actor_role = 'administrator' and not public.mfa_satisfied() then
    raise exception 'Completa la verificación en dos pasos para moderar reportes.' using errcode = '42501';
  end if;

  if actor_role = 'administrator' and public.is_admin()
     and (
       (old.status in ('en_revision', 'reportado') and new.status = 'en_proceso')
       or (old.status not in ('resuelto', 'rechazado') and new.status = 'rechazado')
       or (old.status = 'rechazado' and new.status = 'en_revision')
     ) then
    return new;
  end if;
  if old.status = 'en_proceso' and new.status = 'resuelto'
     and exists (select 1 from public.reports r where r.id = old.id and r.author_id = (select auth.uid())) then
    return new;
  end if;
  if old.status = 'en_proceso' and new.status = 'resuelto'
     and (public.can_manage_report(old.id) or public.participates_in_report(old.id)) then
    return new;
  end if;
  raise exception 'El flujo requiere aprobación administrativa: En revisión → En proceso → Resuelto.' using errcode = '22023';
end;
$$;

-- Una vista segura oculta filas pendientes/rechazadas a cualquier persona ajena al autor o administración.
create or replace view public.public_reports
with (security_barrier = true)
as
select
  r.id, r.title, r.description, r.category, r.latitude, r.longitude, r.address,
  r.province, r.municipality, r.sector, r.status, r.is_anonymous,
  case when r.is_anonymous then null else nullif(p.full_name, '') end as author_name,
  case when r.is_anonymous then null else p.avatar_url end as author_avatar_url,
  (select m.path from public.report_media m where m.report_id = r.id and m.kind = 'image' order by m.position, m.created_at limit 1) as cover_path,
  (select count(*) from public.report_media m where m.report_id = r.id)::integer as media_count,
  (select count(*) from public.report_evidence e where e.report_id = r.id)::integer as evidence_count,
  coalesce((select max(h.created_at) from public.report_status_history h where h.report_id = r.id), r.created_at) as status_updated_at,
  (select count(*) from public.report_supports s where s.report_id = r.id)::integer as support_count,
  (select count(*) from public.report_comments c where c.report_id = r.id and c.deleted_at is null)::integer as comment_count,
  (select count(*) from public.report_volunteers v where v.report_id = r.id)::integer as volunteer_count,
  exists (select 1 from public.report_supports s where s.report_id = r.id and s.user_id = (select auth.uid())) as supported_by_me,
  exists (select 1 from public.report_volunteers v where v.report_id = r.id and v.user_id = (select auth.uid())) as joined_by_me,
  r.author_id = (select auth.uid()) as is_mine,
  r.created_at,
  lower(extensions.unaccent(coalesce(r.municipality, ''))) as municipality_key,
  lower(extensions.unaccent(coalesce(r.sector, ''))) as sector_key,
  lower(extensions.unaccent(concat_ws(' ', r.title, r.description, r.sector, r.municipality, r.address))) as search_key,
  nullif(i.full_name, '') as assigned_institution_name,
  coalesce(r.assigned_institution_id = (select auth.uid()), false) as assigned_to_me,
  case when r.duplicate_review = 'unido' then r.possible_duplicate_of end as merged_into,
  r.source, r.land_status,
  (select sv.rating from public.report_surveys sv where sv.report_id = r.id) as survey_rating
from public.reports r
join public.profiles p on p.id = r.author_id
left join public.profiles i on i.id = r.assigned_institution_id
where public.report_is_visible(r.id);

-- También se protegen los detalles secundarios para que no revelen IDs o actividad
-- de un reporte que todavía no se ha publicado.
create or replace view public.public_report_history
with (security_barrier = true)
as
select h.id, h.report_id, h.from_status, h.to_status, h.note,
  case when h.changed_by_role in ('institution', 'administrator') then h.changed_by_role end as actor_role,
  case
    when r.is_anonymous and h.changed_by = r.author_id then null
    when h.changed_by_role = 'institution' then coalesce(nullif(p.full_name, ''), 'Institución responsable')
    when h.changed_by_role = 'administrator' then 'Moderación de ConectaRD'
    when h.changed_by_role = 'organization' then coalesce(nullif(p.full_name, ''), 'Organización participante')
  end as actor_name,
  h.created_at
from public.report_status_history h
join public.reports r on r.id = h.report_id
left join public.profiles p on p.id = h.changed_by
where public.report_is_visible(r.id);

create or replace view public.public_report_comments
with (security_barrier = true)
as
select c.id, c.report_id, c.parent_id,
  case when c.deleted_at is null and not hidden.flagged then c.body end as body,
  c.deleted_at is not null as is_deleted, hidden.flagged as is_hidden,
  c.author_id = r.author_id as is_report_author,
  case when c.deleted_at is not null or (r.is_anonymous and c.author_id = r.author_id) then null else nullif(p.full_name, '') end as author_name,
  case when c.deleted_at is not null or (r.is_anonymous and c.author_id = r.author_id) then null else p.avatar_url end as author_avatar_url,
  case when r.is_anonymous and c.author_id = r.author_id then null else p.role end as author_role,
  c.author_id = (select auth.uid()) as is_mine, c.created_at, c.edited_at
from public.report_comments c
join public.reports r on r.id = c.report_id
join public.profiles p on p.id = c.author_id
cross join lateral (
  select (select count(distinct f.reporter_id) from public.content_flags f where f.target_type = 'comment' and f.target_id = c.id and f.status = 'pendiente') >= 3 as flagged
) hidden
where public.report_is_visible(r.id);

create or replace view public.public_report_volunteers
with (security_barrier = true)
as
select v.report_id,
  case when r.is_anonymous and v.user_id = r.author_id then null else nullif(p.full_name, '') end as name,
  case when r.is_anonymous and v.user_id = r.author_id then null else p.avatar_url end as avatar_url,
  case when r.is_anonymous and v.user_id = r.author_id then null else p.role end as role,
  v.user_id = r.author_id as is_report_author, v.user_id = (select auth.uid()) as is_mine, v.created_at
from public.report_volunteers v
join public.reports r on r.id = v.report_id
join public.profiles p on p.id = v.user_id
where public.report_is_visible(r.id);

create or replace view public.public_resource_requests
with (security_barrier = true)
as
select q.id, q.report_id, q.item, q.quantity, q.unit, q.description, q.status,
  case when r.is_anonymous and q.requester_id = r.author_id then null else nullif(p.full_name, '') end as requester_name,
  case when r.is_anonymous and q.requester_id = r.author_id then null else p.role end as requester_role,
  coalesce((select sum(d.quantity) from public.resource_donations d where d.request_id = q.id), 0) as received,
  coalesce((select sum(u.quantity) from public.resource_usages u where u.request_id = q.id), 0) as used,
  q.requester_id = (select auth.uid()) as is_mine, q.created_at
from public.resource_requests q
join public.reports r on r.id = q.report_id
join public.profiles p on p.id = q.requester_id
where public.report_is_visible(r.id);

create or replace view public.public_events
with (security_barrier = true)
as
select
  e.id, e.title, e.description, e.starts_at, e.ends_at, e.location_name,
  e.province, e.municipality, e.latitude, e.longitude, e.capacity,
  case when e.status = 'programado' and e.ends_at < now() then 'finalizado' else e.status end as status,
  nullif(p.full_name, '') as organizer_name, p.avatar_url as organizer_avatar_url, p.role as organizer_role,
  (select count(*) from public.event_attendees a where a.event_id = e.id)::integer as attendee_count,
  (select count(*) from public.event_attendees a where a.event_id = e.id and a.checked_in_at is not null)::integer as checked_in_count,
  (select count(*) from public.event_reports er where er.event_id = e.id and public.report_is_published(er.report_id))::integer as report_count,
  e.organizer_id = (select auth.uid()) as is_organizer,
  exists (select 1 from public.event_attendees a where a.event_id = e.id and a.user_id = (select auth.uid())) as is_registered,
  exists (select 1 from public.event_attendees a where a.event_id = e.id and a.user_id = (select auth.uid()) and a.checked_in_at is not null) as has_checked_in,
  e.created_at
from public.community_events e
join public.profiles p on p.id = e.organizer_id;

revoke all on public.public_reports, public.public_report_history, public.public_report_comments,
  public.public_report_volunteers, public.public_resource_requests from anon, authenticated;
grant select on public.public_reports, public.public_report_history, public.public_report_comments,
  public.public_report_volunteers, public.public_resource_requests to anon, authenticated;
revoke all on public.public_events from anon, authenticated;
grant select on public.public_events to anon, authenticated;

-- Los medios se pueden listar solo si quien consulta puede ver el reporte.
drop policy if exists "Report media rows are public" on public.report_media;
create policy "Report media rows are public"
  on public.report_media for select to anon, authenticated using (public.report_is_visible(report_id));
drop policy if exists "Report evidence is public" on public.report_evidence;
create policy "Report evidence is public"
  on public.report_evidence for select to anon, authenticated using (public.report_is_visible(report_id));

-- No se aceptan interacciones ni recursos para reportes privados/rechazados.
create or replace function public.toggle_report_support(target_report uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid()); report_author uuid; report_status text;
begin
  if me is null then raise exception 'Inicia sesión para apoyar un reporte.' using errcode = '42501'; end if;
  select r.author_id, r.status into report_author, report_status from public.reports r where r.id = target_report;
  if report_author is null then raise exception 'El reporte no existe.' using errcode = 'P0002'; end if;
  delete from public.report_supports s where s.report_id = target_report and s.user_id = me;
  if found then return false; end if;
  if report_status not in ('en_proceso', 'resuelto') then raise exception 'Este reporte aún no está publicado.' using errcode = '42501'; end if;
  if report_author = me then raise exception 'No puedes apoyar tu propio reporte.' using errcode = '22023'; end if;
  if report_status in ('resuelto', 'rechazado') then raise exception 'Este reporte ya está cerrado.' using errcode = '22023'; end if;
  insert into public.report_supports (report_id, user_id) values (target_report, me);
  return true;
end;
$$;

create or replace function public.toggle_report_volunteer(target_report uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid()); report_status text;
begin
  if me is null then raise exception 'Inicia sesión para sumarte.' using errcode = '42501'; end if;
  select r.status into report_status from public.reports r where r.id = target_report;
  if report_status is null then raise exception 'El reporte no existe.' using errcode = 'P0002'; end if;
  delete from public.report_volunteers v where v.report_id = target_report and v.user_id = me;
  if found then return false; end if;
  if not public.has_any_role(array['volunteer', 'organization', 'administrator']) then
    raise exception 'Para sumarte necesitas ser voluntario. Activa el voluntariado desde tu perfil.' using errcode = '42501';
  end if;
  if report_status not in ('en_proceso', 'resuelto') then raise exception 'Este reporte aún no está publicado.' using errcode = '42501'; end if;
  if report_status in ('resuelto', 'rechazado') then raise exception 'Este reporte ya está cerrado.' using errcode = '22023'; end if;
  insert into public.report_volunteers (report_id, user_id) values (target_report, me);
  return true;
end;
$$;

create or replace function public.add_report_comment(target_report uuid, comment_body text, reply_to uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid()); clean text := btrim(coalesce(comment_body, ''));
  report_status text; parent_report uuid; parent_parent uuid; new_id uuid;
begin
  if me is null then raise exception 'Inicia sesión para comentar.' using errcode = '42501'; end if;
  if char_length(clean) < 1 or char_length(clean) > 1000 then raise exception 'El comentario debe tener entre 1 y 1000 caracteres.' using errcode = '22023'; end if;
  select r.status into report_status from public.reports r where r.id = target_report;
  if report_status is null then raise exception 'El reporte no existe.' using errcode = 'P0002'; end if;
  if report_status not in ('en_proceso', 'resuelto') then raise exception 'Este reporte aún no está publicado.' using errcode = '42501'; end if;
  if report_status = 'rechazado' then raise exception 'No se puede comentar un reporte rechazado.' using errcode = '22023'; end if;
  if reply_to is not null then
    select c.report_id, c.parent_id into parent_report, parent_parent from public.report_comments c where c.id = reply_to and c.deleted_at is null;
    if parent_report is distinct from target_report then raise exception 'El comentario al que respondes no existe.' using errcode = 'P0002'; end if;
    reply_to := coalesce(parent_parent, reply_to);
  end if;
  if (select count(*) from public.report_comments c where c.author_id = me and c.created_at > now() - interval '1 minute') >= 10 then
    raise exception 'Estás comentando muy rápido. Espera un momento.' using errcode = '22023';
  end if;
  insert into public.report_comments (report_id, author_id, parent_id, body) values (target_report, me, reply_to, clean) returning id into new_id;
  return new_id;
end;
$$;

-- Solo publicaciones aprobadas pueden enlazarse a jornadas o recibir solicitudes de insumos.
drop policy if exists "Event reports are public" on public.event_reports;
create policy "Event reports are public" on public.event_reports for select using (public.report_is_visible(report_id));
drop policy if exists "Organizers link reports" on public.event_reports;
create policy "Organizers link reports" on public.event_reports for insert to authenticated
  with check (
    exists (select 1 from public.community_events e where e.id = event_id and (e.organizer_id = (select auth.uid()) or public.is_admin()))
    and public.report_is_published(report_id)
  );
drop policy if exists "Organizations and institutions request resources" on public.resource_requests;
create policy "Organizations and institutions request resources" on public.resource_requests for insert to authenticated
  with check (
    requester_id = (select auth.uid())
    and public.has_any_role(array['organization', 'institution', 'administrator'])
    and public.report_is_published(report_id)
  );

-- Los cambios se difunden en tiempo real solo cuando el reporte se publica o se retira.
create or replace function public.broadcast_report_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    perform public.notify_report_change(old.id, 'deleted');
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.status in ('en_proceso', 'resuelto') then perform public.notify_report_change(new.id, 'created'); end if;
    return new;
  end if;
  if old.status not in ('en_proceso', 'resuelto') and new.status in ('en_proceso', 'resuelto') then
    perform public.notify_report_change(new.id, 'created');
  elsif old.status in ('en_proceso', 'resuelto') and new.status not in ('en_proceso', 'resuelto') then
    perform public.notify_report_change(new.id, 'deleted');
  elsif new.status in ('en_proceso', 'resuelto') then
    perform public.notify_report_change(new.id, 'updated');
  end if;
  return new;
end;
$$;

-- Las alertas geográficas también esperan a la aprobación, para no revelar reportes pendientes.
create or replace function public.notify_nearby_alerts()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  s record; distance double precision; notified uuid[] := '{}';
  report_cell_lat numeric := round(new.latitude::numeric, 1); report_cell_lon numeric := round(new.longitude::numeric, 1);
begin
  if new.status <> 'en_proceso' or old.status not in ('en_revision', 'reportado') then return null; end if;
  for s in
    select a.* from public.alert_subscriptions a join public.profiles p on p.id = a.user_id
    where a.active and a.user_id <> new.author_id and not p.is_blocked
      and a.cell_lat between report_cell_lat - 0.2 and report_cell_lat + 0.2
      and a.cell_lon between report_cell_lon - 0.2 and report_cell_lon + 0.2
      and (a.categories is null or new.category = any (a.categories))
    order by a.radius_m
  loop
    continue when s.user_id = any (notified);
    distance := public.geo_distance_m(public.decrypt_value(s.latitude_enc)::double precision, public.decrypt_value(s.longitude_enc)::double precision, new.latitude, new.longitude);
    if distance <= s.radius_m then
      notified := notified || s.user_id;
      perform public.notify_user(s.user_id, 'alerta', 'Nuevo reporte cerca de «' || s.label || '»',
        left(new.title, 120) || ' · a ' || case when distance < 1000 then round(distance)::text || ' m' else round((distance / 1000)::numeric, 1)::text || ' km' end,
        '/reporte/' || new.id);
    end if;
  end loop;
  return null;
end;
$$;
drop trigger if exists reports_notify_nearby_alerts on public.reports;
create trigger reports_notify_nearby_alerts after update of status on public.reports for each row execute function public.notify_nearby_alerts();

revoke all on function public.set_report_status(uuid, text, text) from public;
grant execute on function public.set_report_status(uuid, text, text) to authenticated;
revoke all on function public.toggle_report_support(uuid) from public;
grant execute on function public.toggle_report_support(uuid) to authenticated;
revoke all on function public.toggle_report_volunteer(uuid) from public;
grant execute on function public.toggle_report_volunteer(uuid) to authenticated;
revoke all on function public.add_report_comment(uuid, text, uuid) from public;
grant execute on function public.add_report_comment(uuid, text, uuid) to authenticated;



-- Actualiza la cola de consola: los reportes nuevos esperan aprobación del administrador.
create or replace function public.admin_dashboard()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  if not public.is_admin() then
    raise exception 'Solo un administrador puede ver el resumen.' using errcode = '42501';
  end if;

  with
  days as (
    select generate_series((now() at time zone 'America/Santo_Domingo')::date - 29, (now() at time zone 'America/Santo_Domingo')::date, interval '1 day')::date as d
  ),
  resolution as (
    select r.id, r.province,
      extract(epoch from ((select min(h.created_at) from public.report_status_history h where h.report_id = r.id and h.to_status = 'resuelto') - r.created_at)) / 3600 as hours
    from public.reports r where r.status = 'resuelto'
  ),
  institution_changes as (
    select h.changed_by, h.report_id, min(h.created_at) as first_at,
      min(h.created_at) filter (where h.to_status = 'resuelto') as resolved_at
    from public.report_status_history h
    where h.changed_by_role = 'institution' and h.changed_by is not null
    group by h.changed_by, h.report_id
  )
  select jsonb_build_object(
    'users', jsonb_build_object(
      'total', (select count(*) from public.profiles),
      'new_7d', (select count(*) from public.profiles where created_at >= now() - interval '7 days'),
      'new_30d', (select count(*) from public.profiles where created_at >= now() - interval '30 days'),
      'blocked', (select count(*) from public.profiles where is_blocked),
      'by_role', (select coalesce(jsonb_object_agg(role, n), '{}'::jsonb) from (select role, count(*) n from public.profiles group by role) x),
      'active_volunteers_30d', (
        select count(distinct x.user_id) from (
          select v.user_id from public.report_volunteers v where v.created_at >= now() - interval '30 days'
          union all
          select a.user_id from public.event_attendees a where a.checked_in_at >= now() - interval '30 days'
        ) x
      )
    ),
    'reports', jsonb_build_object(
      'total', (select count(*) from public.reports),
      'new_7d', (select count(*) from public.reports where created_at >= now() - interval '7 days'),
      'by_status', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.reports group by status) x),
      'by_category', (select coalesce(jsonb_agg(jsonb_build_object('category', category, 'n', n) order by n desc), '[]'::jsonb) from (select category, count(*) n from public.reports group by category) x),
      'top_provinces', (select coalesce(jsonb_agg(jsonb_build_object('province', province, 'n', n, 'resolved', resolved) order by n desc), '[]'::jsonb)
        from (select coalesce(province, 'Sin provincia') province, count(*) n, count(*) filter (where status = 'resuelto') resolved
              from public.reports group by 1 order by 2 desc limit 8) x),
      'daily', (select jsonb_agg(jsonb_build_object(
          'day', days.d,
          'created', (select count(*) from public.reports r where (r.created_at at time zone 'America/Santo_Domingo')::date = days.d),
          'resolved', (select count(*) from public.report_status_history h where h.to_status = 'resuelto' and (h.created_at at time zone 'America/Santo_Domingo')::date = days.d)
        ) order by days.d) from days),
      'avg_resolution_hours', (select round(avg(hours)::numeric, 1) from resolution where hours is not null),
      'median_resolution_hours', (select round((percentile_cont(0.5) within group (order by hours))::numeric, 1) from resolution where hours is not null),
      'anonymous_share', (select round(100.0 * count(*) filter (where is_anonymous) / greatest(count(*), 1)) from public.reports)
    ),
    'queues', jsonb_build_object(
      'verifications', (select count(*) from public.verification_requests where status = 'pending'),
      'flags', (select count(distinct (target_type, target_id)) from public.content_flags where status = 'pendiente'),
      'pending_approval', (select count(*) from public.reports r where r.status in ('en_revision', 'reportado')),
      'stale_reports', (select count(*) from public.reports r where r.status in ('en_revision', 'reportado') and r.created_at < now() - interval '7 days'),
      'unassigned', (select count(*) from public.reports r where r.assigned_institution_id is null and r.status in ('reportado', 'en_revision', 'en_proceso')),
      'duplicates', (select count(*) from public.reports r where r.possible_duplicate_of is not null and r.duplicate_review is null and r.status in ('reportado', 'en_revision', 'en_proceso')),
      'suspicious_media', (select count(distinct mf.report_id) from public.media_flags mf join public.reports r on r.id = mf.report_id where r.status in ('reportado', 'en_revision', 'en_proceso'))
    ),
    'community', jsonb_build_object(
      'comments_7d', (select count(*) from public.report_comments where created_at >= now() - interval '7 days' and deleted_at is null),
      'supports_7d', (select count(*) from public.report_supports where created_at >= now() - interval '7 days'),
      'events_upcoming', (select count(*) from public.community_events where status = 'programado' and ends_at >= now()),
      'attendances_30d', (select count(*) from public.event_attendees where checked_in_at >= now() - interval '30 days')
    ),
    'sla', (select coalesce(jsonb_agg(row_to_json(x) order by x.reports desc), '[]'::jsonb) from (
      select
        coalesce(nullif(p.full_name, ''), 'Institución') as institution,
        p.province,
        count(*)::integer as reports,
        count(ic.resolved_at)::integer as resolved,
        round(avg(extract(epoch from (ic.first_at - r.created_at)) / 3600)::numeric, 1) as first_response_hours,
        round(avg(extract(epoch from (ic.resolved_at - r.created_at)) / 3600)::numeric, 1) as resolution_hours
      from institution_changes ic
      join public.reports r on r.id = ic.report_id
      join public.profiles p on p.id = ic.changed_by
      group by p.id, p.full_name, p.province
      order by count(*) desc
      limit 10
    ) x),
    'recent_audit', (select coalesce(jsonb_agg(row_to_json(a) order by a.created_at desc), '[]'::jsonb) from (
      select coalesce(actor_name, 'Administrador') actor_name, action, target_type, target_label, details, created_at
      from public.admin_audit_log order by created_at desc limit 8
    ) a)
  ) into result;
  return result;
end;
$$;

