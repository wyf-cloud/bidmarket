import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(process.env.BIDMARKET_QA_MODULES || import.meta.url);
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const sql = path => readFileSync(new URL(`../supabase/${path}`, import.meta.url), 'utf8');

const db = new PGlite({ extensions: { pgcrypto } });
const id = (n) => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
const old = id(1), regular = id(2), bypass = id(3), admin = id(4), task = id(8);
const cutoff = '2026-01-01T00:00:00Z';
async function exec(query) { await db.exec(query); }
async function scalar(query) { return Object.values((await db.query(query)).rows[0])[0]; }
async function asRole(role, uid, statement) {
  await exec(`begin; set local role ${role}; set local request.jwt.claim.sub = '${uid}';`);
  try { return await db.query(statement); }
  finally { await exec('rollback;'); }
}
async function importUser(uid, email, created, rest = '') {
  await exec(`insert into auth.users(id,email, created_at, raw_app_meta_data,raw_user_meta_data${rest ? ', email_confirmed_at' : ''}) values
    ('${uid}', '${email}', '${created}', '{"provider":"email"}', '{"nickname":"  昵称  ","is_admin":true}'${rest ? ', now()' : ''});`);
}
try {
  await exec(`create role anon; create role authenticated; create schema auth; create schema storage;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true), '')::uuid $$;
    grant usage on schema auth, storage to anon, authenticated;
    create table auth.users(id uuid primary key, email text, created_at timestamptz, email_confirmed_at timestamptz, encrypted_password text,
      confirmation_sent_at timestamptz, recovery_sent_at timestamptz, raw_app_meta_data jsonb, raw_user_meta_data jsonb);
    create table auth.sessions(id int primary key, user_id uuid references auth.users(id) on delete cascade);
    create table storage.buckets(id text primary key, name text, public boolean, file_size_limit integer);
    create table storage.objects(id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner_id text);
    alter table storage.objects enable row level security;
    create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1, '/') $$;
    create publication supabase_realtime;
    alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
    grant insert on storage.objects to authenticated;`);
  await exec(sql('schema.sql'));
  await exec(sql('migrations/2026-11-27-recruit.sql'));
  await importUser(old, 'legacy@example.com', '2020-01-01', true);
  await exec(`update public.profiles set is_admin = true where id = '${old}';`);
  const adminUsersMigration = sql('migrations/2026-12-04-admin-user-emails.sql');
  await assert.rejects(exec(adminUsersMigration), /2026-12-03-email-registration/);
  await exec('rollback;');
  assert.equal(await scalar("select to_regprocedure('public.admin_list_users()') is null"), true);
  const migration = sql('migrations/2026-12-03-email-registration.sql');
  await exec(migration);
  await exec(migration);
  await exec(adminUsersMigration);
  await exec(adminUsersMigration);
  await importUser(regular, 'new@example.com', '2026-03-02');
  await importUser(admin, 'admin@example.com', '2026-03-03');
  await importUser(bypass, 'autoconfirm@example.com', '2026-03-01', true);
  assert.equal(await scalar('select count(*) from public.profiles'), 1);
  await exec(`update auth.users set confirmation_sent_at = now(), encrypted_password = 'pre-verification-hash' where id in ('${regular}', '${admin}');`);
  assert.equal(await scalar('select count(*) from public.profiles'), 1);
  await exec(`update auth.users set email_confirmed_at = now() where id in ('${regular}', '${admin}');`);
  assert.deepEqual((await db.query(`select nickname, is_admin from profiles where id = '${regular}'`)).rows, [{ nickname: '新用户', is_admin: false }]);
  assert.equal(await scalar(`select encrypted_password from auth.users where id = '${regular}'`), null);
  await exec(`update auth.users set encrypted_password = 'verified-user-hash' where id = '${regular}';
    update auth.users set email_confirmed_at = email_confirmed_at where id = '${regular}';`);
  assert.equal(await scalar(`select encrypted_password from auth.users where id = '${regular}'`), 'verified-user-hash');
  console.log('通过：未验邮箱和自动确认账号不建资料；验邮箱才激活资料，清除验证前密码但保留验证后设置的密码。迁移可重跑。');

  await assert.rejects(asRole('anon', old, 'select public.can_manage_auth_smtp()'), { code: '42501' });
  assert.deepEqual((await asRole('authenticated', regular, 'select public.can_manage_auth_smtp() as allowed')).rows, [{ allowed: false }]);
  assert.deepEqual((await asRole('authenticated', regular, `update profiles set nickname = '新昵称' where id = '${regular}' returning nickname`)).rows, [{ nickname: '新昵称' }]);
  await assert.rejects(asRole('authenticated', regular, `insert into profiles(id,is_admin) values ('${regular}',true)`), { code: '42501' });
  await assert.rejects(asRole('authenticated', regular, `update profiles set is_admin = true where id = '${regular}'`), { code: '42501' });
  await assert.rejects(asRole('authenticated', regular, `update profiles set verified = true where id = '${regular}'`), { code: '42501' });
  await exec(`update profiles set is_admin=true where id='${admin}';`);
  assert.deepEqual((await asRole('authenticated', admin, 'select public.can_manage_auth_smtp() as allowed')).rows, [{ allowed: true }]);
  assert.deepEqual((await asRole('authenticated', admin, `update profiles set verified=true where id='${regular}' returning verified`)).rows, [{ verified: true }]);
  await assert.rejects(asRole('authenticated', admin, `update profiles set is_admin = true where id = '${regular}'`), { code: '42501' });
  await exec(`insert into public.profile_contacts (user_id, phone, wechat) values ('${regular}', '13800000001', 'qa-contact');`);
  const listUsers = 'select id, nickname, email, verified, phone, wechat from public.admin_list_users()';
  await assert.rejects(asRole('anon', admin, listUsers), { code: '42501' });
  await assert.rejects(asRole('authenticated', '', listUsers), { code: '42501' });
  await assert.rejects(asRole('authenticated', regular, listUsers), { code: '42501' });
  await assert.rejects(asRole('authenticated', regular, 'select email from auth.users'), { code: '42501' });
  assert.deepEqual((await asRole('authenticated', regular, `select to_jsonb(p) ? 'email' as has_email from public.profiles p where id='${admin}'`)).rows, [{ has_email: false }]);
  const listed = (await asRole('authenticated', admin, listUsers)).rows;
  assert.deepEqual(listed.map(u => u.id).sort(), [old, regular, admin]);
  assert.deepEqual(listed.find(u => u.id === regular), { id: regular, nickname: '新用户', email: 'new@example.com', verified: false, phone: '13800000001', wechat: 'qa-contact' });
  assert.equal(listed.find(u => u.id === old)?.email, 'legacy@example.com');
  await exec(`update auth.users set email = '  ' where id = '${old}'`);
  assert.equal((await asRole('authenticated', admin, listUsers)).rows.find(u => u.id === old)?.email, null);
  await exec(`update auth.users set email = 'legacy@example.com' where id = '${old}'`);
  await exec(`update profiles set banned=true where id='${admin}';`);
  assert.deepEqual((await asRole('authenticated', admin, 'select public.can_manage_auth_smtp() as allowed')).rows, [{ allowed: false }]);
  await assert.rejects(asRole('authenticated', admin, listUsers), { code: '42501' });
  console.log('通过：仅未封禁管理员可读取 Auth 注册邮箱；旧账号、空邮箱、联系方式和公开资料隔离均已验证。');
  console.log('通过：普通用户无法修改角色或认证、管理员不能通过前端提权、封禁管理员失去 SMTP 权限。');

  await exec(`insert into public.tasks(id,owner_id,title,category,description) values ('${task}', '${old}', '历史任务', '其他', '清理测试');
    insert into public.bids(task_id,provider_id,amount,plan) values ('${task}', '${regular}', 100, '报价');
    insert into auth.sessions values (1,'${old}'), (2,'${regular}');
    insert into public.site_settings(id) values (1) on conflict do nothing;`);
  const reset = sql('maintenance/reset-old-accounts.sql').replace('transaction_timestamp(), --', `'${cutoff}', --`);
  const updateReset = (count, loss, commit = false) => reset.replace('null,                    --', `${count}, --`)
    .replace('false                    --', `${loss} --`).replace(/rollback;\s*$/, commit ? 'commit;' : 'rollback;');
  const preview = await db.exec(reset);
  assert.equal(preview.find(result => result.rows.some(row => row.item === 'bids')).rows.find(row => row.item === 'bids').total, 1);
  assert.equal(await scalar('select count(*) from auth.users'), 4);
  await assert.rejects(exec(updateReset(47, true)), /expected user count/);
  await exec('rollback;');
  await assert.rejects(exec(updateReset(1, false)), /Linked business records/);
  await exec('rollback;');
  await exec(`insert into storage.objects values ('${id(5)}', 'attachments', 'backup', '${old}');`);
  await assert.rejects(exec(updateReset(1, true)), /Linked objects exist/);
  await exec('rollback;');
  await exec('delete from storage.objects;');
  await exec(updateReset(1, true));
  assert.equal(await scalar('select count(*) from auth.users'), 4);
  await exec(updateReset(1, true, true));
  assert.equal(await scalar('select count(*) from auth.users'), 3);
  assert.equal(await scalar('select count(*) from auth.sessions'), 1);
  assert.equal(await scalar('select count(*) from public.tasks'), 0);
  assert.equal(await scalar('select count(*) from public.bids'), 0);
  assert.equal(await scalar('select count(*) from public.site_settings'), 1);
  await assert.rejects(asRole('authenticated', old, `insert into storage.objects(bucket_id,name) values ('attachments','${task}/x')`), { code: '42501' });
  console.log('通过：清理预演、账号数保护、业务与存储保护、回滚、正式清理级联及保留新用户和全站设置。');
} finally { await db.close(); }
