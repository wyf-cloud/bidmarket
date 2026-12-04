/* ============================================================
   页面：管理后台 / 怎么用 / 404
   ============================================================ */
import {
  db, state, esc, toast, zhError, currentUid, needLogin, loadProfile,
  dateText, fullTime, TASK_STATUS, JOB_STATUS, salaryFull, stars
} from './lib.js';
import { empty, renderHeader, openDialog, confirmDialog, refreshTicker } from './ui.js';
import { DEFAULT_COPY } from './content.js';
import { renderSmtpSettings } from './admin-smtp.js';
import { renderReviewMailSettings } from './admin-review-mail.js';

const app = () => document.getElementById('app');

const COLOR_LABEL = { default: '默认', red: '强调红', warm: '暖黄', green: '绿色' };

export async function viewAdmin() {
  const tab = new URLSearchParams(location.hash.split('?')[1]).get('tab') || 'overview';
  const reviewTab = tab === 'pending' || tab === 'pending-jobs';
  if (!needLogin('请先登录', reviewTab ? `#/login?review=${tab}` : '#/login')) return;
  await loadProfile();
  if (!state.profile || !state.profile.is_admin) {
    app().innerHTML = `<div class="panel"><h2>无权访问</h2>
      <p class="muted">该页面仅管理员可见。</p>
      <a class="btn btn-ghost" href="#/">回首页</a></div>`;
    return;
  }

  app().innerHTML = `
    <section class="section">
      <div class="section-head"><h2>管理后台</h2></div>
      <div class="tabs">
        <button data-atab="pending" class="${tab === 'pending' ? 'active' : ''}">待审核任务</button>
        <button data-atab="pending-jobs" class="${tab === 'pending-jobs' ? 'active' : ''}">岗位审核</button>
        <button data-atab="overview" class="${tab === 'overview' ? 'active' : ''}">概览</button>
        <button data-atab="users" class="${tab === 'users' ? 'active' : ''}">用户</button>
        <button data-atab="tasks" class="${tab === 'tasks' ? 'active' : ''}">任务</button>
        <button data-atab="jobs" class="${tab === 'jobs' ? 'active' : ''}">岗位</button>
        <button data-atab="reports" class="${tab === 'reports' ? 'active' : ''}">举报</button>
        <button data-atab="settings" class="${tab === 'settings' ? 'active' : ''}">设置</button>
      </div>
      <div id="admin-body"><div class="empty">加载中…</div></div>
    </section>`;

  document.querySelectorAll('[data-atab]').forEach(btn => {
    btn.onclick = () => {
      location.hash = '#/admin?tab=' + btn.dataset.atab;
    };
  });

  const body = document.getElementById('admin-body');
  if (tab === 'pending') await renderPending(body);
  else if (tab === 'pending-jobs') await renderPendingJobs(body);
  else if (tab === 'jobs') await renderJobs(body);
  else if (tab === 'users') await renderUsers(body);
  else if (tab === 'tasks') await renderTasks(body);
  else if (tab === 'reports') await renderReports(body);
  else if (tab === 'settings') await renderSettings(body);
  else await renderOverview(body);
}

