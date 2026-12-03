-- Apply after 2026-12-03-review-mail.sql.
begin;
set local lock_timeout = '5s';
create table if not exists review_mail_private.dispatch_nonce (
  nonce uuid primary key,
  accepted_at timestamptz not null default now()
);

create or replace function public.review_mail_accept_dispatch(p_nonce uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare accepted boolean;
begin
  delete from review_mail_private.dispatch_nonce where accepted_at < now()-interval '10 minutes';
  insert into review_mail_private.dispatch_nonce(nonce) values (p_nonce)
  on conflict (nonce) do nothing returning true into accepted;
  return coalesce(accepted, false);
end;
$$;

revoke all on function public.review_mail_accept_dispatch(uuid) from public, anon, authenticated;
grant execute on function public.review_mail_accept_dispatch(uuid) to service_role;
commit;
