/* ============================================================
   页面：注册 / 登录 / 找回密码 / 我的 / 设置 / 通知
   ============================================================ */
import {
  db, state, DEMO, esc, toast, zhError, normalizeEmail, currentUid, loadProfile,
  refreshUnread, needLogin, signOut, dateText, timeText, fullTime,
  TASK_STATUS, BID_STATUS, APP_STATUS, JOB_STATUS, money, stars, salaryFull, employerName
} from './lib.js';
import { taskCard, jobCard, empty, renderHeader, ratingLine } from './ui.js';

const app = () => document.getElementById('app');

async function afterAuth() {
  await loadProfile();
  await refreshUnread();
  renderHeader();
}

const OTP_WAIT = 60;

function authNotice(box, message, error = false) {
  box.innerHTML = `<div class="alert alert-${error ? 'error' : 'info'}">${esc(message)}</div>`;
}

function codeForm(id, action) {
  return `<form id="${id}" hidden>
    <p class="sub" data-otp-email></p>
    <div class="field"><label for="${id}-code">邮箱验证码</label>
      <input id="${id}-code" name="token" required type="text" inputmode="numeric"
             autocomplete="one-time-code" minlength="6" maxlength="6" pattern="[0-9]{6}" placeholder="6 位数字">
    </div>
    <button class="btn btn-primary btn-block" type="submit">${action}</button>
    <div class="row" style="margin-top:12px">
      <button type="button" class="btn btn-ghost" data-otp-resend>重新发送</button>
      <button type="button" class="btn btn-ghost" data-otp-change>更换邮箱</button>
    </div>
  </form>`;
}

function bindEmailOtp({ id, mode, send, resend, verified }) {
  const initial = document.getElementById(`${id}-form`);
  const code = document.getElementById(`${id}-otp`);
  const message = document.getElementById(`${id}-msg`);
  const resendButton = code.querySelector('[data-otp-resend]');
  const changeButton = code.querySelector('[data-otp-change]');
  const initialButton = initial.querySelector('[type="submit"]');
  const confirmButton = code.querySelector('[type="submit"]');
  let email = '', nextSend = 0, timer, busy = false;
  const hideTimer = new MutationObserver(() => {
    if (!initial.isConnected) { clearInterval(timer); hideTimer.disconnect(); }
  });
  hideTimer.observe(app(), { childList: true });
  const updateButtons = () => {
    const wait = Math.max(0, Math.ceil((nextSend - Date.now()) / 1000));
    initialButton.disabled = confirmButton.disabled = changeButton.disabled = busy;
    resendButton.disabled = busy || wait > 0;
    resendButton.textContent = wait ? `${wait} 秒后重发` : '重新发送';
    if (wait === 0) clearInterval(timer);
  };
  const startTimer = () => {
    nextSend = Date.now() + OTP_WAIT * 1000;
    clearInterval(timer);
    timer = setInterval(updateButtons, 250);
  };
  async function run(fn) {
    if (busy) return;
    busy = true;
    updateButtons();
    try { await fn(); }
    catch (error) { authNotice(message, zhError(error?.message), true); }
    finally { busy = false; updateButtons(); }
  }
  function sent() {
    authNotice(message, DEMO
      ? '演示模式：验证码为 123456，不会发送真实邮件。'
      : '如果该邮箱可办理此操作，验证码会发到邮箱，10 分钟内有效。没收到时请检查垃圾邮件。');
    startTimer();
    code.elements.token.value = '';
    code.elements.token.focus();
  }

  initial.onsubmit = (event) => {
    event.preventDefault();
    return run(async () => {
      const values = new FormData(initial);
      const address = normalizeEmail(values.get('email'));
      if (!address) throw new Error('请输入有效的邮箱地址');
      await send(address, values);
      if (!initial.isConnected) return;
      email = address;
      code.querySelector('[data-otp-email]').textContent = `验证邮箱：${email}`;
      initial.hidden = true;
      code.hidden = false;
      sent();
    });
  };
  resendButton.onclick = () => run(async () => {
    if (Date.now() < nextSend) return;
    await resend(email);
    sent();
  });
  changeButton.onclick = () => {
    clearInterval(timer);
    code.reset();
    code.hidden = true;
    initial.hidden = false;
    message.innerHTML = '';
    initial.elements.email.focus();
  };
  code.onsubmit = (event) => {
    event.preventDefault();
    return run(async () => {
      const token = code.elements.token.value.trim();
      if (!/^[0-9]{6}$/.test(token)) throw new Error('请输入 6 位数字验证码');
      const { data, error } = await db.auth.verifyOtp({ email, token, type: mode });
      if (error || !data?.session || !data.session.user?.email_confirmed_at) {
        throw error || new Error('验证码未通过，请重新获取后再试');
      }
      if (!code.isConnected) return;
      await verified(data.session);
    });
  };
}