async function renderPending(body) {
  const { data, error } = await db.from('tasks')
    .select('*, owner:profiles(nickname)')
    .eq('status', 'pending')
    .order('created_at', { ascending: true });
  if (error) { body.innerHTML = empty(zhError(error.message)); return; }
  const tasks = data || [];

  if (!tasks.length) {
    body.innerHTML = empty('没有待审核的任务。');
    return;
  }

  body.innerHTML = `<div class="panel">
    <h2>待审核（${tasks.length}）</h2>
    <p class="sub">通过后立刻出现在任务大厅；驳回后发布者会收到通知，可修改后重新发布。</p>
    <table class="admin-table">
      <thead><tr><th>标题</th><th>发布者</th><th>预算</th><th>提交时间</th><th>操作</th></tr></thead>
      <tbody>${tasks.map(t => `<tr>
        <td><a href="#/task/${esc(t.id)}">${esc(t.title)}</a>
          <div class="muted small">${esc(t.category)}</div></td>
        <td>${esc(t.owner ? t.owner.nickname : '—')}</td>
        <td class="muted small">${t.budget_min || t.budget_max
          ? '¥' + Number(t.budget_min || t.budget_max).toLocaleString('zh-CN') +
            (t.budget_max && t.budget_min ? ' – ¥' + Number(t.budget_max).toLocaleString('zh-CN') : '')
          : '面议'}</td>
        <td class="muted small">${dateText(t.created_at)}</td>
        <td class="row-actions">
          <button class="btn btn-primary btn-sm" data-approve="${esc(t.id)}">通过</button>
          <button class="btn btn-ghost btn-sm" data-reject="${esc(t.id)}">驳回</button>
        </td>
      </tr>`).join('')}</tbody>
    </table>
  </div>`;

  body.querySelectorAll('[data-approve]').forEach(btn => {
    btn.onclick = async () => {
      btn.disabled = true;
      const { error: e } = await db.rpc('approve_task', { p_task: btn.dataset.approve });
      if (e) { btn.disabled = false; toast(zhError(e.message), 'error'); return; }
      toast('已通过，任务已上线');
      await viewAdmin();
    };
  });

  body.querySelectorAll('[data-reject]').forEach(btn => {
    btn.onclick = () => {
      openDialog('驳回任务', `
        <div class="field">
          <label>驳回原因（可选，会显示给发布者）</label>
          <textarea name="note" maxlength="200" placeholder="例如：描述过于笼统，请补充评分点和册数"></textarea>
        </div>`, {
        submitText: '确认驳回',
        danger: true,
        onSubmit: async (fd) => {
          const { error: e } = await db.rpc('reject_task', {
            p_task: btn.dataset.reject,
            p_note: String(fd.get('note') || '')
          });
          if (e) { toast(zhError(e.message), 'error'); return false; }
          toast('已驳回');
          await viewAdmin();
        }
      });
    };
  });
}

/* ---------- 岗位审核 ---------- */
async function renderPendingJobs(body) {
  const { data, error } = await db.from('job_posts')
    .select('*, employer:profiles(nickname, company)')
    .eq('status', 'pending')
    .order('created_at', { ascending: true });
  if (error) { body.innerHTML = empty(zhError(error.message)); return; }
  const jobs = data || [];

  if (!jobs.length) {
    body.innerHTML = empty('没有待审核的岗位。');
    return;
  }

  body.innerHTML = `<div class="panel">
    <h2>待审核岗位（${jobs.length}）</h2>
    <p class="sub">通过后立刻出现在招聘大厅；驳回后发布者会收到通知，可修改后重新提交。</p>
    <table class="admin-table">
      <thead><tr><th>岗位</th><th>招聘方</th><th>薪资</th><th>提交时间</th><th>操作</th></tr></thead>
      <tbody>${jobs.map(j => `<tr>
        <td><a href="#/job/${esc(j.id)}">${esc(j.title)}</a>
          <div class="muted small">${esc(j.category)} · ${esc(j.city)}</div></td>
        <td>${esc((j.employer && (j.employer.company || j.employer.nickname)) || '—')}</td>
        <td class="muted small">${esc(salaryFull(j))}</td>
        <td class="muted small">${dateText(j.created_at)}</td>
        <td class="row-actions">
          <button class="btn btn-primary btn-sm" data-approve-job="${esc(j.id)}">通过</button>
          <button class="btn btn-ghost btn-sm" data-reject-job="${esc(j.id)}">驳回</button>
        </td>
      </tr>`).join('')}</tbody>
    </table>
  </div>`;

  body.querySelectorAll('[data-approve-job]').forEach(btn => {
    btn.onclick = async () => {
      btn.disabled = true;
      const { error: e } = await db.rpc('approve_job', { p_job: btn.dataset.approveJob });
      if (e) { btn.disabled = false; toast(zhError(e.message), 'error'); return; }
      toast('已通过，岗位已上线');
      await viewAdmin();
    };
  });

  body.querySelectorAll('[data-reject-job]').forEach(btn => {
    btn.onclick = () => {
      openDialog('驳回岗位', `
        <div class="field">
          <label>驳回原因（可选，会显示给发布者）</label>
          <textarea name="note" maxlength="200" placeholder="例如：薪资区间异常，请补充具体职责与任职要求"></textarea>
        </div>`, {
        submitText: '确认驳回',
        danger: true,
        onSubmit: async (fd) => {
          const { error: e } = await db.rpc('reject_job', {
            p_job: btn.dataset.rejectJob,
            p_note: String(fd.get('note') || '')
          });
          if (e) { toast(zhError(e.message), 'error'); return false; }
          toast('已驳回');
          await viewAdmin();
        }
      });
    };
  });
}

