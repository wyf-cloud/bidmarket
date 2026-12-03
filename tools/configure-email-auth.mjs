// Auth policy for this site; SMTP credentials are managed separately. See supabase/maintenance/email-registration-rollout.md.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function buildEmailPolicy({ freeze = false, siteUrl } = {}) {
  return {
    external_email_enabled: true, external_phone_enabled: false,
    external_anonymous_users_enabled: false, external_email_magic_link_disabled: true,
    saml_enabled: false, custom_oauth_enabled: false, security_manual_linking_enabled: false,
    disable_signup: freeze, mailer_autoconfirm: false, password_min_length: 8,
    mailer_otp_length: 6, mailer_otp_exp: 600, smtp_max_frequency: 60, rate_limit_verify: 60,
    ...(siteUrl && { site_url: siteUrl }),
    mailer_subjects_confirmation: '【标书报价平台】注册验证码',
    mailer_subjects_recovery: '【标书报价平台】密码重置验证码',
    ...Object.fromEntries(['confirmation', 'recovery'].map(kind => [
      `mailer_templates_${kind}_content`, readFileSync(new URL(`../supabase/auth-templates/${kind}.html`, import.meta.url), 'utf8')
    ]))
  };
}

async function main() {
  const mode = process.argv[2] || '--plan';
  if (!['--plan', '--freeze', '--open', '--check'].includes(mode) || process.argv.length > 3) {
    throw new Error('用法：node tools/configure-email-auth.mjs [--plan | --freeze | --open | --check]');
  }
  if (mode === '--plan') {
    console.log('默认只展示配置，不访问远端。--freeze 应用并关闭注册；--open 应用并开放注册。');
    console.log(JSON.stringify(buildEmailPolicy({ freeze: true }), null, 2));
    return;
  }
  const ref = process.env.SUPABASE_PROJECT_REF;
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  if (!/^[a-z0-9]{20}$/.test(ref || '') || !token) throw new Error('需要 SUPABASE_PROJECT_REF 和 SUPABASE_ACCESS_TOKEN。');
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const url = `https://api.supabase.com/v1/projects/${ref}/config/auth`;
  async function authConfig(method, body) {
    const response = await fetch(url, { method, headers, redirect: 'error', signal: AbortSignal.timeout(15_000), body: body && JSON.stringify(body) });
    if (!response.ok) throw new Error(`Auth 配置 ${method} 失败（HTTP ${response.status}，项目 ${ref}）。`);
    return method === 'GET' ? await response.json() : undefined;
  }
  let config = await authConfig('GET');
  // These booleans represent built-in OAuth and Web3 login providers, not Email, Phone or mail settings.
  const otherProviders = Object.keys(config).filter(key => /^external_(?!email_|phone_|anonymous_users_)[a-z0-9_]+_enabled$/.test(key));
  const forbidden = Object.fromEntries(otherProviders.filter(key => config[key] === true).map(key => [key, false]));
  const hasSmtp = () => Boolean(config.smtp_host && config.smtp_port && config.smtp_user && config.smtp_admin_email);
  let siteUrl = '';
  if (mode !== '--check') {
    let site;
    try { site = new URL(process.env.BIDMARKET_SITE_URL || ''); } catch { /* validate below */ }
    if (site?.protocol !== 'https:' || site.hash || site.search || site.username || site.password) {
      throw new Error('请设置 BIDMARKET_SITE_URL 为正式站点的 HTTPS 首页 URL（可包含路径）。');
    }
    siteUrl = site.href;
    if (mode === '--open' && !hasSmtp()) throw new Error('请先填写自定义 SMTP，并在隔离环境实测邮件。');
    await authConfig('PATCH', { ...buildEmailPolicy({ freeze: mode === '--freeze', siteUrl }), ...forbidden });
    config = await authConfig('GET');
  }
  const expected = buildEmailPolicy({ freeze: mode === '--freeze' || (mode === '--check' && config.disable_signup === true), siteUrl });
  const mismatches = Object.entries({ ...expected, ...forbidden })
    .filter(([key, value]) => config[key] !== value).map(([key]) => key);
  console.log(`项目 ${ref}：注册${config.disable_signup ? '关闭' : '开放'}；自定义 SMTP ${hasSmtp() ? '已录入（投递须实测）' : '未配置'}。`);
  if (mismatches.length) throw new Error(`以下设置未达到预期：${mismatches.join(', ')}`);
  if (mode !== '--freeze' && !hasSmtp()) throw new Error('自定义 SMTP 未配置。');
  console.log('邮箱验证码配置核验通过。');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