/* ============================================================
   注册
   ============================================================ */
export function viewRegister() {
  app().innerHTML = `
    <div class="panel narrow">
      <h2>邮箱注册</h2>
      <p class="sub">使用能收信的邮箱。输入邮件中的 6 位验证码后，账号才会开通。</p>
      <div id="reg-msg" aria-live="polite"></div>
      <form id="reg-form">
        <div class="field"><label for="reg-email">注册邮箱</label>
          <input id="reg-email" name="email" type="email" required maxlength="254" autocomplete="email" placeholder="name@domain.com"></div>
        <button class="btn btn-primary btn-block" type="submit">发送注册验证码</button>
      </form>
      ${codeForm('reg-otp', '验证邮箱')}
      <p id="reg-login-link" class="muted small" style="margin-top:16px">已有账号？<a href="#/login">去登录</a></p>
      <form id="reg-finish" hidden>
        <p class="sub">邮箱验证成功。请设置昵称和登录密码。</p>
        <div class="field"><label for="reg-nickname">昵称</label>
          <input id="reg-nickname" name="nickname" required maxlength="20" autocomplete="nickname" placeholder="展示在任务和报价里"></div>
        <div class="field"><label for="reg-password">密码</label>
          <input id="reg-password" name="password" type="password" required minlength="8" autocomplete="new-password" placeholder="至少 8 位"></div>
        <button class="btn btn-primary btn-block" type="submit">完成注册</button>
        <p class="hint">如果离开后还没设置密码，可在登录页通过「找回密码」继续。</p>
      </form>
    </div>`;
  const finish = document.getElementById('reg-finish');
  const message = document.getElementById('reg-msg');
  let verifiedId;
  finish.onsubmit = async (event) => {
    event.preventDefault();
    const button = finish.querySelector('[type="submit"]');
    const values = new FormData(finish);
    const nickname = String(values.get('nickname')).trim();
    if (!nickname) return authNotice(message, '请填写昵称', true);
    if (!verifiedId || verifiedId !== currentUid()) {
      return authNotice(message, '登录状态已失效，请通过找回密码重新验证邮箱。', true);
    }
    if (button.disabled) return;
    button.disabled = true;
    try {
      const { error: profileError } = await db.from('profiles').update({ nickname }).eq('id', verifiedId);
      if (profileError) throw profileError;
      const { error: passwordError } = await db.auth.updateUser({ password: String(values.get('password')) });
      if (passwordError) throw passwordError;
      finish.reset();
      await afterAuth();
      if (finish.isConnected) {
        toast('邮箱验证成功，已注册');
        location.hash = '#/tasks';
      }
    } catch (error) { authNotice(message, zhError(error?.message), true); }
    finally { button.disabled = false; }
  };
  bindEmailOtp({ id: 'reg', mode: 'signup',
    async send(email) {
      // Auth requires a password to stage a signup. Use a random temporary one;
      // only a verified email owner chooses the real password and nickname.
      const random = crypto.getRandomValues(new Uint8Array(24));
      const password = 'Aa9!' + [...random].map(n => n.toString(16).padStart(2, '0')).join('');
      const { data, error } = await db.auth.signUp({ email, password });
      if (error) throw error;
      if (data?.session) {
        await db.auth.signOut({ scope: 'local' });
        throw new Error('注册验证配置异常，请联系管理员');
      }
    },
    async resend(email) {
      const { error } = await db.auth.resend({ email, type: 'signup' });
      if (error) throw error;
    },
    async verified(session) {
      state.session = session;
      await afterAuth();
      if (!state.profile) {
        await signOut();
        renderHeader();
        throw new Error('邮箱已验证，但账号资料暂不可用，请联系管理员。');
      }
      if (!finish.isConnected) return;
      verifiedId = session.user.id;
      document.getElementById('reg-otp').hidden = true;
      document.getElementById('reg-login-link').hidden = true;
      message.innerHTML = '';
      finish.hidden = false;
      finish.elements.nickname.focus();
    }
  });
}

