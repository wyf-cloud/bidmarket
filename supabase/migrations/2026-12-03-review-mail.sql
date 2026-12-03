begin;
set local lock_timeout = '5s';

create schema if not exists review_mail_private;
revoke all on schema review_mail_private from public, anon, authenticated;
create table if not exists review_mail_private.outbox (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('task','job')),
  record_id uuid not null,
  recipient uuid not null references auth.users(id) on delete cascade,
  state text not null default 'queued' check (state in ('queued','sent','skipped','failed')),
  queued_at timestamptz not null default now(),
  next_at timestamptz not null default now(),
  lease_until timestamptz,
  lease_token uuid,
  attempts int not null default 0,
  finished_at timestamptz
);
create index if not exists review_mail_ready on review_mail_private.outbox (next_at, id) where state = 'queued';
create index if not exists review_mail_recipient on review_mail_private.outbox (recipient);
create index if not exists review_mail_finished on review_mail_private.outbox (finished_at) where finished_at is not null;
create table if not exists review_mail_private.setup_lock (
  singleton boolean primary key check (singleton),
  allowed_after timestamptz not null
);

create or replace function review_mail_private.enqueue()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'pending' then return new; end if;
  if tg_op = 'UPDATE' then
    if old.status is not distinct from new.status then return new; end if;
  end if;
  insert into review_mail_private.outbox (kind, record_id, recipient)
  select tg_argv[0], new.id, u.id
  from public.profiles p join auth.users u on u.id = p.id
  where p.is_admin and not p.banned and u.email_confirmed_at is not null
    and nullif(u.email,'') is not null and (u.banned_until is null or u.banned_until <= now());
  return new;
end;
$$;
revoke all on function review_mail_private.enqueue() from public, anon, authenticated;

drop trigger if exists review_mail_enqueue_task on public.tasks;
create trigger review_mail_enqueue_task after insert or update on public.tasks
for each row execute function review_mail_private.enqueue('task');
drop trigger if exists review_mail_enqueue_job on public.job_posts;
create trigger review_mail_enqueue_job after insert or update on public.job_posts
for each row execute function review_mail_private.enqueue('job');

-- Server-only RPCs. SMTP credentials are encrypted in Vault, never returned to the browser.
create or replace function public.review_mail_settings()
returns jsonb language sql stable security definer set search_path = '' as $$
  select decrypted_secret::jsonb from vault.decrypted_secrets where name = 'bidmarket_review_mail_smtp';
$$;

create or replace function public.review_mail_reserve_setup()
returns boolean language sql security definer set search_path = '' as $$
  with reserved as (
    insert into review_mail_private.setup_lock as s (singleton,allowed_after) values (true,now()+interval '30 seconds')
    on conflict (singleton) do update set allowed_after=excluded.allowed_after where s.allowed_after<=now()
    returning singleton
  ) select exists(select 1 from reserved);
$$;

create or replace function public.review_mail_save_settings(p_settings jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare existing uuid;
begin
  perform pg_advisory_xact_lock(207126599, 1);
  select id into existing from vault.secrets where name = 'bidmarket_review_mail_smtp';
  if existing is null then
    perform vault.create_secret(p_settings::text, 'bidmarket_review_mail_smtp', 'Bidmarket review notification SMTP');
  else
    perform vault.update_secret(existing, p_settings::text);
  end if;
end;
$$;

create or replace function public.review_mail_claim()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  token uuid := gen_random_uuid();
  result jsonb;
begin
  delete from review_mail_private.outbox where finished_at < now()-interval '30 days';
  update review_mail_private.outbox o set state=case when attempts>=8 then 'failed' else 'skipped' end,
    finished_at=now(),lease_token=null,lease_until=null
  where o.state='queued' and (o.lease_until is null or o.lease_until <= now()) and (
    o.attempts>=8 or not exists (
      select 1 from public.profiles p join auth.users u on u.id=p.id
      where u.id=o.recipient and p.is_admin and not p.banned and u.email_confirmed_at is not null
        and nullif(u.email,'') is not null and (u.banned_until is null or u.banned_until<=now())
    ) or not (case o.kind
      when 'task' then exists(select 1 from public.tasks t where t.id=o.record_id and t.status='pending')
      when 'job' then exists(select 1 from public.job_posts j where j.id=o.record_id and j.status='pending')
    end)
  );
  with ready as (
      select o.id from review_mail_private.outbox o where o.state='queued' and o.next_at<=now()
        and (o.lease_until is null or o.lease_until<=now())
      order by o.next_at,o.id limit 50 for update skip locked
    ), leased as (
      update review_mail_private.outbox o set lease_token=token,lease_until=now()+interval '5 minutes',attempts=attempts+1
      from ready where ready.id=o.id
      returning o.id,o.recipient,o.kind,o.record_id
    ), grouped as (
      select l.recipient,u.email,count(distinct l.record_id) filter(where l.kind='task') as tasks,
        count(distinct l.record_id) filter(where l.kind='job') as jobs, min(l.id)::text as first_event
      from leased l join auth.users u on u.id=l.recipient group by l.recipient,u.email
    )
  select jsonb_build_object('token',token,'batches',coalesce(jsonb_agg(to_jsonb(grouped)),'[]'::jsonb))
  into result from grouped;
  return result;
end;
$$;

create or replace function public.review_mail_finish(p_token uuid, p_recipient uuid, p_sent boolean)
returns boolean language sql security definer set search_path = '' as $$
  with settled as (
    update review_mail_private.outbox
      set state=case when p_sent then 'sent' when attempts>=8 then 'failed' else 'queued' end,
        finished_at=case when p_sent or attempts>=8 then now() else null end,
        next_at=now()+make_interval(mins=>least(60,1 << greatest(attempts-1,0))),
        lease_token=null,lease_until=null
      where state='queued' and lease_token=p_token and recipient=p_recipient
      returning id
  ) select exists(select 1 from settled);
$$;

revoke all on function public.review_mail_settings(), public.review_mail_reserve_setup(),
  public.review_mail_save_settings(jsonb), public.review_mail_claim(), public.review_mail_finish(uuid, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.review_mail_settings(), public.review_mail_reserve_setup(),
  public.review_mail_save_settings(jsonb), public.review_mail_claim(), public.review_mail_finish(uuid, uuid, boolean)
  to service_role;
commit;
