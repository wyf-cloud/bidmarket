import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startDemoServer } from './preview-game.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { server, url } = await startDemoServer();
const origin = new URL(url).origin;
const errors = [];
let browser;
async function ready(page, hash) {
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/' + hash);
  await page.getByRole('button', { name: '已阅读，继续' }).click();
}
const getUser = page => page.evaluate(async () => (await import('/assets/lib.js')).state.session?.user?.email || null);

try {
  browser = await chromium.launch({ executablePath: process.env.GAME_CHROME || undefined });
  const page = await browser.newPage({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
  await page.clock.install();
  await ready(page, '#/register');
  await page.evaluate(async () => (await import('/assets/lib.js')).signOut());
  const submit = page.getByRole('button', { name: '发送注册验证码' });
  const fill = async (email) => {
    await page.getByLabel('注册邮箱').fill(email);
  };
  await fill('13800138000');
  await submit.click();
  assert.ok(await submit.isVisible());
  assert.equal(await page.getByLabel('注册邮箱').evaluate(el => el.validity.valid), false);
  assert.equal(await getUser(page), null);

  await fill('switch@example.org');
  await submit.click();
  await page.getByText('验证邮箱：switch@example.org').waitFor();
  assert.equal(await getUser(page), null);
  await page.getByRole('button', { name: '更换邮箱' }).click();
  assert.ok(await page.getByLabel('注册邮箱').isVisible());
  assert.equal(await page.getByLabel('密码', { exact: true }).isVisible(), false);

  await fill('Tester@Example.org');
  await submit.click();
  await page.getByText('验证邮箱：tester@example.org').waitFor();
  const otp = page.getByLabel('邮箱验证码');
  const resend = page.locator('[data-otp-resend]');
  assert.ok(await resend.isDisabled());
  await page.clock.fastForward(61_000);
  assert.ok(await resend.isEnabled());
  await resend.click();
  await otp.fill('000000');
  await page.getByRole('button', { name: '验证邮箱', exact: true }).click();
  await page.getByText('验证码错误或已过期', { exact: false }).waitFor();
  assert.equal(await getUser(page), null);
  await page.clock.fastForward(601_000);
  await otp.fill('123456');
  await page.getByRole('button', { name: '验证邮箱', exact: true }).click();
  await page.getByText('验证码错误或已过期', { exact: false }).waitFor();
  assert.equal(await getUser(page), null);
  await resend.click();
  await otp.fill('123456');
  await page.getByRole('button', { name: '验证邮箱', exact: true }).click();
  await page.getByRole('button', { name: '完成注册' }).waitFor();
  assert.equal(await getUser(page), 'tester@example.org');
  await page.getByLabel('昵称').fill('站点测试');
  await page.getByLabel('密码', { exact: true }).fill('BrowserTest!9');
  await page.getByRole('button', { name: '完成注册' }).click();
  await page.waitForURL('**/#/tasks');
  assert.equal(await page.evaluate(async () => (await import('/assets/lib.js')).state.profile?.nickname), '站点测试');
  assert.ok(await page.evaluate(async () => {
    const { db } = await import('/assets/lib.js');
    return (await db.auth.verifyOtp({ email: 'tester@example.org', token: '123456', type: 'signup' })).error;
  }));
  console.log('通过：移动端拒绝手机号，未验证不登录；更换邮箱、重发冷却、错码、过期与重复使用均按预期。');

  await page.evaluate(async () => {
    const { signOut } = await import('/assets/lib.js');
    await signOut(); location.hash = '#/login';
  });
  await page.getByLabel('邮箱', { exact: true }).fill('tester@example.org');
  await page.getByLabel('密码', { exact: true }).fill('BrowserTest!9');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await page.waitForURL('**/#/me');
  await page.evaluate(async () => {
    const { signOut } = await import('/assets/lib.js');
    await signOut(); location.hash = '#/reset';
  });
  await page.getByLabel('注册邮箱').fill('tester@example.org');
  await page.getByRole('button', { name: '发送重置验证码' }).click();
  await page.getByLabel('邮箱验证码').fill('123456');
  await page.getByRole('button', { name: '验证并设置新密码' }).click();
  await page.getByRole('heading', { name: '修改密码' }).waitFor();
  await page.locator('#pwd-form [name=password]').fill('NewPassword99');
  await page.locator('#pwd-form [name=password2]').fill('NewPassword99');
  await page.getByRole('button', { name: '更新密码' }).click();
  await page.getByText('密码已更新').waitFor();
  console.log('通过：注册后可用邮箱登录，找回密码需验证邮箱，验证后可设置新密码。');

  const admin = await browser.newPage();
  const saves = [];
  await admin.route('**/assets/config.js', route => route.fulfill({ contentType: 'application/javascript', body: 'window.__SUPABASE__={url: location.origin, anonKey:"test-key"}' }));
  await admin.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm', route => route.fulfill({
    contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' },
    body: `const { createDemoClient } = await import('${origin}/assets/demo.js');
      export function createClient() { const client = createDemoClient(); const session = client.auth.getSession.bind(client.auth);
        client.auth.getSession = async () => { const r = await session(); if(r.data.session) r.data.session.access_token = 'test-jwt'; return r; };
        const from = client.from.bind(client);
        client.from = table => {
          if (table === 'site_settings') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 1 }, error: null }) }) }) };
          if (table === 'announcements') return { select: () => ({ order: async () => ({ data: [], error: null }) }) };
          return from(table);
        };
        return client; }`
  }));
  await admin.route('**/functions/v1/admin-auth-smtp', async (route) => {
    if (route.request().method() === 'PATCH') {
      saves.push({ body: route.request().postDataJSON(), headers: route.request().headers() });
      return route.fulfill({ json: { saved: true } });
    }
    return route.fulfill({ json: { host: 'smtp.example.org', port: '587', username: 'user@example.org', senderEmail: 'user@example.org', senderName: '标书平台', configured: true, allowedHosts: ['smtp.example.org'] } });
  });
  await ready(admin, '#/admin?tab=settings');
  const password = admin.getByLabel('SMTP 授权码 / 密码');
  assert.equal(await password.inputValue(), '');
  await password.fill('Temp-smtp-credential');
  await admin.getByLabel('SMTP 端口').selectOption('465');
  await admin.getByRole('button', { name: '保存 SMTP 配置' }).click();
  await admin.getByText('SMTP 设置已保存', { exact: false }).waitFor();
  assert.equal(await password.inputValue(), '');
  assert.deepEqual(saves[0].body, { host: 'smtp.example.org', port: '465', username: 'user@example.org', senderEmail: 'user@example.org', senderName: '标书平台', password: 'Temp-smtp-credential' });
  assert.equal(saves[0].headers.authorization, 'Bearer test-jwt');
  await admin.getByRole('heading', { name: '首页文案' }).waitFor();
  await admin.getByRole('heading', { name: '公告条目（0）' }).waitFor();
  assert.deepEqual(errors, []);
  console.log('通过：管理员 SMTP 表单读取、保存、密码不回填，原有设置仍显示；浏览器未出现脚本错误。');
} finally {
  await browser?.close();
  await new Promise(done => server.close(done));
}