/* ============================================================
   登录
   ============================================================ */
export function viewLogin() {
  const reviewTab = new URLSearchParams(location.hash.split('?')[1]).get('review');
  const gotoReview = reviewTab === 'pending' || reviewTab === 'pending-jobs';
  app().innerHTML = `
    <div class="panel narrow">
      <h2>登录</h2>
      <p class="sub">用注册邮箱和密码登录。还没验证邮箱？请前往注册页重新获取验证码。</p>
      <div id="login-err"></div>
      <form id="login-form">
        <div class="field"><label for="login-email">邮箱</label>
          <input id="login-email" name="email" type="email" required maxlength="254" autocomplete="username" placeholder="注册邮箱"></div>
        <div class="field"><label for="login-password">密码</label>
          <input id="login-password" name="password" type="password" required autocomplete="current-password"></div>
        <button class="btn btn-primary btn-block" type="submit">登录</button>
      </form>
      <p class="muted small" style="margin-top:16px">
        忘记密码？<a href="#/reset">找回</a> · 还没有账号？<a href="#/register">去注册</a>
      </p>
    </div>`;

  const form = document.getElementById('login-form');
  const errBox = document.getElementById('login-err');

  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const btn = form.querySelector('button');
    const email = normalizeEmail(fd.get('email'));
    if (!email) { authNotice(errBox, '请输入有效的邮箱地址', true); return; }
    btn.disabled = true;
    const { data, error } = await db.auth.signInWithPassword({
      email,
      password: String(fd.get('password'))
    });
    btn.disabled = false;
    if (error) {
      errBox.innerHTML = `<div class="alert alert-error">${esc(zhError(error.message))}</div>`;
      return;
    }
    state.session = data.session;
    await afterAuth();
    if (!state.profile || !data.session?.user?.email_confirmed_at) {
      await signOut();
      renderHeader();
      authNotice(errBox, '账号尚未开通或资料暂不可用，请确认邮箱验证已完成后再试。', true);
      return;
    }
    toast('已登录');
    location.hash = gotoReview && state.profile.is_admin ? `#/admin?tab=${reviewTab}` : '#/me';
  };
}

/* ============================================================
   找回密码
   ============================================================ */
export function viewReset() {
  app().innerHTML = `
    <div class="panel narrow">
      <h2>找回密码</h2>
      <p class="sub">验证注册邮箱后，即可设置新密码。</p>
      <div id="reset-msg" aria-live="polite"></div>
      <form id="reset-form">
        <div class="field"><label for="reset-email">注册邮箱</label>
          <input id="reset-email" name="email" type="email" required maxlength="254" autocomplete="email" placeholder="注册邮箱"></div>
        <button class="btn btn-primary btn-block" type="submit">发送重置验证码</button>
      </form>
      ${codeForm('reset-otp', '验证并设置新密码')}
      <p class="muted small" style="margin-top:16px"><a href="#/login">返回登录</a></p>
    </div>`;
  const send = async (email) => {
    const { error } = await db.auth.resetPasswordForEmail(email);
    if (error) throw error;
  };
  bindEmailOtp({ id: 'reset', mode: 'recovery', send, resend: send,
    async verified(session) {
      state.session = session;
      await afterAuth();
      location.hash = '#/settings';
    }
  });
}

/* ============================================================
   我的
   ============================================================ */
