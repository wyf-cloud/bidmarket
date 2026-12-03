import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildEmailPolicy } from './configure-email-auth.mjs';
import { createSmtpHandler } from '../supabase/functions/admin-auth-smtp/handler.mjs';

const origin = 'https://bid.example.org';
const env = {
  SUPABASE_URL: 'https://project-demo.supabase.co', SUPABASE_ANON_KEY: 'public-key',
  SMTP_PROJECT_REF: 'abcdefghijklmnopqrst', SMTP_MANAGEMENT_TOKEN: 'management-token',
  SMTP_ADMIN_ORIGINS: origin, SMTP_ALLOWED_HOSTS: 'smtp.example.org,mail.example.org'
};
const fields = { host: 'smtp.example.org', port: '587', username: 'mail@example.org', senderEmail: 'mail@example.org', senderName: '平台' };
const current = { smtp_host: fields.host, smtp_port: '587', smtp_user: fields.username, smtp_admin_email: fields.senderEmail, smtp_sender_name: fields.senderName, smtp_pass: 'private-secret', unrelated_secret: 'do-not-echo' };
const json = (v, status = 200) => Response.json(v, { status });
const handlerWith = (options = {}) => {
  const calls = [];
  const handler = createSmtpHandler(options.env || env, async (url, init) => {
    calls.push([url, init]);
    if (url.endsWith('/auth/v1/user')) return json({ email_confirmed_at: options.pending ? null : '2026-12-03' }, options.authStatus || 200);
    if (url.endsWith('/rpc/can_manage_auth_smtp')) return json(options.admin ?? true);
    return json(options.config || current, options.upstreamStatus || 200);
  });
  const request = (method, body, opts = {}) => handler(new Request('http://localhost/', {
    method, headers: { origin: opts.origin ?? origin, authorization: opts.bearer ?? 'Bearer site-user', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  }));
  return { request, calls };
};

test('Auth forces email verification, 6 digits, 10 minutes, throttling, and both templates only display a numeric token', () => {
  const config = buildEmailPolicy({ freeze: true });
  assert.equal(config.disable_signup, true);
  assert.equal(buildEmailPolicy().disable_signup, false);
  for (const key of ['mailer_autoconfirm', 'external_phone_enabled', 'external_anonymous_users_enabled', 'saml_enabled', 'custom_oauth_enabled']) assert.equal(config[key], false);
  assert.equal(config.external_email_magic_link_disabled, true);
  assert.equal(config.mailer_otp_length, 6);
  assert.equal(config.mailer_otp_exp, 600);
  assert.equal(config.smtp_max_frequency, 60);
  for (const template of [config.mailer_templates_confirmation_content, config.mailer_templates_recovery_content]) {
    assert.match(template, /\{\{ \.Token \}\}/);
    assert.doesNotMatch(template, /TokenHash|ConfirmationURL|<a\s/);
  }
});

test('SMTP rejects disallowed origins and unauthenticated users without contacting upstream', async () => {
  const { request, calls } = handlerWith();
  assert.equal((await request('OPTIONS')).status, 204);
  assert.equal((await request('GET', null, { origin: 'https://outside.example.org' })).status, 403);
  assert.equal((await request('GET', null, { bearer: '' })).status, 401);
  assert.equal(calls.length, 0);
});

test('SMTP writes verify the current session and admin privilege before using Management API', async () => {
  for (const [options, status, count] of [[{ authStatus: 401 }, 401, 1], [{ pending: true }, 403, 1], [{ admin: false }, 403, 2]]) {
    const { request, calls } = handlerWith(options);
    assert.equal((await request('PATCH', { ...fields, password: 'new-password' })).status, status);
    assert.equal(calls.length, count);
    assert.ok(calls.every(([url]) => !url.startsWith('https://api.supabase.com')));
  }
});

test('SMTP read returns whitelisted metadata with no secrets and is not cached', async () => {
  const { request, calls } = handlerWith();
  const response = await request('GET');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.deepEqual(await response.json(), { ...fields, configured: true, allowedHosts: ['smtp.example.org', 'mail.example.org'] });
  assert.equal(calls[0][1].headers.Authorization, 'Bearer site-user');
  assert.equal(calls[2][0], 'https://api.supabase.com/v1/projects/abcdefghijklmnopqrst/config/auth');
  assert.equal(calls[2][1].headers.Authorization, 'Bearer management-token');
});

test('SMTP refuses non-allowlisted hosts, unsafe ports and a host or credential change without a new password', async () => {
  const { request, calls } = handlerWith();
  for (const update of [{ host: '127.0.0.1' }, { host: 'bad.example.org' }, { port: '25' }, { host: 'mail.example.org' }, { username: 'other' }, { port: '465' }]) {
    assert.equal((await request('PATCH', { ...fields, ...update })).status, 400);
  }
  assert.equal(calls.some(([, init]) => init.method === 'PATCH'), false);
  const unconfigured = handlerWith({ config: {} });
  assert.deepEqual(await (await unconfigured.request('PATCH', fields)).json(), { error: 'password_required' });
});

test('SMTP credentials are only sent to the Management API and neither echoed nor overwritten by a display-only edit', async () => {
  const { request, calls } = handlerWith();
  assert.deepEqual(await (await request('PATCH', { ...fields, senderName: '新名称', password: '' })).json(), { saved: true });
  assert.deepEqual(JSON.parse(calls.at(-1)[1].body), { smtp_admin_email: fields.senderEmail, smtp_sender_name: '新名称' });
  assert.deepEqual(await (await request('PATCH', { ...fields, password: 'fresh-secret', disable_signup: true, host: 'mail.example.org' })).json(), { saved: true });
  const patch = JSON.parse(calls.at(-1)[1].body);
  assert.equal(patch.smtp_pass, 'fresh-secret');
  assert.equal(patch.smtp_host, 'mail.example.org');
  assert.equal(Object.hasOwn(patch, 'disable_signup'), false);
  const failure = handlerWith({ upstreamStatus: 400 });
  assert.deepEqual(await (await failure.request('PATCH', { ...fields, password: 'secret' })).json(), { error: 'upstream_error' });
});

test('Reset is an explicit maintenance operation and defaults to preview and rollback', () => {
  const sql = readFileSync(new URL('../supabase/maintenance/reset-old-accounts.sql', import.meta.url), 'utf8');
  assert.match(sql, /null,\s+-- exact count/);
  assert.match(sql, /if settings\.expected_users is null then\s+raise notice.*\s+return;/);
  assert.match(sql, /rollback;\s*$/);
});
