import { createHmac, timingSafeEqual } from 'node:crypto';

const email = /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const validRecipient = value => typeof value === 'string' && value.length <= 254 && email.test(value);
const validSender = value => validRecipient(value) && /@qq\.com$/i.test(value);
const validPassword = value => typeof value === 'string' && /^[a-zA-Z0-9]{8,64}$/.test(value);

function verifyDispatch(headers, key) {
  const timestamp = headers.get('x-bidmarket-dispatch-time') || '';
  const nonce = headers.get('x-bidmarket-dispatch-id') || '';
  const signature = headers.get('x-bidmarket-dispatch') || '';
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(key) || !/^\d{10}$/.test(timestamp) ||
    Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 120 ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(nonce) ||
    !/^[0-9a-f]{64}$/.test(signature)) return null;
  const expected = createHmac('sha256', key).update(`bidmarket-review-mail:v1:${timestamp}:${nonce}`).digest('hex');
  const enc = new TextEncoder();
  return timingSafeEqual(enc.encode(signature), enc.encode(expected)) ? nonce : null;
}

export function reviewMessage(site, batch) {
  const hasReview = batch.tasks > 0 || batch.jobs > 0;
  const bidTasks = Array.isArray(batch.bid_tasks) ? batch.bid_tasks.filter(item =>
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(item?.id) &&
    Number.isInteger(item.quotes) && item.quotes > 0) : [];
  const lines = [];
  if (hasReview) lines.push('有新的提交正在等待审核。');
  if (batch.tasks > 0) lines.push(`待审核任务：${batch.tasks} 条\n${site}#/admin?tab=pending`);
  if (batch.jobs > 0) lines.push(`待审核岗位：${batch.jobs} 条\n${site}#/admin?tab=pending-jobs`);
  if (bidTasks.length) {
    lines.push('您发布的任务收到了新报价。请登录网站查看报价并选择接单人。');
    for (const task of bidTasks) lines.push(`新报价：${task.quotes} 条\n${site}#/task/${task.id}`);
  }
  const subject = bidTasks.length
    ? (hasReview ? '有新的报价和待审核提交' : '您发布的任务收到了新报价')
    : '有新的待审核提交';
  return { subject: `【公益标书】${subject}`, text: lines.join('\n\n') };
}

export function createReviewMailHandler(env, { sendMail, request = fetch }) {
  const projectUrl = (env.SUPABASE_URL || '').replace(/\/+$/, '');
  const anon = env.SUPABASE_ANON_KEY || '';
  const service = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const secret = env.REVIEW_MAIL_DISPATCH_KEY || '';
  let site;
  try { site = new URL(env.REVIEW_MAIL_SITE_URL); } catch { /* configuration checked below */ }
  if (site?.protocol !== 'https:' || site.username || site.password || site.hash || site.search) site = null;
  const siteUrl = site?.href.replace(/\/?$/, '/');
  const send = (url, options) => request(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(9000) });
  async function rpc(name, body = {}, bearer = `Bearer ${service}`, key = service) {
    const result = await send(`${projectUrl}/rest/v1/rpc/${name}`, {
      method: 'POST', headers: { apikey: key, Authorization: bearer, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    if (!result.ok) throw new Error('database');
    return result.status === 204 ? null : await result.json();
  }
  function ready(settings) { return validSender(settings?.sender) && validPassword(settings?.password); }

  return async req => {
    const origin = req.headers.get('origin');
    const headers = { 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (origin && origin === site?.origin) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Headers'] = 'authorization, apikey, content-type';
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    }
    const json = (status, data) => Response.json(data, { status, headers });
    if (origin && origin !== site?.origin) return json(403, { error: 'origin_denied' });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (req.method !== 'POST' && req.method !== 'GET') return json(405, { error: 'method_denied' });
    if (!projectUrl || !anon || !service || !siteUrl) return json(503, { error: 'not_deployed' });
    try {
      const nonce = !origin && req.method === 'POST' && verifyDispatch(req.headers, secret);
      if (nonce) {
        if (await rpc('review_mail_accept_dispatch', { p_nonce: nonce }) !== true) return json(409, { error: 'dispatch_replayed' });
        const settings = await rpc('review_mail_settings');
        if (!ready(settings)) return json(200, { configured: false });
        const { token, batches } = await rpc('review_mail_claim');
        const result = { configured: true, sent: 0, retried: 0 };
        for (let i = 0; i < batches.length; i += 5) {
          const settled = await Promise.all(batches.slice(i, i + 5).map(async batch => {
            let sent = false;
            const message = reviewMessage(siteUrl, batch);
            if (validRecipient(batch.email) && message.text) {
              try {
                await sendMail(settings, batch.email, message, `review-${batch.first_event}@qq.com`);
                sent = true;
              } catch { /* do not log provider responses, credentials or personal details */ }
            }
            await rpc('review_mail_finish', { p_token: token, p_recipient: batch.recipient, p_sent: sent });
            return sent;
          }));
          for (const sent of settled) result[sent ? 'sent' : 'retried']++;
        }
        return json(200, result);
      }
      const authorization = req.headers.get('authorization') || '';
      if (!/^Bearer [^\s]+$/i.test(authorization)) return json(401, { error: 'reauthenticate' });
      const authReply = await send(`${projectUrl}/auth/v1/user`, { headers: { apikey: anon, Authorization: authorization } });
      if (!authReply.ok) return json(authReply.status >= 500 ? 502 : 401, { error: authReply.status >= 500 ? 'upstream_error' : 'reauthenticate' });
      const user = await authReply.json();
      if (!user.email_confirmed_at || user.banned_until && new Date(user.banned_until) > new Date() || !validRecipient(user.email) ||
        await rpc('can_manage_auth_smtp', {}, authorization, anon) !== true) return json(403, { error: 'admin_only' });
      if (req.method === 'GET') {
        const settings = await rpc('review_mail_settings');
        return json(200, { configured: ready(settings), sender: ready(settings) ? settings.sender : env.REVIEW_MAIL_DEFAULT_SENDER || '', recipient: user.email });
      }
      const content = await req.json().catch(() => null);
      const sender = typeof content?.sender === 'string' ? content.sender.trim().toLowerCase() : '';
      const password = typeof content?.password === 'string' ? content.password.trim() : '';
      if (!validSender(sender) || !validPassword(password)) return json(400, { error: 'invalid_settings' });
      if (await rpc('review_mail_reserve_setup') !== true) return json(429, { error: 'rate_limited' });
      try {
        await sendMail({ sender, password }, user.email, {
          subject: '【公益标书】审核通知试发',
          text: `这是一封测试邮件。配置保存后，任务或岗位进入待审核时通知管理员；任务收到新报价时通知发布者。\n\n管理后台：${siteUrl}#/admin`
        });
      } catch { return json(502, { error: 'smtp_failed' }); }
      await rpc('review_mail_save_settings', { p_settings: { sender, password } });
      return json(200, { configured: true, sender, recipient: user.email });
    } catch { return json(502, { error: 'upstream_error' }); }
  };
}