export async function viewMe() {
  if (!needLogin('请先登录')) return;
  const p = state.profile || {};

  app().innerHTML = `
    <section class="section">
      <div class="section-head">
        <h2>${esc(p.nickname || '我的')}
          ${p.verified ? '<span class="chip">已认证</span>' : ''}
          ${p.banned ? '<span class="chip danger">已被封禁</span>' : ''}
        </h2>
        <div>
          <a class="btn btn-ghost btn-sm" href="#/resume">我的简历</a>
          <a class="btn btn-ghost btn-sm" href="#/settings">资料设置</a>
          <a class="btn btn-primary btn-sm" href="#/publish">发布任务</a>
        </div>
      </div>
      ${p.banned ? '<div class="alert alert-error">账号已被封禁，无法发布任务、报价、投递或发消息。</div>' : ''}
      <div class="profile-strip">
        <span>评分 ${ratingLine(p)}</span>
        ${p.company ? `<span>${esc(p.company)}</span>` : ''}
        <span class="muted small">${esc(p.bio || '还没有填写简介')}</span>
      </div>
      <div class="tabs">
        <button data-tab="published" class="active">我发布的任务</button>
        <button data-tab="bids">我提交的报价</button>
        <button data-tab="taken">我接的单</button>
        <button data-tab="jobs">我发布的岗位</button>
        <button data-tab="apps">我的投递</button>
      </div>
      <div id="me-list"><div class="empty">加载中…</div></div>
    </section>`;

  const listEl = document.getElementById('me-list');
  const tabs = Array.from(document.querySelectorAll('.tabs button'));
  const uid = currentUid();

  async function loadPublished() {
    const { data, error } = await db.from('tasks')
      .select('*, owner:profiles(nickname, verified, rating)')
      .eq('owner_id', uid).order('created_at', { ascending: false });
    if (error) { listEl.innerHTML = empty(zhError(error.message)); return; }
    listEl.innerHTML = data.length
      ? `<div class="task-grid">${data.map(taskCard).join('')}</div>`
      : empty('还没发布过任务。', '<a class="btn btn-primary btn-sm" href="#/publish">去发布</a>');
  }

  async function loadBids(onlyAccepted) {
    let q = db.from('bids')
      .select('*, task:tasks(id,title,status)')
      .eq('provider_id', uid)
      .order('created_at', { ascending: false });
    if (onlyAccepted) q = q.in('status', ['accepted']);
    const { data, error } = await q;
    if (error) { listEl.innerHTML = empty(zhError(error.message)); return; }
    if (!data.length) {
      listEl.innerHTML = empty(onlyAccepted ? '还没有接过单。' : '还没报过价。',
        '<a class="btn btn-ghost btn-sm" href="#/tasks">去任务大厅</a>');
      return;
    }
    listEl.innerHTML = `<div class="task-grid">${data.map(b => `
      <a class="card" href="#/task/${esc(b.task_id)}">
        <div class="task-top">
          <span class="chip">${esc(BID_STATUS[b.status] || b.status)}</span>
          <span class="chip">${esc(b.task ? (TASK_STATUS[b.task.status] || b.task.status) : '—')}</span>
        </div>
        <h3>${esc(b.task ? b.task.title : '任务已不可见')}</h3>
        <div class="task-foot">
          <strong>${money(b.amount)}</strong>
          <span class="muted">${b.eta_days ? b.eta_days + ' 天' : '工期未填'}</span>
        </div>
      </a>`).join('')}</div>`;
  }

  async function loadMyJobs() {
    const { data, error } = await db.from('job_posts')
      .select('*, employer:profiles(nickname, company, verified)')
      .eq('employer_id', uid).order('created_at', { ascending: false });
    if (error) { listEl.innerHTML = empty(zhError(error.message)); return; }
    const rows = data || [];
    if (!rows.length) {
      listEl.innerHTML = empty('还没发布过岗位。',
        '<a class="btn btn-primary btn-sm" href="#/jobs/new">发布岗位</a>');
      return;
    }
    let counts = {};
    const r = await db.from('job_applications').select('job_id').in('job_id', rows.map(j => j.id));
    (r.data || []).forEach(a => { counts[a.job_id] = (counts[a.job_id] || 0) + 1; });
    listEl.innerHTML = `<div class="task-grid">${rows.map(j => jobCard(j, { count: counts[j.id] || 0 })).join('')}</div>`;
  }

  async function loadMyApps() {
    const { data, error } = await db.from('job_applications').select('*')
      .eq('applicant_id', uid).order('created_at', { ascending: false });
    if (error) { listEl.innerHTML = empty(zhError(error.message)); return; }
    const rows = data || [];
    if (!rows.length) {
      listEl.innerHTML = empty('还没投递过岗位。',
        '<a class="btn btn-ghost btn-sm" href="#/jobs">去招聘大厅</a>');
      return;
    }
    const ids = [...new Set(rows.map(a => a.job_id))];
    const jr = await db.from('job_posts')
      .select('*, employer:profiles(nickname, company)').in('id', ids);
    const jobs = {};
    (jr.data || []).forEach(j => { jobs[j.id] = j; });

    listEl.innerHTML = `<div class="task-grid">${rows.map(a => {
      const j = jobs[a.job_id] || {};
      return `<a class="card" href="#/application/${esc(a.id)}">
        <div class="task-top">
          <span class="chip ${a.status === 'hired' ? 'status-open' : a.status === 'invited' ? 'status-matched' : a.status === 'rejected' ? 'status-rejected' : 'status-pending'}">${esc(APP_STATUS[a.status] || a.status)}</span>
          <span class="chip">${esc(JOB_STATUS[j.status] || '岗位已删除')}</span>
        </div>
        <h3>${esc(j.title || '岗位已不可见')}</h3>
        <p class="muted small">${esc(employerName(j))} · ${esc(j.city || '—')}</p>
        <div class="task-foot">
          <strong>${esc(salaryFull(j))}</strong>
          <span>${esc(dateText(a.created_at))} 投递</span>
        </div>
      </a>`;
    }).join('')}</div>`;
  }

  tabs.forEach(btn => {
    btn.onclick = async () => {
      tabs.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.tab;
      if (tab === 'published') await loadPublished();
      else if (tab === 'bids') await loadBids(false);
      else if (tab === 'taken') await loadBids(true);
      else if (tab === 'jobs') await loadMyJobs();
      else await loadMyApps();
    };
  });

  await loadPublished();
}

