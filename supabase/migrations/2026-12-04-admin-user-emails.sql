-- Keep Auth emails out of public profiles. Only active administrators may list them.
begin;

-- Do not expose Auth data until the preceding migration protects profile roles.
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_trigger t
    where t.tgrelid = 'public.profiles'::regclass
      and t.tgname = 'guard_profile_privileges'
      and t.tgfoid = to_regprocedure('public.guard_profile_privileges()')
      and t.tgenabled in ('O', 'A')
  ) or has_table_privilege('anon', 'public.profiles', 'INSERT')
    or has_table_privilege('authenticated', 'public.profiles', 'INSERT') then
    raise exception '请先应用邮箱注册迁移（2026-12-03-email-registration.sql）以保护用户角色权限';
  end if;
end;
$$;

create or replace function public.admin_list_users()
returns table (
  id uuid,
  nickname text,
  email text,
  company text,
  phone text,
  wechat text,
  rating numeric,
  verified boolean,
  is_admin boolean,
  banned boolean,
  created_at timestamptz
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_admin and not p.banned
  ) then
    raise exception '仅未被封禁的管理员可查看用户列表' using errcode = '42501';
  end if;

  return query
    select p.id, p.nickname, nullif(btrim(u.email), ''), p.company, c.phone, c.wechat,
      p.rating, p.verified, p.is_admin, p.banned, p.created_at
    from public.profiles p
    join auth.users u on u.id = p.id
    left join public.profile_contacts c on c.user_id = p.id
    order by p.created_at desc, p.id
    limit 300;
end;
$$;

revoke all on function public.admin_list_users() from public, anon, authenticated;
grant execute on function public.admin_list_users() to authenticated;

commit;
