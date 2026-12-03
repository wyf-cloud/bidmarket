/* ============================================================
   页面：服务协议 / 隐私政策
   ============================================================ */
import { CONTENT } from './content.js';

export function renderLegalContent(container, doc) {
  const text = (tag, value, className = '') => {
    const node = document.createElement(tag);
    node.textContent = value;
    if (className) node.className = className;
    return node;
  };

  const sections = doc.sections.map(({ h, p }) => {
    const section = document.createElement('div');
    section.className = 'legal-sec';
    section.append(text('h3', h), text('p', p));
    return section;
  });
  const contact = text('p', '如对以上内容有疑问，可通过平台内的任务或消息联系管理员。', 'muted small');
  contact.style.marginTop = '24px';
  container.replaceChildren(text('p', doc.intro, 'lead-small'), ...sections, contact);
}

function renderLegal(title, doc) {
  const app = document.getElementById('app');
  app.innerHTML = `
    <section class="section legal">
      <div class="section-head">
        <h2></h2>
        <span class="muted small"></span>
      </div>
      <div class="panel"></div>
      <div class="page-foot">
        <a class="link small" href="#/">← 返回首页</a>
        <a class="link small" href="#/terms">服务协议</a>
        <a class="link small" href="#/privacy">隐私政策</a>
      </div>
    </section>`;
  app.querySelector('.section-head h2').textContent = title;
  app.querySelector('.section-head span').textContent = `更新于 ${doc.updated}`;
  renderLegalContent(app.querySelector('.panel'), doc);
}

export function viewTerms() {
  renderLegal('服务协议', CONTENT.terms);
}

export function viewPrivacy() {
  renderLegal('隐私政策', CONTENT.privacy);
}
