-- Run manually during a maintenance window. This file is intentionally NOT a migration.
-- First freeze signups, take a restorable backup and run this script as-is for counts.
-- To perform the reset, fill all three operator values and replace the last ROLLBACK with COMMIT.
begin;
set local lock_timeout = '10s';

create temp table account_reset_operator (
  cutoff timestamptz not null,
  expected_users bigint,
  allow_business_data_loss boolean not null
) on commit drop;
insert into account_reset_operator values (
  transaction_timestamp(), -- replace with the previously reviewed fixed UTC cutoff
  null,                    -- exact count from the preview; NULL means preview only
  false                    -- true only after explicit approval of cascading business record deletion
);

lock table auth.users in share row exclusive mode;
lock table storage.objects in share row exclusive mode;
-- Freeze writes to account-linked rows for the preview, guard and delete to see the same data.
lock table public.profiles, public.profile_contacts, public.tasks, public.bids,
  public.messages, public.reviews, public.files, public.notifications, public.reports,
  public.game_scores, public.job_posts, public.resumes, public.job_applications,
  public.application_messages, public.application_notes in share row exclusive mode;

create temp table account_reset_users on commit drop as
select u.id from auth.users u cross join pg_temp.account_reset_operator o where u.created_at < o.cutoff;
create unique index on account_reset_users (id);

create temp view account_reset_impact as
with target_tasks as (select id from public.tasks where owner_id in (select id from pg_temp.account_reset_users)),
     target_jobs as (select id from public.job_posts where employer_id in (select id from pg_temp.account_reset_users)),
     target_applications as (
       select id from public.job_applications where job_id in (select id from target_jobs)
         or employer_id in (select id from pg_temp.account_reset_users) or applicant_id in (select id from pg_temp.account_reset_users)
     )
select 'auth_users' as item, count(*) as total from pg_temp.account_reset_users
union all select 'admins', count(*) from public.profiles where is_admin and id in (select id from pg_temp.account_reset_users)
union all select 'profiles', count(*) from public.profiles where id in (select id from pg_temp.account_reset_users)
union all select 'profile_contacts', count(*) from public.profile_contacts where user_id in (select id from pg_temp.account_reset_users)
union all select 'tasks', count(*) from target_tasks
union all select 'bids', count(*) from public.bids where task_id in (select id from target_tasks) or provider_id in (select id from pg_temp.account_reset_users)
union all select 'messages', count(*) from public.messages where task_id in (select id from target_tasks) or sender_id in (select id from pg_temp.account_reset_users)
union all select 'reviews', count(*) from public.reviews where task_id in (select id from target_tasks) or from_id in (select id from pg_temp.account_reset_users) or to_id in (select id from pg_temp.account_reset_users)
union all select 'files', count(*) from public.files where task_id in (select id from target_tasks) or uploader_id in (select id from pg_temp.account_reset_users)
union all select 'notifications', count(*) from public.notifications where user_id in (select id from pg_temp.account_reset_users)
union all select 'reports', count(*) from public.reports where reporter_id in (select id from pg_temp.account_reset_users)
union all select 'game_scores', count(*) from public.game_scores where user_id in (select id from pg_temp.account_reset_users)
union all select 'job_posts', count(*) from target_jobs
union all select 'resumes', count(*) from public.resumes where user_id in (select id from pg_temp.account_reset_users)
union all select 'job_applications', count(*) from target_applications
union all select 'application_messages', count(*) from public.application_messages where application_id in (select id from target_applications) or sender_id in (select id from pg_temp.account_reset_users)
union all select 'application_notes', count(*) from public.application_notes where application_id in (select id from target_applications) or employer_id in (select id from pg_temp.account_reset_users)
union all select 'notifications_with_removed_link', count(*) from public.notifications n
  where n.user_id not in (select id from pg_temp.account_reset_users)
    and (n.task_id in (select id from target_tasks) or n.job_id in (select id from target_jobs) or n.application_id in (select id from target_applications))
union all select 'storage_objects', count(*) from storage.objects o
  where coalesce(to_jsonb(o)->>'owner_id', to_jsonb(o)->>'owner') in (select id::text from pg_temp.account_reset_users)
    or (o.bucket_id = 'attachments' and exists (select 1 from public.files f where f.path = o.name
      and (f.task_id in (select id from target_tasks) or f.uploader_id in (select id from pg_temp.account_reset_users))));

select o.cutoff, i.item, i.total from pg_temp.account_reset_operator o cross join pg_temp.account_reset_impact i order by i.item;

do $$
declare settings record; deleted bigint;
begin
  select * into strict settings from pg_temp.account_reset_operator;
  if settings.expected_users is null then
    raise notice 'PREVIEW ONLY: no data deleted.';
    return;
  end if;
  if settings.cutoff >= transaction_timestamp() or settings.expected_users < 1
     or (select total from pg_temp.account_reset_impact where item = 'auth_users') <> settings.expected_users then
    raise exception 'Cutoff or expected user count does not match the reviewed inventory. Run another preview.';
  end if;
  if exists (select 1 from pg_temp.account_reset_impact where item = 'storage_objects' and total > 0) then
    raise exception 'Linked objects exist. Back up and handle them via the Storage API, then preview again.';
  end if;
  if not settings.allow_business_data_loss and exists (
    select 1 from pg_temp.account_reset_impact where total > 0 and item not in ('auth_users', 'profiles', 'admins', 'profile_contacts', 'storage_objects')
  ) then
    raise exception 'Linked business records exist. Stop and confirm the impact before proceeding.';
  end if;
  delete from auth.users u using pg_temp.account_reset_users t where u.id = t.id;
  get diagnostics deleted = row_count;
  if deleted <> settings.expected_users or exists (select 1 from auth.users where created_at < settings.cutoff)
    or exists (select 1 from public.profiles p join pg_temp.account_reset_users t on t.id = p.id) then
    raise exception 'Unexpected reset result; transaction rolled back.';
  end if;
  raise notice 'Deleted % old accounts and their cascading data in this transaction.', deleted;
end $$;

rollback;