/* ---------- 岗位管理 ---------- */
async function renderJobs(body) {
  const { data, error } = await db.from('job_posts')
    .select('*, employer:profiles(nickname, company)')
    .order('created_at', { ascending: false }).limit(200);
  if (error) { body.innerHTML = empty(zhError(error.message)); return; }
  const jobs = data || [];

  body.innerHTML = `<div class="panel">
    <h2>岗位（${jobs.length}）</h2>
    <p class="sub">删除会同时删掉投递、会话与内部备注，不可恢复；上线中的岗位请先关闭。</p>
    <table class="admin-table">
      <thead><tr><th>岗位</th><th>招聘方</th><th>状态</th><th>发布时间</th><th>操作</th></tr></thead>
      <tbody>${jobs.map(j => `<tr>
        <td><a href="#/job/${esc(j.id)}">${esc(j.title)}</a>
          <div class="muted small">${esc(j.category)} · ${esc(j.city)}</div></td>
        <td>${esc((j.employer && (j.employer.company || j.employer.nickname)) || '—')}</td>
        <td>${esc(JOB_STATUS[j.status] || j.status)}</td>
        <td class="muted small">${dateText(j.created_at)}</td>
        <td class="row-actions">
          ${(j.status === 'open' || j.status === 'pending')
            ? `<button class="btn btn-ghost btn-sm" data-close-job="${esc(j.id)}">关闭</button>` : ''}
          ${(j.status !== 'open')
            ? `<button class="btn btn-ghost btn-sm" data-del-job="${esc(j.id)}">删除</button>` : ''}
        </td>
      </tr>`).join('')}</tbody>
    </table>
  </div>`;

  body.querySelectorAll('[data-close-job]').forEach(btn => {
    btn.onclick = async () => {
      if (!(await confirmDialog('关闭后前台不再展示，也不能再投递。', { okText: '关闭岗位', danger: true }))) return;
      btn.disabled = true;
      const { error: e } = await db.rpc('close_job', { p_job: btn.dataset.closeJob });
      if (e) { btn.disabled = false; toast(zhError(e.message), 'error'); return; }
      toast('已关闭');
      await viewAdmin();
    };
  });

  body.querySelectorAll('[data-del-job]').forEach(btn => {
    btn.onclick = async () => {
      if (!(await confirmDialog('删除会同时删掉该岗位的投递、会话与备注，不可恢复。', { okText: '删除', danger: true }))) return;
      btn.disabled = true;
      const { error: e } = await db.from('job_posts').delete().eq('id', btn.dataset.delJob);
      if (e) { btn.disabled = false; toast(zhError(e.message), 'error'); return; }
      toast('已删除');
      await viewAdmin();
    };
  });
}

async function renderOverview(body) {
  const [u, t, o, r, jo, jp] = await Promise.all([
    db.from('profiles').select('id', { count: 'exact', head: true }),
    db.from('tasks').select('id', { count: 'exact', head: true }),
    db.from('tasks').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
    db.from('reports').select('id', { count: 'exact', head: true }).eq('status', 'open'),
    db.from('job_posts').select('id', { count: 'exact', head: true }).eq('status', 'open'),
    db.from('job_posts').select('id', { count: 'exact', head: true }).eq('status', 'pending')
  ]);

  const stat = (label, value, sub) => `
    <div class="stat"><b>${value}</b><span>${label}</span>${sub ? `<i>${sub}</i>` : ''}</div>`;

  body.innerHTML = `
    <div class="stats stats-6">
      ${stat('注册用户', u.count || 0)}
      ${stat('任务总数', t.count || 0)}
      ${stat('待审核任务', o.count || 0)}
      ${stat('在招岗位', jo.count || 0)}
      ${stat('待审核岗位', jp.count || 0)}
      ${stat('待处理举报', r.count || 0)}
    </div>
    <div class="panel">
      <h2>运营提示</h2>
      <ul class="muted small" style="line-height:1.9;margin:0;padding-left:18px">
        <li>认证用户会在昵称旁显示“已认证”，建议只给核验过营业执照的服务方 / 招聘方认证。</li>
        <li>岗位审核重点看：公司名是否具体、薪资是否离谱、是否含收费项目或歧视性要求。</li>
        <li>举报处理：任务或岗位类可下架，用户类可封禁；封禁后无法发任务、报价、投递、发消息。</li>
        <li>平台不接收文件，任务、简历和沟通全部是文字，涉密资料由双方线下传递。</li>
      </ul>
    </div>`;
}

