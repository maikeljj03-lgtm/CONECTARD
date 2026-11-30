-- RF-34: suscripciones Web Push por persona/dispositivo.
create table if not exists public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions(user_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant select, insert, update, delete on public.push_subscriptions to authenticated;
drop policy if exists push_subscriptions_owner on public.push_subscriptions;
create policy push_subscriptions_owner on public.push_subscriptions
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Configura Vault con los nombres conectard_push_url (URL completa de la Edge Function)
-- y conectard_push_secret (el mismo valor de PUSH_WEBHOOK_SECRET) en el SQL Editor.
create extension if not exists pg_net with schema extensions;
create or replace function public.notify_push_webhook()
returns trigger language plpgsql security definer set search_path = '' as $$
declare endpoint text; secret text;
begin
  select decrypted_secret into endpoint from vault.decrypted_secrets where name = 'conectard_push_url' limit 1;
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'conectard_push_secret' limit 1;
  if endpoint is not null and secret is not null then
    perform net.http_post(
      url := endpoint,
      body := jsonb_build_object('record', jsonb_build_object('id', new.id, 'user_id', new.user_id, 'title', new.title, 'body', new.body, 'link', new.link)),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', secret)
    );
  end if;
  return new;
end;
$$;
drop trigger if exists notifications_web_push on public.notifications;
create trigger notifications_web_push after insert on public.notifications
for each row execute function public.notify_push_webhook();
