/* ============================================================
   入口：路由 + 登录态 + 实时通知
   ============================================================ */
import {
  db, state, loadProfile, refreshUnread, setRenderer, toast
} from './lib.js';
import { DEMO, demoApi } from './demo.js';
import { renderHeader, refreshTicker } from './ui.js';
import { viewHome, viewTask, viewPublish, viewEdit, leaveTask } from './views-feed.js';
import { viewLogin, viewRegister, viewReset, viewMe, viewSettings, viewNotifications } from './views-auth.js';
import { viewAdmin, viewNotFound } from './views-admin.js';
import { viewHow } from './views-how.js';
import { viewHealth } from './views-health.js';
import { viewTerms, viewPrivacy } from './views-legal.js';
import { viewGame, leaveGame } from './views-game.js';
import {
  viewJobs, viewJob, viewJobForm, viewJobApplications, viewApplication, viewResume, leaveJobs
} from './views-jobs.js';

const app = () => document.getElementById('app');

/* ---------- 路由 ---------- */
function routeInfo() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path] = raw.split('?');
  const seg = path.split('/').filter(Boolean);
  return { page: seg[0] || 'home', param: seg[1] || '', param2: seg[2] || '' };
}

async function render() {
  leaveTask();
  leaveGame();
  leaveJobs();
  if (!db) { renderSetup(); return; }

  const { page, param, param2 } = routeInfo();

  try {
    if (page === 'home') await viewHome();
    else if (page === 'tasks') await viewHome({ focusHall: true });
    else if (page === 'task') {
      if (param2 === 'edit') await viewEdit(param);
      else await viewTask(param);
    }
    else if (page === 'publish') await viewPublish();
    else if (page === 'jobs') {
      if (param === 'new') await viewJobForm();
      else await viewJobs();
    }
    else if (page === 'job') {
      if (param2 === 'edit') await viewJobForm(param);
      else if (param2 === 'applications') await viewJobApplications(param);
      else await viewJob(param);
    }
    else if (page === 'application') await viewApplication(param);
    else if (page === 'resume') await viewResume(param || '');
    else if (page === 'login') viewLogin();
    else if (page === 'register') viewRegister();
    else if (page === 'reset') viewReset();
    else if (page === 'me') await viewMe();
    else if (page === 'settings') await viewSettings();
    else if (page === 'notifications') await viewNotifications();
    else if (page === 'admin') await viewAdmin();
    else if (page === 'health') await viewHealth();
    else if (page === 'terms') viewTerms();
    else if (page === 'privacy') viewPrivacy();
    else if (page === 'setup') renderSetup();
    else if (page === 'how') viewHow();
    else if (page === 'game') await viewGame();
    else viewNotFound();
    window.scrollTo(0, 0);
  } catch (e) {
    app().innerHTML = `<div class="panel"><h2>出错了</h2>
      <p class="muted">${(e.message || String(e)).replace(/[<>&]/g, '')}</p>
      <a class="btn btn-ghost" href="#/">回首页</a></div>`;
  }
}

setRenderer(render);

/* ---------- 通知订阅 ---------- */
function subscribeBell() {
  if (state.bellChannel) {
    db.removeChannel(state.bellChannel);
    state.bellChannel = null;
  }
  const uid = state.session && state.session.user ? state.session.user.id : null;
  if (!uid) return;

  state.bellChannel = db.channel('bell-' + uid)
    .on('postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + uid },
      (payload) => {
        state.unread = (state.unread || 0) + 1;
        renderHeader();
        if (payload.new && payload.new.body) toast(payload.new.body);
      })
    .subscribe();
}