async function renderUsers(body) {
  const { data, error } = await db.rpc('admin_list_users');
  if (error) {
    body.innerHTML = empty(error.code === 'PGRST202' ? '用户列表服务尚未更新，请先应用管理后台邮箱迁移。' : zhError(error.message));
    return;
  }
  const users = data || [];

  body.innerHTML = `<div class="panel">
    <h2 id="admin-users-title">用户（${users.length}）</h2>
    <div class="admin-users-scroll" role="region" aria-labelledby="admin-users-title" tabindex="0">
      <table class="admin-table admin-users-table">
        <thead><tr><th>昵称</th><th>注册邮箱</th><th>评分</th><th>状态</th><th>注册时间</th><th>操作</th></tr></thead>
        <tbody>${users.map(u => `<tr>
          <td>${esc(u.nickname)}${u.is_admin ? ' <span class="chip">管理员</span>' : ''}
            ${u.company ? `<div class="muted small">${esc(u.company)}</div>` : ''}
            ${u.wechat || u.phone
              ? `<div class="muted small">${esc(u.wechat || '')}${u.wechat && u.phone ? ' · ' : ''}${esc(u.phone || '')}</div>`
              : ''}</td>
          <td class="admin-user-email">${u.email ? esc(u.email) : '<span class="muted">未登记</span>'}</td>
          <td>${Number(u.rating || 0).toFixed(1)}</td>
          <td>${u.banned ? '<span class="chip danger">封禁</span>' : (u.verified ? '已认证' : '<span class="muted">未认证</span>')}</td>
          <td class="muted small">${dateText(u.created_at)}</td>
          <td class="row-actions">
            <button class="btn btn-ghost btn-sm" data-verify="${esc(u.id)}" data-cur="${u.verified}">
              ${u.verified ? '取消认证' : '认证'}</button>
            <button class="btn btn-ghost btn-sm" data-ban="${esc(u.id)}" data-cur="${u.banned}">
              ${u.banned ? '解封' : '封禁'}</button>
          </td>
        </tr>`).join('')}</tbody>
      </table>
    </div>
  </div>`;

  body.querySelectorAll('[data-verify]').forEach(btn => {
    btn.onclick = async () => {
      btn.disabled = true;
      const { error: e } = await db.from('profiles')
        .update({ verified: btn.dataset.cur !== 'true' }).eq('id', btn.dataset.verify);
      if (e) { btn.disabled = false; toast(zhError(e.message), 'error'); return; }
      toast('已更新');
      await viewAdmin();
    };
  });

  body.querySelectorAll('[data-ban]').forEach(btn => {
    btn.onclick = async () => {
      const next = btn.dataset.cur !== 'true';
      if (next && !(await confirmDialog('封禁后该用户无法发布任务、报价和发消息', { okText: '封禁', danger: true }))) return;
      btn.disabled = true;
      const { error: e } = await db.from('profiles')
        .update({ banned: next }).eq('id', btn.dataset.ban);
      if (e) { btn.disabled = false; toast(zhError(e.message), 'error'); return; }
      toast(next ? '已封禁' : '已解封');
      await viewAdmin();
    };
  });
}

async function renderTasks(body) {
  const { data, error } = await db.from('tasks')
    .select('*, owner:profiles(nickname)')
    .order('created_at', { ascending: false }).limit(200);
  if (error) { body.innerHTML = empty(zhError(error.message)); return; }
  const tasks = data || [];

  body.innerHTML = `<div class="panel">
    <h2>任务（${tasks.length}）</h2>
    <p class="sub">下架会删除任务及其报价、消息和评价，不可恢复。</p>
    <table class="admin-table">
      <thead><tr><th>标题</th><th>发布者</th><th>状态</th><th>发布时间</th><th></th></tr></thead>
      <tbody>${tasks.map(t => `<tr>
        <td><a href="#/task/${esc(t.id)}">${esc(t.title)}</a></td>
        <td>${esc(t.owner ? t.owner.nickname : '—')}</td>
        <td>${esc(TASK_STATUS[t.status] || t.status)}</td>
        <td class="muted small">${dateText(t.created_at)}</td>
        <td><button class="btn btn-ghost btn-sm" data-del-task="${esc(t.id)}">下架</button></td>
      </tr>`).join('')}</tbody>
    </table>
  </div>`;

  body.querySelectorAll('[data-del-task]').forEach(btn => {
    btn.onclick = async () => {
      if (!(await confirmDialog('下架会删除该任务及其报价、消息和评价，不可恢复', { okText: '删除', danger: true }))) return;
      btn.disabled = true;
      const { error: e } = await db.from('tasks').delete().eq('id', btn.dataset.delTask);
      if (e) { btn.disabled = false; toast(zhError(e.message), 'error'); return; }
      toast('已下架');
      await viewAdmin();
    };
  });
}

