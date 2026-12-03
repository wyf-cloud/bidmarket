#!/usr/bin/env node
/**
 * 端到端冒烟测试：真实注册两个账号，把一个任务从发布走到互评
 *
 * 显式指定测试环境的 BIDMARKET_SMOKE_URL、BIDMARKET_SMOKE_KEY 和三个测试邮箱。
 *   node tools/smoke.mjs
 *
 * 需操作员输入邮件中收到的验证码；会创建 2 个测试用户及关联业务数据。
 * 测完可在测试项目的 Supabase → Authentication → Users 中删除这两个测试用户，
 * 相关任务/报价/消息/评价会级联删除。
 */
import { createInterface } from 'node:readline/promises';
import { randomBytes } from 'node:crypto';

const URL_BASE = (process.env.BIDMARKET_SMOKE_URL || '').replace(/\/+$/, '');
const KEY = process.env.BIDMARKET_SMOKE_KEY;
const emailA = process.env.BIDMARKET_SMOKE_EMAIL_A;
const emailB = process.env.BIDMARKET_SMOKE_EMAIL_B;
const adminEmail = process.env.BIDMARKET_SMOKE_ADMIN_EMAIL;
const adminPassword = process.env.BIDMARKET_SMOKE_ADMIN_PASSWORD;
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(URL_BASE) || !KEY || !emailA || !emailB || !adminEmail || !adminPassword ||
    new Set([emailA, emailB, adminEmail].map(e => e.toLowerCase())).size !== 3) {
  console.error('请显式填写测试项目的 BIDMARKET_SMOKE_URL / KEY / EMAIL_A / EMAIL_B / ADMIN_EMAIL / ADMIN_PASSWORD，三个邮箱须不同。');
  process.exit(1);
}

const stamp = Date.now().toString(36);
const PASS = 'Smoke1!' + randomBytes(16).toString('hex');
const TEMP_PASS = 'Stage1!' + randomBytes(16).toString('hex');

const results = [];
const step = (ok, name, detail = '') => {
  results.push({ ok, name });
  console.log(`${ok ? '[通过]' : '[失败]'} ${name}${detail ? '  ' + detail : ''}`);
};

async function call(path, { method = 'GET', token, body, prefer } = {}) {
  const headers = {
    apikey: KEY,
    'Content-Type': 'application/json'
  };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (prefer) headers.Prefer = prefer;

  const res = await fetch(URL_BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text.slice(0, 300) }; }
  return { status: res.status, json };
}

async function signup(email) {
  const r = await call('/auth/v1/signup', {
    method: 'POST',
    body: { email, password: TEMP_PASS }
  });
  return r;
}

async function signupAndVerify(terminal, email, nickname) {
  const r = await signup(email);
  if (r.status >= 300 || r.json?.access_token || r.json?.session || !r.json?.id) {
    throw new Error(`验证码发送未通过（HTTP ${r.status}），或项目未要求邮箱确认。`);
  }
  const login = await call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password: TEMP_PASS } });
  if (login.status < 400 || login.json?.access_token) throw new Error('未验证邮箱已能登录。');
  const profile = await call(`/rest/v1/profiles?select=id&id=eq.${r.json.id}`);
  if (profile.status !== 200 || !Array.isArray(profile.json) || profile.json.length) throw new Error('未验证邮箱已出现站点资料。');
  const token = (await terminal.question(`请输入 ${email} 收到的 6 位注册验证码：`)).trim();
  if (!/^[0-9]{6}$/.test(token)) throw new Error('验证码格式错误。');
  const verified = await call('/auth/v1/verify', { method: 'POST', body: { email, token, type: 'signup' } });
  if (!verified.json?.access_token || !verified.json?.user?.email_confirmed_at) throw new Error(`邮箱验证失败（HTTP ${verified.status}）。`);
  const previous = await call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password: TEMP_PASS } });
  if (previous.status < 400 || previous.json?.access_token) throw new Error('验证前提供的密码在验证后被保留。');
  const changed = await call('/auth/v1/user', { method: 'PUT', token: verified.json.access_token, body: { password: PASS } });
  if (changed.status !== 200) throw new Error(`设置验证后密码失败（HTTP ${changed.status}）。`);
  const profileUpdate = await call(`/rest/v1/profiles?id=eq.${verified.json.user.id}`, {
    method: 'PATCH', token: verified.json.access_token, prefer: 'return=representation', body: { nickname }
  });
  if (profileUpdate.json?.[0]?.nickname !== nickname) throw new Error('写入验证后昵称失败。');
  const loginAfter = await call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password: PASS } });
  if (!loginAfter.json?.access_token) throw new Error('验证后设置的密码登录失败。');
  step(true, '验证码校验、禁止验证前密码登录和设定正式密码', email);
  return verified.json;
}

