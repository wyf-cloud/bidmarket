import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import { createReviewMailHandler, reviewMessage } from '../supabase/functions/review-mail/handler.mjs';

const site = 'https://test.example/bid/';
const env = { SUPABASE_URL: 'https://db.example', SUPABASE_SERVICE_ROLE_KEY: 'service', SUPABASE_ANON_KEY: 'anon',
  REVIEW_MAIL_DISPATCH_KEY: 'a'.repeat(43), REVIEW_MAIL_SITE_URL: site, REVIEW_MAIL_DEFAULT_SENDER: 'sender@qq.com' };
const fixtureSettings = { sender: 'sender@qq.com', password: 'fixturecode123' };
function setup(patch = {}) {
  const calls = [], mails = [], nonces = new Set();
  const mock = { active: true, mailError: false, settings: fixtureSettings, loggedIn: true, confirmed: true, slot: true, ...patch };
  const handler = createReviewMailHandler(env, {
    sendMail: async (...args) => { mails.push(args); if (mock.mailError || args[1] === 'failed@example.com') throw new Error('private credentials'); },
    request: async (url, args) => {
      const name = url.split('/').at(-1);
      calls.push({ name, headers: args.headers, body: args.body && JSON.parse(args.body) });
      if (name === 'user') return Response.json({ email: 'admin@example.com', email_confirmed_at: mock.confirmed ? 'date' : null }, { status: mock.loggedIn ? 200 : 401 });
      if (name === 'can_manage_auth_smtp') return Response.json(mock.active);
      if (name === 'review_mail_accept_dispatch') {
        const nonce = calls.at(-1).body.p_nonce, first = !nonces.has(nonce);
        nonces.add(nonce);
        return Response.json(first);
      }
      if (name === 'review_mail_settings') return Response.json(mock.settings);
      if (name === 'review_mail_reserve_setup') return Response.json(mock.slot);
      if (name === 'review_mail_claim') return Response.json({ token: 'lease', batches: mock.batches ?? [
        { email: 'admin@example.com', jobs: 2, tasks: 1, recipient: 'a1', first_event: '10' },
        { email: 'failed@example.com', jobs: 0, tasks: 1, recipient: 'a2', first_event: '11' },
      ] });
      return new Response(null, { status: 204 });
    }
  });
  const invoke = ({ method = 'GET', body, dispatch, origin = dispatch ? '' : new URL(site).origin, user = !dispatch } = {}) =>
    handler(new Request('https://db.example/functions/v1/review-mail', { method, body: body && JSON.stringify(body), headers: {
      ...(user && { authorization: 'Bearer session' }), ...(origin && { origin }), ...dispatch,
    } }));
  return { invoke, calls, mails };
}