/* ---------- 演示模式横幅 ---------- */
function renderDemoBar() {
  if (!DEMO || document.getElementById('demo-bar')) return;

  const bar = document.createElement('div');
  bar.id = 'demo-bar';
  bar.className = 'demo-bar';
  bar.innerHTML = `
    <span class="demo-tag">演示模式</span>
    <span class="demo-text">内存假数据，刷新即重置 · 当前身份 <b id="demo-who">—</b></span>
    <span class="demo-actions">
      <button class="btn btn-sm" data-demo="u1">发布方 · 张工</button>
      <button class="btn btn-sm" data-demo="u2">服务方 · 李工</button>
      <button class="btn btn-sm" data-demo="u3">未认证 · 王工</button>
      <button class="btn btn-sm" data-demo="u4">招聘方 · 陈经理</button>
      <a class="btn btn-sm" href="#/setup">接入真实数据库</a>
    </span>`;
  document.body.prepend(bar);
  document.body.classList.add('has-demo-bar');

  const whoLabel = () => {
    const el = document.getElementById('demo-who');
    const u = demoApi.users().find(x => x.id === demoApi.currentId());
    if (el) el.textContent = u ? u.nickname : '未登录';
  };
  whoLabel();

  bar.querySelectorAll('[data-demo]').forEach(btn => {
    btn.onclick = async () => {
      demoApi.switchUser(btn.dataset.demo);
      await loadProfile();
      await refreshUnread();
      renderHeader();
      whoLabel();
      await render();
    };
  });
}

/* ---------- 配置说明 ---------- */
function renderSetup() {
  app().innerHTML = `
    <div class="panel">
      <h2>接入真实数据库</h2>
      <p class="sub">当前是演示模式，数据只存在浏览器内存里。按下面几步接上 Supabase，就是正式环境。</p>
      <ol class="muted" style="line-height:2.1">
        <li>到 <b>supabase.com</b> 建一个免费项目（区域选 Singapore / Tokyo）</li>
        <li>Dashboard → SQL Editor，按 README 的顺序执行基础建表、招聘、邮箱注册和后台用户邮箱迁移</li>
        <li>Authentication → Providers → Email，开启 <b>Confirm email</b>，并配置 SMTP 与数字验证码模板</li>
        <li>Project Settings → API，复制 <b>Project URL</b> 和 <b>anon public key</b></li>
        <li>填进 <code>docs/assets/config.js</code>，刷新页面</li>
      </ol>
      <div class="alert alert-info" style="margin-top:18px">
        如果填完配置页面打不开，多半是 <code>cdn.jsdelivr.net</code> 被网络拦截，
        把 <code>assets/lib.js</code> 里的 CDN 换成 <code>https://esm.sh/@supabase/supabase-js@2</code>。
      </div>
      ${DEMO ? '<a class="btn btn-ghost" href="#/">← 回到演示</a>' : '<a class="btn btn-primary" href="#/health">环境自检 →</a>'}
    </div>`;
}

/* ---------- 启动 ---------- */
async function boot() {
  if (!db) { renderSetup(); return; }

  renderDemoBar();

  // 兼容旧版重置链接的回跳。新版邮件不含登录链接。
  if (!DEMO) {
    const urlAll = location.hash + ' ' + location.search;
    if (/access_token=|type=recovery|[?&]code=/.test(urlAll)) {
      history.replaceState(null, '', location.pathname + '#/settings');
    }
  }

  const { data } = await db.auth.getSession();
  state.session = data.session;
  await loadProfile();
  if (!DEMO && state.session && !state.profile) {
    const { error } = await db.auth.getUser();
    if (error && [401, 403, 404].includes(error.status)) {
      await db.auth.signOut({ scope: 'local' });
      state.session = null;
    }
  }
  await refreshUnread();
  renderHeader();
  refreshTicker();
  subscribeBell();

  db.auth.onAuthStateChange((event, session) => {
    state.session = session;
    // 新版找回密码使用站内验证码，验证成功后由表单导航。
    if (event === 'PASSWORD_RECOVERY' && !location.hash.startsWith('#/reset')) {
      location.hash = '#/settings';
    }
    setTimeout(async () => {
      await loadProfile();
      await refreshUnread();
      renderHeader();
      subscribeBell();
    }, 0);
  });

  window.addEventListener('hashchange', render);
  await render();
}

boot();