async function renderReports(body) {
  const { data, error } = await db.from('reports')
    .select('*').order('created_at', { ascending: false }).limit(200);
  if (error) { body.innerHTML = empty(zhError(error.message)); return; }
  const reports = data || [];

  if (!reports.length) { body.innerHTML = empty('没有举报记录。'); return; }

  body.innerHTML = `<div class="panel">
    <h2>举报（${reports.filter(r => r.status === 'open').length} 待处理 / ${reports.length} 总）</h2>
    ${reports.map(r => `<div class="report-row">
      <div>
        <span class="chip ${r.status === 'open' ? 'status-open' : 'status-completed'}">${r.status === 'open' ? '待处理' : (r.status === 'resolved' ? '已处理' : '已忽略')}</span>
        <b>${esc(r.reason)}</b>
        <span class="muted small">${esc(r.target_type)} · ${esc(String(r.target_id).slice(0, 8))} · ${fullTime(r.created_at)}</span>
        ${r.detail ? `<div class="muted small">${esc(r.detail)}</div>` : ''}
        ${r.target_type === 'task' ? `<a class="small" href="#/task/${esc(r.target_id)}">查看任务</a>` : ''}
        ${r.target_type === 'job' ? `<a class="small" href="#/job/${esc(r.target_id)}">查看岗位</a>` : ''}
        ${r.target_type === 'resume' ? `<a class="small" href="#/resume/${esc(r.target_id)}">查看简历</a>` : ''}
      </div>
      <div class="row-actions">
        <button class="btn btn-ghost btn-sm" data-resolve="${esc(r.id)}" data-status="resolved">处理</button>
        <button class="btn btn-ghost btn-sm" data-resolve="${esc(r.id)}" data-status="dismissed">忽略</button>
      </div>
    </div>`).join('')}
  </div>`;

  body.querySelectorAll('[data-resolve]').forEach(btn => {
    btn.onclick = async () => {
      btn.disabled = true;
      const { error: e } = await db.from('reports')
        .update({ status: btn.dataset.status }).eq('id', btn.dataset.resolve);
      if (e) { btn.disabled = false; toast(zhError(e.message), 'error'); return; }
      toast('已更新');
      await viewAdmin();
    };
  });
}

/* ============================================================
   站点设置
   ============================================================ */
