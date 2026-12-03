-- Enable minute-by-minute dispatch after deploying review-mail and storing the
-- dedicated secret in Edge Functions and Vault. Do not put secret values here.
begin;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- Do not send the shared key through pg_net's HTTP queue. Sign each call
-- with a short-lived, single-use nonce instead.
create extension if not exists pgcrypto with schema extensions;

create or replace function review_mail_private.dispatch()
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  config jsonb;
  epoch text := floor(extract(epoch from clock_timestamp()))::bigint::text;
  nonce text := gen_random_uuid()::text;
  signature text;
begin
  select decrypted_secret::jsonb into strict config from vault.decrypted_secrets
    where name='bidmarket_review_mail_dispatch';
  if coalesce(config->>'url','') !~ '^https://[a-z0-9]{20}\.supabase\.co/functions/v1/review-mail$'
    or coalesce(config->>'key','') !~ '^[A-Za-z0-9_-]{43,128}$' then
    raise exception 'Invalid review mail dispatch configuration';
  end if;
  signature := encode(extensions.hmac('bidmarket-review-mail:v1:'||epoch||':'||nonce,config->>'key','sha256'),'hex');
  return net.http_post(url:=config->>'url',
    headers:=jsonb_build_object('Content-Type','application/json','x-bidmarket-dispatch',signature,
      'x-bidmarket-dispatch-time',epoch,'x-bidmarket-dispatch-id',nonce),
    body:='{}'::jsonb,timeout_milliseconds:=55000);
end;
$$;
revoke all on function review_mail_private.dispatch() from public, anon, authenticated, service_role;

select cron.schedule('bidmarket-review-mail', '* * * * *', 'select review_mail_private.dispatch();');
commit;