/* ============================================================
   资料设置
   ============================================================ */
export async function viewSettings() {
  if (!needLogin('请先登录')) return;
  await loadProfile();
  const p = state.profile || {};
  const { data: contact } = await db.from('profile_contacts')
    .select('*').eq('user_id', currentUid()).maybeSingle();
  const c = contact || {};
  const email = (state.session && state.session.user) ? state.session.user.email : '';

  app().innerHTML = `
    <div class="panel">
      <h2>资料设置</h2>
      <p class="sub">这些信息会展示在任务页和报价里，联系方式只有在你们选定彼此后才有意义，请自行判断是否公开。</p>
      <div id="set-msg"></div>
      <form id="profile-form">
        <div class="row">
          <div class="field"><label>昵称</label>
            <input name="nickname" required maxlength="20" value="${esc(p.nickname || '')}"></div>
          <div class="field"><label>手机号（可选，仅自己和管理员可见）</label>
            <input name="phone" maxlength="20" value="${esc(c.phone || '')}"></div>
        </div>
        <div class="field"><label>微信号（可选，仅自己和管理员可见）</label>
          <input name="wechat" maxlength="40" value="${esc(c.wechat || '')}"></div>
        <div class="field"><label>公司 / 团队名（可选，发布岗位时展示）</label>
          <input name="company" maxlength="40" value="${esc(p.company || '')}" placeholder="例如 宏远建设有限公司"></div>
        <div class="field"><label>简介（可选）</label>
          <textarea name="bio" maxlength="300" placeholder="做过哪些类型的标书、擅长行业…">${esc(p.bio || '')}</textarea></div>
        <button class="btn btn-primary" type="submit">保存资料</button>
      </form>
    </div>

    <div class="panel">
      <h2>修改密码</h2>
      <p class="sub">当前邮箱：${esc(email || '—')}</p>
      <form id="pwd-form">
        <div class="row">
          <div class="field"><label>新密码</label>
            <input name="password" type="password" required minlength="8" autocomplete="new-password"></div>
          <div class="field"><label>确认新密码</label>
            <input name="password2" type="password" required minlength="8" autocomplete="new-password"></div>
        </div>
        <button class="btn btn-primary" type="submit">更新密码</button>
      </form>
    </div>

    <div class="panel">
      <h2>其他</h2>
      <p class="muted small">注销会退出登录，账号数据不会自动删除。如需删除账号联系管理员。</p>
      <button class="btn btn-ghost" id="logout2">退出登录</button>
    </div>`;

  document.getElementById('profile-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const btn = e.target.querySelector('button');
    btn.disabled = true;

    const { error } = await db.from('profiles').update({
      nickname: String(fd.get('nickname')).trim(),
      company: String(fd.get('company') || '').trim() || null,
      bio: String(fd.get('bio') || '').trim() || null
    }).eq('id', currentUid());

    if (error) { btn.disabled = false; toast(zhError(error.message), 'error'); return; }

    const { error: ce } = await db.from('profile_contacts').upsert({
      user_id: currentUid(),
      phone: String(fd.get('phone') || '').trim() || null,
      wechat: String(fd.get('wechat') || '').trim() || null,
      updated_at: new Date().toISOString()
    });
    btn.disabled = false;
    if (ce) { toast(zhError(ce.message), 'error'); return; }

    await loadProfile();
    renderHeader();
    toast('资料已保存');
  };

  document.getElementById('pwd-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const pwd = String(fd.get('password'));
    if (pwd !== String(fd.get('password2'))) { toast('两次输入的密码不一致', 'error'); return; }
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    const { error } = await db.auth.updateUser({ password: pwd });
    btn.disabled = false;
    if (error) { toast(zhError(error.message), 'error'); return; }
    e.target.reset();
    toast('密码已更新');
  };

  document.getElementById('logout2').onclick = async () => {
    await signOut();
    renderHeader();
    location.hash = '#/';
  };
}

