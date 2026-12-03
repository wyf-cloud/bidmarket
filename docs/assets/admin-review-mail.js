/* Review notifications are separate from the Auth (verification/reset) mailer. */
import { db, DEMO, esc } from './lib.js';

const messages = {
  reauthenticate: '请重新登录后配置审核通知。',
  admin_only: '仅已验证邮箱且未封禁的管理员可设置审核通知。',
  invalid_settings: '请填写 QQ 发件邮箱和 QQ 邮箱的 SMTP 授权码。',
  smtp_failed: '试发未成功。请确认填写的是 QQ 邮箱 SMTP 授权码，且该邮箱已开启 SMTP 服务。',
  rate_limited: '请等 30 秒后再试发。',
  upstream_error: '审核通知服务暂时不可用，请稍后重试。',
  not_deployed: '审核通知服务尚未部署完成。',
};

async function requestReviewSettings(method, body) {
  const { data, error } = await db.auth.getSession();
  if (error || !data?.session?.access_token) throw new Error(messages.reauthenticate);
  const cfg = window.__SUPABASE__;
  let res;
  try {
    res = await fetch(`${cfg.url.replace(/\/+$/, '')}/functions/v1/review-mail`, {
      method, cache: 'no-store', redirect: 'error',
      headers: { Authorization: `Bearer ${data.session.access_token}`, apikey: cfg.anonKey,
        ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new Error(messages.upstream_error); }
  const result = await res.json().catch(() => null);
  if (!res.ok || !result) throw new Error(messages[result?.error] || (res.status === 404 ? messages.not_deployed : messages.upstream_error));
  return result;
}

export async function renderReviewMailSettings(panel) {
  if (DEMO) {
    panel.innerHTML = '<h2>审核通知邮件</h2><p class="sub">演示模式不发送邮件。</p>';
    return;
  }
  let status;
  try { status = await requestReviewSettings('GET'); }
  catch (error) {
    panel.innerHTML = `<h2>审核通知邮件</h2><div class="alert alert-error">${esc(error.message)}</div>`;
    return;
  }
  panel.innerHTML = `
    <h2>审核通知邮件</h2>
    <p class="sub">有任务或岗位进入待审核时，通知已验证邮箱的管理员；任务收到新报价时，通知已验证邮箱的发布者。两类通知共用此发件邮箱。</p>
    <form id="review-mail-form">
      <p><span class="badge" id="review-mail-status">${status.configured ? '已启用' : '未启用'}</span>　试发收件邮箱：${esc(status.recipient)}</p>
      <div class="row">
        <div class="field"><label for="review-mail-sender">QQ 发件邮箱</label>
          <input id="review-mail-sender" name="sender" type="email" value="${esc(status.sender || '')}" maxlength="254" required></div>
        <div class="field"><label for="review-mail-password">审核邮件 SMTP 授权码</label>
          <input id="review-mail-password" name="password" type="password" maxlength="64" autocomplete="new-password" required></div>
      </div>
      <p class="hint">首次启用或更新时填写 QQ 邮箱生成的 SMTP 授权码，而不是邮箱登录密码。此处的设置独立于注册和找回密码邮件。</p>
      <button class="btn btn-primary" type="submit">试发并保存审核通知</button>
      <div id="review-mail-result" role="status" aria-live="polite"></div>
    </form>`;
  const form = panel.querySelector('#review-mail-form');
  const result = panel.querySelector('#review-mail-result');
  const button = form.querySelector('[type="submit"]');
  form.onsubmit = async event => {
    event.preventDefault();
    button.disabled = true;
    result.textContent = '正在试发…';
    try {
      await requestReviewSettings('POST', Object.fromEntries(new FormData(form)));
      panel.querySelector('#review-mail-status').textContent = '已启用';
      result.innerHTML = '<div class="alert alert-info">SMTP 已接受试发邮件，审核通知设置已保存。请检查收件箱或垃圾邮件。</div>';
    } catch (error) { result.innerHTML = `<div class="alert alert-error">${esc(error.message)}</div>`; }
    finally {
      form.elements.password.value = '';
      button.disabled = false;
    }
  };
}
