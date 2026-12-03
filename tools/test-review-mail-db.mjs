import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(process.env.BIDMARKET_QA_MODULES || import.meta.url);
const { PGlite } = require('@electric-sql/pglite');
const db = new PGlite();
const id = n => `00000000-0000-4000-a000-${String(n).padStart(12, '0')}`;
const scalar = async s => Object.values((await db.query(s)).rows[0])[0];
const exec = s => db.exec(s);
try {
  await exec(`create role anon; create role authenticated; create role service_role;
    create schema auth; create schema vault;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,banned_until timestamptz);
    create table public.profiles(id uuid primary key references auth.users on delete cascade,is_admin boolean,banned boolean);
    create table public.tasks(id uuid primary key,status text not null default 'pending',title text);
    create table public.job_posts(like public.tasks including all);
    grant insert,update,select on public.tasks,public.job_posts to authenticated;
    create table vault.secrets(id uuid primary key default gen_random_uuid(), name text unique, value text);
    create view vault.decrypted_secrets as select id,name,value as decrypted_secret from vault.secrets;
    create function vault.create_secret(secret text,name text,description text) returns uuid language sql as $$
      insert into vault.secrets(name,value) values ($2,$1) returning id $$;
    create function vault.update_secret(id uuid,secret text) returns void language sql as $$
      update vault.secrets set value=$2 where id=$1 $$;
    create function public.stub_job_edit_guard() returns trigger language plpgsql as $$begin
      if old.status in ('open','rejected') and new.title is distinct from old.title then new.status='pending'; end if;
      return new;
    end$$;
    create trigger stub_job_edit_guard before update on public.job_posts for each row execute function public.stub_job_edit_guard();`);
  const migration = readFileSync(new URL('../supabase/migrations/2026-12-03-review-mail.sql', import.meta.url), 'utf8');
  const authMigration = readFileSync(new URL('../supabase/migrations/2026-12-03-signed-review-mail-dispatch.sql', import.meta.url), 'utf8');
  for (let i = 0; i < 2; i++) { await exec(migration); await exec(authMigration); }
  assert.equal(await scalar("select has_function_privilege('authenticated','public.review_mail_accept_dispatch(uuid)','EXECUTE')"), false);
  await exec('set role service_role');
  assert.equal(await scalar(`select public.review_mail_accept_dispatch('${id(99)}')`), true);
  assert.equal(await scalar(`select public.review_mail_accept_dispatch('${id(99)}')`), false);
  await exec('reset role');
  await exec(`insert into auth.users values
    ('${id(1)}','admin-a@example.org', now(),null),('${id(2)}','admin-b@example.org',now(),null),
    ('${id(3)}','notadmin@example.org',now(),null),('${id(4)}','unconfirmed@example.org',null,null),
    ('${id(5)}','banned@example.org',now(),now()+interval '1 day');
    insert into public.profiles select id,email<>'notadmin@example.org',false from auth.users;`);
  await exec(`begin; set local role authenticated;
    insert into public.tasks(id,title) values ('${id(10)}','private title');
    insert into public.job_posts(id,title) values ('${id(11)}','private job title');
    update public.tasks set title='Updated' where id='${id(10)}';
    insert into public.tasks values ('${id(12)}','open','Not pending');
    commit;
    begin; insert into public.tasks(id) values ('${id(13)}'); rollback;`);
  assert.equal(await scalar('select count(*) from review_mail_private.outbox'), 4);
  await exec('set role authenticated');
  await assert.rejects(db.query('select public.review_mail_settings()'), { code: '42501' });
  await assert.rejects(db.query('select public.review_mail_claim()'), { code: '42501' });
  await assert.rejects(db.query('select * from review_mail_private.outbox'), { code: '42501' });
  await exec('reset role; set role service_role');
  assert.equal(await scalar('select public.review_mail_settings()'), null);
  await exec(`select public.review_mail_save_settings('{"sender":"fake@qq.com","password":"fake-1"}');
    select public.review_mail_save_settings('{"sender":"fake@qq.com","password":"fake-2"}');`);
  assert.equal((await scalar('select public.review_mail_settings()')).password, 'fake-2');
  assert.equal(await scalar('select public.review_mail_reserve_setup()'), true);
  assert.equal(await scalar('select public.review_mail_reserve_setup()'), false);
  const first = await scalar('select public.review_mail_claim()');
  assert.deepEqual(first.batches.map(x => [x.email, x.tasks, x.jobs]).sort(), [
    ['admin-a@example.org', 1, 1], ['admin-b@example.org', 1, 1],
  ]);
  assert.deepEqual((await scalar('select public.review_mail_claim()')).batches, []);
  assert.equal(await scalar(`select public.review_mail_finish('${first.token}','${id(1)}',true)`), true);
  assert.equal(await scalar(`select public.review_mail_finish('${first.token}','${id(2)}',false)`), true);
  assert.equal(await scalar(`select public.review_mail_finish('${first.token}','${id(2)}',true)`), false);
  assert.deepEqual((await scalar('select public.review_mail_claim()')).batches, []);
  await exec(`reset role; update public.profiles set banned=true where id='${id(2)}';
    update public.tasks set status='open' where id='${id(10)}';
    update public.job_posts set status='rejected' where id='${id(11)}';
    set role authenticated; update public.job_posts set title='Resubmission' where id='${id(11)}'; reset role;`);
  const again = await scalar('select public.review_mail_claim()');
  assert.deepEqual(again.batches.map(x => [x.email, x.tasks, x.jobs]), [['admin-a@example.org', 0, 1]]);
  assert.equal(await scalar("select count(*) from review_mail_private.outbox where state='skipped'"), 2);
  await exec(`update review_mail_private.outbox set attempts=8 where lease_token='${again.token}';`);
  assert.equal(await scalar(`select public.review_mail_finish('${again.token}','${id(1)}',false)`), true);
  assert.equal(await scalar("select count(*) from review_mail_private.outbox where state='failed'"), 1);
  console.log('数据库检查通过：任务与岗位提交、待审编辑去重、事务回滚、岗位重新送审、管理员筛选、权限隔离、批次领取和发信重试。');
} finally { await db.close(); }