/* ============================================================
   通知
   ============================================================ */
function notifHref(n) {
  if (n.application_id) return '#/application/' + n.application_id;
  if (n.job_id) return '#/job/' + n.job_id;
  if (n.task_id) return '#/task/' + n.task_id;
  return '#/notifications';
}

export async function viewNotifications() {
  if (!needLogin('请先登录')) return;

  const { data, error } = await db.from('notifications')
    .select('*').order('created_at', { ascending: false }).limit(100);
  if (error) { app().innerHTML = empty(zhError(error.message)); return; }
  const list = data || [];

  app().innerHTML = `
    <section class="section">
      <div class="section-head">
        <h2>通知</h2>
        <button class="btn btn-ghost btn-sm" id="read-all">全部标为已读</button>
      </div>
      ${list.length ? `<div class="notice-list">
        ${list.map(n => `<a class="notice ${n.read_at ? '' : 'unread'}" href="${esc(notifHref(n))}" data-id="${esc(n.id)}">
          <span class="notice-dot"></span>
          <span class="notice-body">${esc(n.body)}</span>
          <span class="muted small">${fullTime(n.created_at)}</span>
        </a>`).join('')}
      </div>` : empty('还没有通知。')}
    </section>`;

  document.querySelectorAll('.notice').forEach(a => {
    a.onclick = async () => {
      await db.from('notifications')
        .update({ read_at: new Date().toISOString() }).eq('id', a.dataset.id);
      await refreshUnread();
      renderHeader();
    };
  });

  const readAll = document.getElementById('read-all');
  if (readAll) {
    readAll.onclick = async () => {
      const { error: e2 } = await db.from('notifications')
        .update({ read_at: new Date().toISOString() }).is('read_at', null);
      if (e2) { toast(zhError(e2.message), 'error'); return; }
      await refreshUnread();
      renderHeader();
      await viewNotifications();
    };
  }
}
