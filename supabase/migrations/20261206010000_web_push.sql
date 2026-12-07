-- =====================================================================
-- RF-34: avisos con la app cerrada (Web Push)
-- =====================================================================
-- Cada dispositivo que activa "Avisos en este dispositivo" guarda aquí su suscripción (la guarda
-- la función send-push, que la valida). Cuando se crea una notificación, un disparador le pide a
-- send-push que la envíe a los dispositivos de esa persona (pg_net, sin frenar la operación).
-- Nada secreto queda en este archivo: "push_trigger_secret" se crea al azar en Vault y la dirección
-- del proyecto ("conectard_project_url") la guarda la propia función la primera vez que alguien se suscribe.
-- Es seguro ejecutarla varias veces.

-- Si la tabla ya existía con la forma de la versión anterior (20261126), se adapta a esta.
do $$
begin
  if to_regclass('public.push_subscriptions') is not null then
    alter table public.push_subscriptions add column if not exists id bigint generated always as identity;
    alter table public.push_subscriptions add column if not exists user_agent text;
    alter table public.push_subscriptions add column if not exists last_success_at timestamptz;
    alter table public.push_subscriptions add column if not exists failures integer not null default 0;
    drop policy if exists push_subscriptions_owner on public.push_subscriptions;
  end if;
end;
$$;
-- El disparador y la política de la versión anterior se quitan (evita avisos dobles y escritura directa desde la app).
drop trigger if exists notifications_web_push on public.notifications;
drop function if exists public.notify_push_webhook();

create table if not exists public.push_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{86,88}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{21,24}$'),
  user_agent text check (user_agent is null or char_length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  last_success_at timestamptz,
  failures integer not null default 0 check (failures >= 0)
);

create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id, created_at desc);
create unique index if not exists push_subscriptions_id_key on public.push_subscriptions (id);

alter table public.push_subscriptions enable row level security;

-- Cada persona ve y borra solo sus dispositivos. Guardar o cambiar lo hace la función (service_role).
drop policy if exists "push: ver las mías" on public.push_subscriptions;
create policy "push: ver las mías" on public.push_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "push: borrar las mías" on public.push_subscriptions;
create policy "push: borrar las mías" on public.push_subscriptions
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.push_subscriptions from anon, authenticated;
grant select (id, user_id, endpoint, user_agent, created_at, last_success_at), delete on public.push_subscriptions to authenticated;

-- Secreto con el que el disparador llama a la función.
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'vault')
     and not exists (select 1 from vault.secrets where name = 'push_trigger_secret') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'push_trigger_secret',
      'Secreto con el que la base de datos pide enviar avisos con la app cerrada (RF-34).'
    );
  end if;
end;
$$;

create or replace function public.push_secret_matches(secret text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  expected text;
begin
  select s.decrypted_secret into expected from vault.decrypted_secrets s where s.name = 'push_trigger_secret' limit 1;
  return expected is not null and secret is not null and char_length(secret) >= 32 and secret = expected;
end;
$$;

-- Al crear una notificación: si la persona tiene dispositivos suscritos, se pide el envío.
-- Nunca hace fallar la notificación (si algo falla, la notificación igual queda en la app).
create or replace function public.queue_push_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  base_url text;
  secret text;
begin
  if not exists (select 1 from public.push_subscriptions s where s.user_id = new.user_id) then
    return new;
  end if;
  select s.decrypted_secret into base_url from vault.decrypted_secrets s where s.name = 'conectard_project_url' limit 1;
  select s.decrypted_secret into secret from vault.decrypted_secrets s where s.name = 'push_trigger_secret' limit 1;
  if base_url is null or secret is null then
    return new;
  end if;
  begin
    execute 'select net.http_post(url := $1, headers := $2, body := $3, timeout_milliseconds := 15000)'
      using base_url || '/functions/v1/send-push',
            jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', secret),
            jsonb_build_object('notification_id', new.id);
  exception when others then
    raise warning 'No se pudo pedir el aviso push de la notificación %: %', new.id, sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists notifications_push on public.notifications;
create trigger notifications_push
  after insert on public.notifications
  for each row execute function public.queue_push_notification();

revoke execute on function public.push_secret_matches(text) from public, anon, authenticated;
revoke execute on function public.queue_push_notification() from public, anon, authenticated;
grant execute on function public.push_secret_matches(text) to service_role;
grant all on public.push_subscriptions to service_role;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
  end if;
end;
$$;
