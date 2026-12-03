-- A new submitted bid notifies only the verified owner of that task. No historical backfill.
begin;
set local lock_timeout = '5s';

alter table review_mail_private.outbox drop constraint if exists outbox_kind_check;
alter table review_mail_private.outbox add constraint outbox_kind_check check (kind in ('task','job','bid'));
create unique index if not exists review_mail_bid_once on review_mail_private.outbox (record_id,recipient) where kind='bid';

create or replace function review_mail_private.enqueue_bid()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into review_mail_private.outbox (kind,record_id,recipient)
  select 'bid',new.id,t.owner_id
  from public.tasks t
  join public.profiles p on p.id=t.owner_id
  join auth.users u on u.id=p.id
  where t.id=new.task_id and t.status='open' and t.owner_id<>new.provider_id
    and not p.banned and u.email_confirmed_at is not null and nullif(u.email,'') is not null
    and (u.banned_until is null or u.banned_until<=now())
  on conflict (record_id,recipient) where kind='bid' do nothing;
  return new;
end;
$$;
revoke all on function review_mail_private.enqueue_bid() from public, anon, authenticated;

drop trigger if exists review_mail_enqueue_bid on public.bids;
create trigger review_mail_enqueue_bid after insert on public.bids
for each row when (new.status='submitted') execute function review_mail_private.enqueue_bid();

-- Keep the existing claim/finish contract. One batch per recipient can carry either or both notice types.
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
      where u.id=o.recipient and (o.kind='bid' or p.is_admin) and not p.banned and u.email_confirmed_at is not null
        and nullif(u.email,'') is not null and (u.banned_until is null or u.banned_until<=now())
    ) or not (case o.kind
      when 'task' then exists(select 1 from public.tasks t where t.id=o.record_id and t.status='pending')
      when 'job' then exists(select 1 from public.job_posts j where j.id=o.record_id and j.status='pending')
      when 'bid' then exists(
        select 1 from public.bids b join public.tasks t on t.id=b.task_id
        where b.id=o.record_id and b.status in ('submitted','accepted')
          and t.owner_id=o.recipient and t.owner_id<>b.provider_id
          and t.status not in ('cancelled','pending','rejected')
      )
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
    ), bid_tasks as (
      select l.recipient,b.task_id,count(*) as quotes
      from leased l join public.bids b on l.kind='bid' and b.id=l.record_id
      join public.tasks t on t.id=b.task_id and t.owner_id=l.recipient
      group by l.recipient,b.task_id
    ), bids_by_recipient as (
      select recipient,jsonb_agg(jsonb_build_object('id',task_id,'quotes',quotes) order by task_id) as bid_tasks
      from bid_tasks group by recipient
    ), grouped as (
      select l.recipient,u.email,count(distinct l.record_id) filter(where l.kind='task') as tasks,
        count(distinct l.record_id) filter(where l.kind='job') as jobs, min(l.id)::text as first_event
      from leased l join auth.users u on u.id=l.recipient group by l.recipient,u.email
    )
  select jsonb_build_object('token',token,'batches',coalesce(jsonb_agg(
    to_jsonb(g) || jsonb_build_object('bid_tasks',coalesce(b.bid_tasks,'[]'::jsonb))
  ),'[]'::jsonb)) into result
  from grouped g left join bids_by_recipient b on b.recipient=g.recipient;
  return result;
end;
$$;

revoke all on function public.review_mail_claim() from public, anon, authenticated;
grant execute on function public.review_mail_claim() to service_role;
commit;
