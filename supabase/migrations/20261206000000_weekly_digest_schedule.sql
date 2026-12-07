-- =====================================================================
-- RF-35: programar el resumen semanal (cada lunes, 9:00 a. m. hora de RD = 13:00 UTC)
-- =====================================================================
-- La tarea programada (pg_cron) llama a la función weekly-digest con un secreto que vive en Vault.
-- Nada secreto queda escrito en este archivo:
--   - "digest_cron_secret": se crea solo, al azar, la primera vez.
--   - "conectard_project_url": la dirección del proyecto. La guarda la propia función la primera
--     vez que un administrador envía un resumen de prueba desde la consola. También se puede
--     guardar a mano: select vault.create_secret('https://<proyecto>.supabase.co', 'conectard_project_url');
-- Es seguro ejecutarla varias veces.

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'vault')
     and not exists (select 1 from vault.secrets where name = 'digest_cron_secret') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'digest_cron_secret',
      'Secreto con el que la tarea programada llama al resumen semanal (RF-35).'
    );
  end if;
end;
$$;

-- ¿El secreto que llegó a la función es el de la tarea programada? (solo para la función, con service_role)
create or replace function public.digest_secret_matches(secret text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  expected text;
begin
  select s.decrypted_secret into expected from vault.decrypted_secrets s where s.name = 'digest_cron_secret' limit 1;
  return expected is not null and secret is not null and char_length(secret) >= 32 and secret = expected;
end;
$$;

-- La función guarda aquí la dirección del proyecto para que la tarea sepa a quién llamar.
create or replace function public.remember_project_url(url text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  current_id uuid;
begin
  if url is null or url !~ '^https://[a-z0-9-]+\.supabase\.(co|in|net)$' then
    raise exception 'Dirección de proyecto no válida.' using errcode = '22023';
  end if;
  select s.id into current_id from vault.secrets s where s.name = 'conectard_project_url' limit 1;
  if current_id is null then
    perform vault.create_secret(url, 'conectard_project_url', 'Dirección del proyecto para el resumen semanal (RF-35).');
  else
    perform vault.update_secret(current_id, url);
  end if;
end;
$$;

-- Lo que ejecuta la tarea programada: llama a la función con el secreto (pg_net, sin esperar respuesta).
create or replace function public.run_weekly_digest()
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  base_url text;
  secret text;
  request_id bigint;
begin
  select s.decrypted_secret into base_url from vault.decrypted_secrets s where s.name = 'conectard_project_url' limit 1;
  select s.decrypted_secret into secret from vault.decrypted_secrets s where s.name = 'digest_cron_secret' limit 1;
  if base_url is null or secret is null then
    raise notice 'Resumen semanal sin programar: falta conectard_project_url o digest_cron_secret en Vault.';
    return null;
  end if;
  execute 'select net.http_post(url := $1, headers := $2, body := $3, timeout_milliseconds := 300000)'
    into request_id
    using base_url || '/functions/v1/weekly-digest',
          jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', secret),
          '{}'::jsonb;
  return request_id;
end;
$$;

revoke execute on function public.digest_secret_matches(text) from public, anon, authenticated;
revoke execute on function public.remember_project_url(text) from public, anon, authenticated;
revoke execute on function public.run_weekly_digest() from public, anon, authenticated;
grant execute on function public.digest_secret_matches(text) to service_role;
grant execute on function public.remember_project_url(text) to service_role;

-- pg_cron y pg_net vienen en Supabase; en otros Postgres (pruebas locales) esta parte se omite.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net;
    create extension if not exists pg_cron;
    -- cron.schedule con el mismo nombre reemplaza la programación anterior.
    perform cron.schedule('conectard-weekly-digest', '0 13 * * 1', 'select public.run_weekly_digest()');
  else
    raise notice 'pg_cron o pg_net no están disponibles: el resumen semanal no quedó programado.';
  end if;
end;
$$;