test('review messages contain only counts and correct links', () => {
  assert.match(reviewMessage(site, { jobs: 2, tasks: 0 }).text, /待审核岗位：2 条/);
  assert.equal(reviewMessage(site, { jobs: 2, tasks: 0 }).text.includes('?tab=pending\n'), false);
  assert.match(reviewMessage(site, { jobs: 2, tasks: 1 }).text, /#\/admin\?tab=pending-jobs/);
});
test('publisher email links to the correct task and contains no bidder data or admin links', async () => {
  const task = '00000000-0000-4000-a000-000000000042';
  const { invoke, calls, mails } = setup({ batches: [{ recipient: 'publisher', email: 'owner@example.com',
    jobs: 0, tasks: 0, first_event: '12', bid_tasks: [{ id: task, quotes: 2, plan: 'private quote details' },
      { id: '//untrusted.example', quotes: 1 }, null] }] });
  const res = await invoke({ method: 'POST', dispatch: sign() });
  assert.deepEqual(await res.json(), { configured: true, sent: 1, retried: 0 });
  assert.equal(mails.length, 1);
  assert.equal(mails[0][1], 'owner@example.com');
  assert.equal(mails[0][2].subject, '【公益标书】您发布的任务收到了新报价');
  assert.ok(mails[0][2].text.includes(`${site}#/task/${task}`));
  assert.match(mails[0][2].text, /新报价：2 条/);
  assert.doesNotMatch(mails[0][2].text, /private|untrusted|#\/admin/);
  assert.deepEqual(calls.at(-1).body, { p_token: 'lease', p_recipient: 'publisher', p_sent: true });
  const mixed = reviewMessage(site, { tasks: 1, jobs: 0, bid_tasks: [{ id: task, quotes: 1 }] });
  assert.match(mixed.text, /#\/admin\?tab=pending/);
  assert.ok(mixed.text.includes(`${site}#/task/${task}`));
});
test('anonymous, expired, unconfirmed, non-admin and untrusted origin are denied', async () => {
  assert.equal((await setup().invoke({ user: false })).status, 401);
  assert.equal((await setup({ loggedIn: false }).invoke()).status, 401);
  assert.equal((await setup({ confirmed: false }).invoke()).status, 403);
  const { invoke, calls } = setup({ active: false });
  assert.equal((await invoke()).status, 403);
  assert.equal((await invoke({ origin: 'https://wrong.example' })).status, 403);
  assert.equal(calls.some(c => c.headers.apikey === 'service'), false);
});
test('SMTP status and successful setup never echo authorization code', async () => {
  const { invoke, calls, mails } = setup();
  const status = await invoke();
  assert.deepEqual(await status.json(), { configured: true, sender: 'sender@qq.com', recipient: 'admin@example.com' });
  const res = await invoke({ method: 'POST', body: { ...fixtureSettings, recipient: 'untrusted@example.com' } });
  assert.equal(res.status, 200);
  assert.equal((await res.text()).includes(fixtureSettings.password), false);
  assert.equal(mails[0][1], 'admin@example.com');
  assert.deepEqual(calls.at(-1).body, { p_settings: fixtureSettings });
  assert.equal(calls.at(-1).headers.apikey, 'service');
});
test('invalid, rate-limited or failing setup never overwrites saved settings', async () => {
  assert.equal((await setup().invoke({ method: 'POST', body: { ...fixtureSettings, sender: 'sender@other.test' } })).status, 400);
  assert.equal((await setup({ slot: false }).invoke({ method: 'POST', body: fixtureSettings })).status, 429);
  const { invoke, calls } = setup({ mailError: true });
  const res = await invoke({ method: 'POST', body: fixtureSettings });
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { error: 'smtp_failed' });
  assert.equal(calls.some(c => c.name === 'review_mail_save_settings'), false);
});
const sign = (key = env.REVIEW_MAIL_DISPATCH_KEY, time = Math.floor(Date.now() / 1000)) => {
  const nonce = '00000000-0000-4000-a000-000000000001';
  return { 'x-bidmarket-dispatch': createHmac('sha256', key).update(`bidmarket-review-mail:v1:${time}:${nonce}`).digest('hex'),
    'x-bidmarket-dispatch-id': nonce, 'x-bidmarket-dispatch-time': String(time) };
};
test('dispatch requires a fresh non-replayed signature; unconfigured SMTP leaves queued notices alone', async () => {
  const { invoke, calls } = setup({ settings: null });
  assert.equal((await invoke({ method: 'POST', dispatch: { 'x-bidmarket-dispatch': env.REVIEW_MAIL_DISPATCH_KEY } })).status, 401);
  assert.equal((await invoke({ method: 'POST', dispatch: sign('b'.repeat(43)) })).status, 401);
  assert.equal((await invoke({ method: 'POST', dispatch: sign(undefined, Math.floor(Date.now() / 1000) - 121) })).status, 401);
  assert.equal((await invoke({ method: 'POST', dispatch: sign(), origin: new URL(site).origin })).status, 401);
  const signed = sign();
  const res = await invoke({ method: 'POST', dispatch: signed });
  assert.deepEqual(await res.json(), { configured: false });
  const replay = await invoke({ method: 'POST', dispatch: signed });
  assert.equal(replay.status, 409);
  assert.deepEqual(calls.map(c => c.name), ['review_mail_accept_dispatch', 'review_mail_settings', 'review_mail_accept_dispatch']);
});
test('dispatch settles each recipient independently and retries a rejected SMTP delivery', async () => {
  const { invoke, calls, mails } = setup();
  const res = await invoke({ method: 'POST', dispatch: sign() });
  assert.deepEqual(await res.json(), { configured: true, sent: 1, retried: 1 });
  assert.deepEqual(calls.filter(c => c.name === 'review_mail_finish').map(c => c.body), [
    { p_token: 'lease', p_recipient: 'a1', p_sent: true }, { p_token: 'lease', p_recipient: 'a2', p_sent: false },
  ]);
  assert.match(mails[0][2].text, /岗位：2 条/);
});
