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

  assert.ok(await page.evaluate(async () => {
    const { db } = await import('/assets/lib.js');
    return (await db.rpc('admin_list_users')).error;
  }));
  await page.evaluate(() => { location.hash = '#/admin?tab=users'; });
  await page.getByRole('heading', { name: '无权访问' }).waitFor();
  assert.equal(await page.getByRole('columnheader', { name: '注册邮箱' }).count(), 0);

  const admin = await browser.newPage();
  const saves = [];
  await admin.route('**/assets/config.js', route => route.fulfill({ contentType: 'application/javascript', body: 'window.__SUPABASE__={url: location.origin, anonKey:"test-key"}' }));
  await admin.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm', route => route.fulfill({
    contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' },
    body: `const { createDemoClient } = await import('${origin}/assets/demo.js');
      export function createClient() { const client = createDemoClient(); const session = client.auth.getSession.bind(client.auth);
        let cachedAdmin;
        client.auth.getSession = async () => { const r = await session(); if(r.data.session) { r.data.session.access_token = 'test-jwt'; cachedAdmin ||= r.data.session; } return r; };
        const signIn = client.auth.signInWithPassword.bind(client.auth);
        client.auth.signInWithPassword = async ({ email, password }) => {
          if (email !== 'admin@example.org' || password !== 'fake-admin-test-password') return signIn({ email, password });
          return { data: { session: cachedAdmin } };
        };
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
  const reviewSaves = [];
  await admin.route('**/functions/v1/review-mail', async route => {
    if (route.request().method() === 'POST') {
      reviewSaves.push({ body: route.request().postDataJSON(), headers: route.request().headers() });
      return reviewSaves.length === 1
        ? route.fulfill({ status: 502, json: { error: 'smtp_failed' } })
        : route.fulfill({ json: { configured: true, sender: 'sender@qq.com', recipient: 'admin@example.org' } });
    }
    return route.fulfill({ json: { configured: false, sender: 'sender@qq.com', recipient: 'admin@example.org' } });
  });
  await ready(admin, '#/admin?tab=users');
  await admin.getByRole('columnheader', { name: '注册邮箱' }).waitFor();
  const userRow = admin.getByRole('row').filter({ hasText: '王工' });
  assert.equal(await userRow.locator('td').nth(1).textContent(), 'wang@example.com');
  assert.ok(await userRow.getByText('wang_bid · 137****0003').isVisible());
  await userRow.getByRole('button', { name: '认证', exact: true }).click();
  await userRow.getByRole('button', { name: '取消认证' }).waitFor();
  await userRow.getByRole('button', { name: '封禁', exact: true }).click();
  await admin.locator('#dialog').getByRole('button', { name: '封禁', exact: true }).click();
  await userRow.getByRole('button', { name: '解封' }).waitFor();
  await userRow.getByRole('button', { name: '解封' }).click();
  await userRow.getByRole('button', { name: '封禁', exact: true }).waitFor();
  await admin.setViewportSize({ width: 393, height: 852 });
  assert.ok(await admin.locator('.admin-users-scroll').evaluate(el => {
    el.scrollLeft = el.scrollWidth;
    return el.scrollLeft > 0 && document.documentElement.scrollWidth <= innerWidth;
  }));
  await admin.setViewportSize({ width: 1280, height: 720 });
  console.log('通过：管理员可见独立注册邮箱列，保留认证和封禁操作；窄屏仅表格横向滚动；普通用户无权查看。');

  await admin.getByRole('button', { name: '设置', exact: true }).click();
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
  const reviewPanel = admin.locator('#review-mail-panel');
  const reviewPassword = reviewPanel.getByLabel('审核邮件 SMTP 授权码');
  const reviewSave = reviewPanel.getByRole('button', { name: '试发并保存审核通知' });
  assert.equal(await reviewPanel.getByLabel('QQ 发件邮箱').inputValue(), 'sender@qq.com');
  assert.equal(await reviewPassword.inputValue(), '');
  await reviewPassword.fill('MockReviewCode');
  await reviewSave.click();
  await reviewPanel.getByText('试发未成功', { exact: false }).waitFor();
  assert.equal(await reviewPanel.getByText('未启用', { exact: true }).count(), 1);
  assert.equal(await reviewPassword.inputValue(), '');
  await reviewPassword.fill('MockReviewCode');
  await reviewSave.click();
  await reviewPanel.getByText('审核通知设置已保存', { exact: false }).waitFor();
  assert.equal(await reviewPanel.getByText('已启用', { exact: true }).count(), 1);
  assert.equal(await reviewPassword.inputValue(), '');
  assert.equal(reviewSaves.length, 2);
  assert.deepEqual(reviewSaves[1].body, { sender: 'sender@qq.com', password: 'MockReviewCode' });
  assert.equal(reviewSaves[1].headers.authorization, 'Bearer test-jwt');
  assert.equal(saves.length, 1);
  await admin.evaluate(() => { location.hash = '#/admin?tab=pending'; });
  await admin.locator('[data-atab="pending"].active').waitFor();
  await admin.evaluate(() => { location.hash = '#/admin?tab=pending-jobs'; });
  await admin.locator('[data-atab="pending-jobs"].active').waitFor();
  console.log('通过：审核通知配置试发失败保持未启用、保存成功才启用、清除输入框；两类审核页链接正确且不影响原 SMTP 设置。');
  await admin.evaluate(() => { location.hash = '#/'; });
  await admin.waitForURL(url => url.hash === '#/');
  await admin.evaluate(async () => {
    const { signOut } = await import('/assets/lib.js');
    await signOut(); location.hash = '#/admin?tab=pending-jobs';
  });
  await admin.waitForURL(url => url.hash === '#/login?review=pending-jobs');
  await admin.getByLabel('邮箱', { exact: true }).fill('admin@example.org');
  await admin.getByLabel('密码', { exact: true }).fill('fake-admin-test-password');
  await admin.getByRole('button', { name: '登录', exact: true }).click();
  await admin.locator('[data-atab="pending-jobs"].active').waitFor();
  console.log('通过：未登录管理员打开审核邮件链接，登录后自动返回岗位审核页。');
  assert.deepEqual(errors, []);
  console.log('通过：管理员 SMTP 表单读取、保存、密码不回填，原有设置仍显示；浏览器未出现脚本错误。');
} finally {
  await browser?.close();
  await new Promise(done => server.close(done));
}
