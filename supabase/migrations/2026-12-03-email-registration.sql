-- Run after schema.sql and the recruitment migration. Does not delete existing users.
begin;

-- A password submitted before mailbox ownership was established must never survive confirmation.
-- This also covers clients calling GoTrue directly instead of using the site's registration page.
create or replace function public.clear_pending_email_password()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null
    and new.email is not null and coalesce(new.raw_app_meta_data ->> 'provider', '') = 'email' then
    new.encrypted_password := null;
  end if;
  return new;
end;
$$;
revoke all on function public.clear_pending_email_password() from public, anon, authenticated;
drop trigger if exists clear_pending_email_password on auth.users;
create trigger clear_pending_email_password before update of email_confirmed_at on auth.users
  for each row execute function public.clear_pending_email_password();

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- GoTrue can stage an auth.users row before verification. Do not expose it as a site user.
  if new.email_confirmed_at is not null and new.email is not null
    and (new.confirmation_sent_at is not null or new.recovery_sent_at is not null)
    and coalesce(new.raw_app_meta_data ->> 'provider', '') = 'email' then
    insert into public.profiles (id, nickname)
    values (new.id, '新用户')
    on conflict (id) do nothing;
  end if;
  return new;
end;
$$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert or update of email_confirmed_at on auth.users
  for each row execute function public.handle_new_user();

-- Existing projects grant profile updates to owners; protect privileged fields before adding SMTP management.
drop policy if exists profiles_insert_self on public.profiles;
revoke insert on public.profiles from anon, authenticated;

create or replace function public.guard_profile_privileges()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if current_user in ('anon', 'authenticated') then
    if new.id is distinct from old.id or new.is_admin is distinct from old.is_admin
      or new.rating is distinct from old.rating or new.created_at is distinct from old.created_at then
      raise exception '禁止修改系统管理字段' using errcode = '42501';
    end if;
    if (new.verified is distinct from old.verified or new.banned is distinct from old.banned)
      and not public.can_manage_auth_smtp() then
      raise exception '仅管理员可以认证或封禁用户' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.can_manage_auth_smtp()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p join auth.users u on u.id = p.id
    where p.id = auth.uid() and p.is_admin and not p.banned and u.email_confirmed_at is not null
  );
$$;
revoke all on function public.can_manage_auth_smtp() from public, anon, authenticated;
grant execute on function public.can_manage_auth_smtp() to authenticated;
revoke execute on function public.guard_profile_privileges() from public, anon, authenticated;
drop trigger if exists guard_profile_privileges on public.profiles;
create trigger guard_profile_privileges before update on public.profiles
  for each row execute function public.guard_profile_privileges();

-- Old sessions can outlive deletion of the underlying user until their access token expires.
-- Require a live site account before allowing a Storage upload (the existing read/delete rules depend on file rows).
drop policy if exists att_insert on storage.objects;
create policy att_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'attachments' and (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
  and exists (select 1 from public.profiles p where p.id = auth.uid() and not p.banned)
);
commit;