async function main() {
  console.log('测试项目：' + URL_BASE + '\n');
  const admin = await call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: adminEmail, password: adminPassword } });
  if (!admin.json?.access_token) throw new Error(`测试管理员登录失败（HTTP ${admin.status}）。`);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  let sa, sb;
  try {
    sa = await signupAndVerify(terminal, emailA, '冒烟-需求方');
    sb = await signupAndVerify(terminal, emailB, '冒烟-服务方');
  } finally { terminal.close(); }
  const tokenA = sa.access_token;
  const tokenB = sb.access_token;
  const uidA = sa.user.id;
  const uidB = sb.user.id;

  // 触发器是否建了资料行
  const pa = await call(`/rest/v1/profiles?select=id,nickname&id=eq.${uidA}`, { token: tokenA });
  step(Array.isArray(pa.json) && pa.json.length === 1, '注册触发器生成 profiles 行',
    Array.isArray(pa.json) && pa.json[0] ? pa.json[0].nickname : '');

  // A 发任务
  const task = await call('/rest/v1/tasks', {
    method: 'POST',
    token: tokenA,
    prefer: 'return=representation',
    body: {
      owner_id: uidA,
      title: `【冒烟】标书编制 ${stamp}`,
      category: '其他',
      budget_min: 1000,
      budget_max: 2000,
      description: '自动冒烟测试任务，可删除。'
    }
  });
  if (task.status >= 300) { step(false, '发布任务', JSON.stringify(task.json).slice(0, 200)); return done(); }
  const taskId = task.json[0].id;
  step(true, '发布任务', taskId.slice(0, 8));

  const approve = await call('/rest/v1/rpc/approve_task', {
    method: 'POST', token: admin.json.access_token, body: { p_task: taskId }
  });
  if (approve.status >= 300) { step(false, '管理员审核任务', `HTTP ${approve.status}`); return done(); }
  step(true, '管理员审核任务');

  // B 能看到
  const list = await call('/rest/v1/tasks?select=id&status=eq.open', { token: tokenB });
  step(Array.isArray(list.json) && list.json.some(x => x.id === taskId), 'B 在任务大厅看到该任务');

  // B 报价
  const bid = await call('/rest/v1/bids', {
    method: 'POST',
    token: tokenB,
    prefer: 'return=representation',
    body: { task_id: taskId, provider_id: uidB, amount: 1500, eta_days: 2, plan: '冒烟测试方案' }
  });
  if (bid.status >= 300) { step(false, '提交报价', JSON.stringify(bid.json).slice(0, 200)); return done(); }
  const bidId = bid.json[0].id;
  step(true, '提交报价', bidId.slice(0, 8));

  // A 能看报价，B 看不到别的（这里只看 A）
  const bidsA = await call(`/rest/v1/bids?select=id&task_id=eq.${taskId}`, { token: tokenA });
  step(Array.isArray(bidsA.json) && bidsA.json.length === 1, '发布方能查看报价');

  // A 选定
  const acc = await call('/rest/v1/rpc/accept_bid', { method: 'POST', token: tokenA, body: { p_bid_id: bidId } });
  step(acc.status < 300, '选定报价 accept_bid', acc.status >= 300 ? JSON.stringify(acc.json).slice(0, 160) : '');

  // B 标记交付
  const del = await call('/rest/v1/rpc/mark_delivered', { method: 'POST', token: tokenB, body: { p_task: taskId } });
  step(del.status < 300, '标记交付 mark_delivered', del.status >= 300 ? JSON.stringify(del.json).slice(0, 160) : '');

  // A 确认完成
  const fin = await call('/rest/v1/rpc/confirm_complete', { method: 'POST', token: tokenA, body: { p_task: taskId } });
  step(fin.status < 300, '确认完成 confirm_complete', fin.status >= 300 ? JSON.stringify(fin.json).slice(0, 160) : '');

  // 互评
  const rv = await call('/rest/v1/rpc/submit_review', {
    method: 'POST', token: tokenA, body: { p_task: taskId, p_score: 5, p_body: '冒烟测试评价' }
  });
  step(rv.status < 300, '提交评价 submit_review', rv.status >= 300 ? JSON.stringify(rv.json).slice(0, 160) : '');

  // 评分是否更新
  const pr = await call(`/rest/v1/profiles?select=rating&id=eq.${uidB}`, { token: tokenA });
  step(Array.isArray(pr.json) && Number(pr.json[0].rating) === 5, '评分自动累计', pr.json ? String(pr.json[0].rating) : '');

  // 通知是否生成
  const nt = await call('/rest/v1/notifications?select=id&limit=5', { token: tokenB });
  step(Array.isArray(nt.json) && nt.json.length > 0, '通知触发器写入', (nt.json || []).length + ' 条');

  // 消息
  const msg = await call('/rest/v1/messages', {
    method: 'POST', token: tokenB, prefer: 'return=representation',
    body: { task_id: taskId, sender_id: uidB, body: '冒烟测试消息' }
  });
  step(msg.status < 300, '发送站内消息', msg.status >= 300 ? JSON.stringify(msg.json).slice(0, 160) : '');

  // 越权检查：B 不该能删 A 的任务
  const bad = await call(`/rest/v1/tasks?id=eq.${taskId}`, { method: 'DELETE', token: tokenB });
  const stillThere = await call(`/rest/v1/tasks?select=id&id=eq.${taskId}`, { token: tokenA });
  step(Array.isArray(stillThere.json) && stillThere.json.length === 1, '越权删除被 RLS 拒绝');

  done();
}

function done() {
  const bad = results.filter(r => !r.ok);
  console.log('\n----------------------------------------');
  console.log(bad.length ? `${bad.length} 项失败，共 ${results.length} 项` : `全部通过（${results.length} 项）`);
  if (bad.length) bad.forEach(r => console.log(' - ' + r.name));
  else console.log('\n测试数据可以保留，也可以在 Authentication → Users 删掉本次提供的两个测试邮箱账号。');
  process.exitCode = bad.length ? 1 : 0;
}

main().catch(e => { console.error(e); process.exitCode = 1; });
