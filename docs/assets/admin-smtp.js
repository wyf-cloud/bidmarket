/* SMTP uses a privileged Edge Function, never the public site_settings table. */
import { db, DEMO, esc } from './lib.js';

const ERRORS = {
  reauthenticate: '登录状态已过期，请重新登录。',
  admin_only: '仅邮箱已验证且未封禁的管理员可管理 SMTP。',
  origin_denied: '当前站点域名不在 SMTP 管理允许列表中。',
  not_deployed: 'SMTP 管理服务尚未完成部署，请检查 Edge Function 和 Secrets。',
  invalid_settings: '请填写有效的设置，服务器须在允许列表中，端口须为 465 或 587。',
  password_required: '首次配置或修改服务器、端口、用户名时，请填写新的 SMTP 授权码。',
  upstream_error: 'SMTP 设置暂时处理失败，请管理员检查 Supabase 配置和管理令牌。'
};

async function smtpRequest(method, body) {
  const { data, error } = await db.auth.getSession();
  if (error || !data?.session?.access_token) throw new Error(ERRORS.reauthenticate);
  const cfg = window.__SUPABASE__;
  let res;
  try {
    res = await fetch(`${cfg.url.replace(/\/+$/, '')}/functions/v1/admin-auth-smtp`, {
      method, cache: 'no-store', redirect: 'error',
      headers: { Authorization: `Bearer ${data.session.access_token}`, apikey: cfg.anonKey,
        ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch { throw new Error('连接 SMTP 管理服务失败，请检查函数部署和站点域名设置。'); }
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload) {
    throw new Error(ERRORS[payload?.error] || (res.status === 404 ? ERRORS.not_deployed : ERRORS.upstream_error));
  }
  return payload;
}

export async function renderSmtpSettings(panel) {
  if (DEMO) {
    panel.innerHTML = '<h2>发件邮箱 / SMTP</h2><p class="sub">演示模式不保存 SMTP 配置，也不发送邮件。</p>';
    return;
  }
  let settings;
  try { settings = await smtpRequest('GET'); }
  catch (error) {
    panel.innerHTML = `<h2>发件邮箱 / SMTP</h2><div class="alert alert-error">${esc(error.message)}</div>`;
    return;
  }
  const hosts = settings.allowedHosts || [];
  panel.innerHTML = `<h2>发件邮箱 / SMTP</h2>
    <p class="sub">用于发送注册及重置密码验证码。${settings.configured ? '已有 SMTP 设置，是否可投递需实测。' : '尚未配置 SMTP。'}</p>
    <div id="smtp-result" aria-live="polite"></div>
    <form id="smtp-form" autocomplete="off">
      <div class="row">
        <div class="field"><label for="smtp-host">SMTP 服务器</label>
          <select id="smtp-host" name="host" required>
            <option value="">请选择发信服务</option>
            ${hosts.map(host => `<option value="${esc(host)}" ${settings.host.toLowerCase() === host ? 'selected' : ''}>${esc(host)}</option>`).join('')}
          </select></div>
        <div class="field"><label for="smtp-port">SMTP 端口</label>
          <select id="smtp-port" name="port" required>
            <option value="587" ${settings.port === '465' ? '' : 'selected'}>587 · STARTTLS</option>
            <option value="465" ${settings.port === '465' ? 'selected' : ''}>465 · TLS</option>
          </select></div>
      </div>
      <div class="row">
        <div class="field"><label for="smtp-username">SMTP 用户名</label>
          <input id="smtp-username" name="username" maxlength="254" required value="${esc(settings.username)}"></div>
        <div class="field"><label for="smtp-password">SMTP 授权码 / 密码</label>
          <input id="smtp-password" name="password" type="password" maxlength="512" autocomplete="new-password"
            ${settings.configured ? '' : 'required'} placeholder="${settings.configured ? '留空保留现有授权码' : '填写邮件服务商提供的授权码'}"></div>
      </div>
      <div class="row">
        <div class="field"><label for="smtp-email">发件邮箱</label>
          <input id="smtp-email" name="senderEmail" type="email" maxlength="254" required value="${esc(settings.senderEmail)}"></div>
        <div class="field"><label for="smtp-name">发件人名称</label>
          <input id="smtp-name" name="senderName" maxlength="80" required value="${esc(settings.senderName || '标书报价平台')}"></div>
      </div>
      <p class="hint">授权码只写不回显。保存后，请用自己的测试邮箱走一遍注册，确认邮件能收到且验证码可用。</p>
      <button class="btn btn-primary" type="submit">保存 SMTP 配置</button>
    </form>`;
  const form = panel.querySelector('#smtp-form');
  const result = panel.querySelector('#smtp-result');
  const submit = form.querySelector('[type="submit"]');
  form.onsubmit = async (event) => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(form));
    submit.disabled = true;
    try {
      await smtpRequest('PATCH', fields);
      form.elements.password.required = false;
      result.innerHTML = '<div class="alert alert-info">SMTP 设置已保存，请用测试邮箱验证实际投递。</div>';
    } catch (error) {
      result.innerHTML = `<div class="alert alert-error">${esc(error.message)}</div>`;
    } finally {
      form.elements.password.value = '';
      submit.disabled = false;
    }
  };
}