async function renderSettings(body) {
  body.innerHTML = `<div class="panel" id="review-mail-panel"><h2>审核通知邮件</h2><p class="sub">读取中…</p></div>
    <div class="panel" id="smtp-panel"><h2>发件邮箱 / SMTP</h2><p class="sub">读取中…</p></div>
    <div id="other-settings"></div>`;
  void renderSmtpSettings(body.querySelector('#smtp-panel'));
  void renderReviewMailSettings(body.querySelector('#review-mail-panel'));
  body = body.querySelector('#other-settings');
  const [sRes, aRes] = await Promise.all([
    db.from('site_settings')
      .select('*')
      .eq('id', 1).maybeSingle(),
    db.from('announcements').select('*').order('sort', { ascending: true })
  ]);

  if (sRes.error) {
    body.innerHTML = `<div class="panel">
      <h2>站点设置</h2>
      <p class="muted">读取失败：${esc(zhError(sRes.error.message))}</p>
      <p class="muted small">请先在 SQL Editor 执行
        <code>supabase/migrations/2026-11-26-announcement.sql</code>。</p>
    </div>`;
    return;
  }

  const s = sRes.data || {};
  const copy = { ...DEFAULT_COPY };
  for (const k of Object.keys(copy)) if (s[k]) copy[k] = s[k];
  const items = aRes.data || [];
  const tableMissing = !!aRes.error;

  body.innerHTML = `
    <div class="panel">
      <h2>首页文案</h2>
      <p class="sub">保存后刷新首页生效。标题里 <code>**文字**</code> 会高亮，换行即分行。</p>
      <form id="copy-form">
        <div class="field">
          <label>顶部小标签</label>
          <input name="hero_eyebrow" maxlength="40" value="${esc(copy.hero_eyebrow)}">
        </div>
        <div class="field">
          <label>主标题</label>
          <textarea name="hero_title" rows="3">${esc(copy.hero_title)}</textarea>
        </div>
        <div class="field">
          <label>副标题</label>
          <textarea name="hero_lead" rows="3">${esc(copy.hero_lead)}</textarea>
        </div>
        <div class="row">
          <div class="field">
            <label>主按钮文字</label>
            <input name="hero_cta1" maxlength="12" value="${esc(copy.hero_cta1)}">
          </div>
          <div class="field">
            <label>次按钮文字</label>
            <input name="hero_cta2" maxlength="12" value="${esc(copy.hero_cta2)}">
          </div>
        </div>
        <div class="row">
          <div class="field">
            <label>打字机前缀</label>
            <input name="typing_prefix" maxlength="16" value="${esc(copy.typing_prefix)}">
          </div>
          <div class="field">
            <label>打字机词条（每行一个）</label>
            <textarea name="typing_words" rows="3">${esc(copy.typing_words)}</textarea>
          </div>
        </div>
        <button class="btn btn-primary" type="submit">保存文案</button>
      </form>
    </div>

    <div class="panel">
      <h2>公告栏</h2>
      <p class="sub">显示在所有页面顶部，一条循环滚动。关闭后整条隐藏。</p>
      <form id="tk-form">
        <label class="check">
          <input type="checkbox" name="enabled" ${s.announcement_enabled ? 'checked' : ''}> 启用公告栏
        </label>
        <div class="row">
          <div class="field">
            <label>滚动一圈秒数（10–180，越小越快）</label>
            <input type="number" name="speed" min="10" max="180" step="5"
              value="${Number(s.announcement_speed) || 40}">
          </div>
          <div class="field">
            <label>底色</label>
            <select name="theme">
              <option value="dark" ${s.ticker_theme !== 'light' ? 'selected' : ''}>深色玻璃</option>
              <option value="light" ${s.ticker_theme === 'light' ? 'selected' : ''}>浅色玻璃</option>
            </select>
          </div>
        </div>
        <button class="btn btn-primary" type="submit">保存设置</button>
      </form>
    </div>

    <div class="panel">
      <h2>公告条目（${items.length}）</h2>
      <p class="sub">每条可单独设颜色、链接和顺序，只有勾选「启用」的会滚动。</p>
      ${tableMissing ? `<div class="alert alert-error">
        公告条目表还不存在，请先在 SQL Editor 执行
        <code>supabase/migrations/2026-11-26-announcements-rich.sql</code>。
      </div>` : `
      ${items.length ? `<table class="admin-table">
        <thead><tr><th>文本</th><th>链接（可选）</th><th>颜色</th><th>排序</th><th>启用</th><th></th></tr></thead>
        <tbody>
          ${items.map(it => `<tr data-id="${esc(it.id)}">
            <td><input data-f="text" value="${esc(it.text)}" maxlength="200"></td>
            <td><input data-f="href" value="${esc(it.href || '')}" placeholder="https:// 或 #/tasks"></td>
            <td><select data-f="color">
              ${['default', 'red', 'warm', 'green'].map(c =>
                `<option value="${c}" ${it.color === c ? 'selected' : ''}>${COLOR_LABEL[c]}</option>`).join('')}
            </select></td>
            <td><input data-f="sort" type="number" class="w-64" value="${Number(it.sort) || 0}"></td>
            <td><input data-f="enabled" type="checkbox" ${it.enabled ? 'checked' : ''}></td>
            <td class="row-actions">
              <button class="btn btn-ghost btn-sm" data-save>保存</button>
              <button class="btn btn-ghost btn-sm" data-del>删除</button>
            </td>
          </tr>`).join('')}
        </tbody>
      </table>` : '<p class="muted">还没有公告条目，用下面的表单添加第一条。</p>'}
      <form id="add-ann" style="margin-top:24px">
        <div class="row">
          <div class="field">
            <label>新增公告文本</label>
            <input name="text" maxlength="200" required
              placeholder="例如：新用户首次发布任务，审核通过后赠送一次置顶">
          </div>
          <div class="field">
            <label>链接（可选）</label>
            <input name="href" placeholder="https://… 或 #/tasks">
          </div>
        </div>
        <button class="btn btn-primary btn-sm" type="submit">添加</button>
      </form>`}
    </div>`;

  const copyForm = document.getElementById('copy-form');
  copyForm.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(copyForm);
    const btn = copyForm.querySelector('button');
    btn.disabled = true;
    const { error } = await db.from('site_settings').update({
      hero_eyebrow: String(fd.get('hero_eyebrow') || '').trim() || null,
      hero_title: String(fd.get('hero_title') || '').trim() || null,
      hero_lead: String(fd.get('hero_lead') || '').trim() || null,
      hero_cta1: String(fd.get('hero_cta1') || '').trim() || null,
      hero_cta2: String(fd.get('hero_cta2') || '').trim() || null,
      typing_prefix: String(fd.get('typing_prefix') || '').trim() || null,
      typing_words: String(fd.get('typing_words') || '').trim() || null,
      updated_at: new Date().toISOString()
    }).eq('id', 1);
    btn.disabled = false;
    if (error) { toast(zhError(error.message), 'error'); return; }
    toast('已保存，刷新首页生效');
  };

  const tkForm = document.getElementById('tk-form');  tkForm.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(tkForm);
    const btn = tkForm.querySelector('button');
    btn.disabled = true;
    const { error } = await db.from('site_settings').update({
      announcement_enabled: fd.get('enabled') === 'on',
      announcement_speed: Number(fd.get('speed')) || 40,
      ticker_theme: fd.get('theme') === 'light' ? 'light' : 'dark',
      updated_at: new Date().toISOString()
    }).eq('id', 1);
    btn.disabled = false;
    if (error) { toast(zhError(error.message), 'error'); return; }
    toast('已保存');
    await refreshTicker();
  };

  if (tableMissing) return;

  body.querySelectorAll('tr[data-id]').forEach(tr => {
    const id = tr.dataset.id;
    const val = (f) => tr.querySelector(`[data-f="${f}"]`);

    tr.querySelector('[data-save]').onclick = async () => {
      const text = val('text').value.trim();
      if (!text) { toast('文本不能为空', 'error'); return; }
      const btn = tr.querySelector('[data-save]');
      btn.disabled = true;
      const { error } = await db.from('announcements').update({
        text,
        href: val('href').value.trim() || null,
        color: val('color').value,
        sort: Number(val('sort').value) || 0,
        enabled: val('enabled').checked
      }).eq('id', id);
      btn.disabled = false;
      if (error) { toast(zhError(error.message), 'error'); return; }
      toast('已保存');
      await refreshTicker();
    };

    tr.querySelector('[data-del]').onclick = async () => {
      const ok = await confirmDialog('删除这条公告？', { okText: '删除', danger: true });
      if (!ok) return;
      const { error } = await db.from('announcements').delete().eq('id', id);
      if (error) { toast(zhError(error.message), 'error'); return; }
      toast('已删除');
      await refreshTicker();
      await viewAdmin();
    };
  });

  const addForm = document.getElementById('add-ann');
  addForm.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(addForm);
    const text = String(fd.get('text') || '').trim();
    if (!text) return;
    const btn = addForm.querySelector('button');
    btn.disabled = true;
    const nextSort = items.reduce((m, it) => Math.max(m, Number(it.sort) || 0), 0) + 1;
    const { error } = await db.from('announcements').insert({
      text,
      href: String(fd.get('href') || '').trim() || null,
      sort: nextSort,
      enabled: true
    });
    btn.disabled = false;
    if (error) { toast(zhError(error.message), 'error'); return; }
    toast('已添加');
    await refreshTicker();
    await viewAdmin();
  };
}


/* ============================================================
   404
   ============================================================ */
export function viewNotFound() {
  app().innerHTML = `<div class="panel">
    <h2>页面不存在</h2>
    <p class="muted">链接可能已经失效。</p>
    <a class="btn btn-primary" href="#/">回首页</a>
  </div>`;
}
