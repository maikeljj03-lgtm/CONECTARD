-- Volunteering is self-selected; only organizations and institutions require review.
alter table public.profiles
  add column if not exists oauth_role_pending boolean not null default false;

-- Carry forward historic volunteer requests as immediately active accounts.
update public.profiles
set role = 'volunteer', verification_status = 'not_required',
    role_review_notes = null, role_reviewed_at = null, role_reviewed_by = null
where requested_role = 'volunteer' and role = 'citizen';

update public.profiles
set verification_status = 'not_required', role_review_notes = null,
    role_reviewed_at = null, role_reviewed_by = null
where requested_role = 'volunteer' and role = 'volunteer';

-- Email signups get a volunteer role immediately. Organization/institution role
-- requests remain citizens until the existing document review approves them.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested text;
  initial_role text;
  verification text;
  is_new_google_profile boolean;
begin
  requested := coalesce(new.raw_user_meta_data ->> 'requested_role', 'citizen');
  if requested not in ('citizen', 'volunteer', 'organization', 'institution') then requested := 'citizen'; end if;
  initial_role := case when requested = 'volunteer' then 'volunteer' else 'citizen' end;
  verification := case when requested in ('organization', 'institution') then 'pending' else 'not_required' end;
  is_new_google_profile := coalesce(new.raw_app_meta_data ->> 'provider' = 'google', false);

  insert into public.profiles (id, full_name, role, requested_role, verification_status, oauth_role_pending)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''), initial_role,
    requested, verification, is_new_google_profile)
  on conflict (id) do nothing;
  return new;
end;
$$;
revoke all on function public.handle_new_user() from public;

-- Consume the pre-OAuth role only for a profile created by the Google callback.
create or replace function public.choose_google_signup_role(target_role text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare selected_role text;
begin
  if (select auth.uid()) is null then
    raise exception 'Inicia sesión para continuar.' using errcode = '42501';
  end if;
  if target_role is null or target_role not in ('citizen', 'volunteer', 'organization', 'institution') then
    raise exception 'El tipo de cuenta no es válido.' using errcode = '22023';
  end if;
  if public.current_user_blocked() then
    raise exception 'La cuenta está bloqueada.' using errcode = '42501';
  end if;

  update public.profiles
  set requested_role = target_role,
      role = case when target_role = 'volunteer' then 'volunteer' else 'citizen' end,
      verification_status = case when target_role in ('organization', 'institution') then 'pending' else 'not_required' end,
      oauth_role_pending = false,
      role_review_notes = null, role_reviewed_at = null, role_reviewed_by = null
  where id = (select auth.uid()) and oauth_role_pending
  returning requested_role into selected_role;
  return selected_role;
end;
$$;
revoke all on function public.choose_google_signup_role(text) from public, anon;
grant execute on function public.choose_google_signup_role(text) to authenticated;

-- Activate volunteer status immediately, with no verification or review queue.
create or replace function public.activate_volunteer_role()
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare result public.profiles;
begin
  if (select auth.uid()) is null then
    raise exception 'Inicia sesión para continuar.' using errcode = '42501';
  end if;
  if public.current_user_blocked() then
    raise exception 'La cuenta está bloqueada.' using errcode = '42501';
  end if;
  update public.profiles
  set role = 'volunteer', requested_role = 'volunteer', verification_status = 'not_required',
      role_review_notes = null, role_reviewed_at = null, role_reviewed_by = null
  where id = (select auth.uid()) and role = 'citizen'
  returning * into result;
  if result.id is null then
    raise exception 'Solo una cuenta de ciudadano puede activar el voluntariado.' using errcode = '22023';
  end if;
  return result;
end;
$$;
revoke all on function public.activate_volunteer_role() from public, anon;
grant execute on function public.activate_volunteer_role() to authenticated;

revoke all on function public.request_volunteer_role() from public, anon, authenticated;
drop function public.request_volunteer_role();
revoke all on function public.review_volunteer_request(uuid, boolean, text) from public, anon, authenticated;
drop function public.review_volunteer_request(uuid, boolean, text);

-- Keep account-role notifications and remove the volunteer rejection path.
create or replace function public.notify_role_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role <> old.role
     and not (new.role in ('organization', 'institution') and new.verification_status = 'approved' and old.verification_status = 'pending') then
    perform public.notify_user(new.id, 'rol',
      'Tu cuenta ahora es: ' || case new.role
        when 'citizen' then 'Ciudadano' when 'volunteer' then 'Voluntario' when 'organization' then 'Organización / ONG'
        when 'institution' then 'Institución pública' when 'administrator' then 'Administrador' else new.role end,
      new.role_review_notes, '/perfil');
  end if;
  return null;
end;
$$;

create or replace function public.audit_profile_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() or new.id = (select auth.uid()) then return null; end if;
  if new.role <> old.role then
    perform public.log_admin_action('cambiar_rol', 'usuario', new.id, new.full_name,
      jsonb_build_object('de', old.role, 'a', new.role, 'nota', new.role_review_notes));
  end if;
  if new.is_blocked <> old.is_blocked then
    perform public.log_admin_action(case when new.is_blocked then 'bloquear' else 'desbloquear' end, 'usuario', new.id, new.full_name,
      jsonb_build_object('motivo', new.blocked_reason));
  end if;
  return null;
end;
$$;


-- Replace the dashboard RPC without a volunteer verification queue.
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
      'stale_reports', (select count(*) from public.reports r where r.status = 'reportado' and r.created_at < now() - interval '7 days'),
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

