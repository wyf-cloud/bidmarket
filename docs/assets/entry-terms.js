import { CONTENT } from './content.js';
import { renderLegalContent } from './views-legal.js';

const dialog = document.getElementById('entry-terms');
const body = document.getElementById('entry-terms-body');

document.getElementById('entry-terms-updated').textContent = `更新于 ${CONTENT.terms.updated}`;
renderLegalContent(body, CONTENT.terms);

function showEntryTerms() {
  if (!dialog.open) dialog.showModal();
  body.scrollTop = 0;
}

showEntryTerms();
// 页面从往返缓存恢复时不会重新执行模块；站内 hash 路由不触发 pageshow。
window.addEventListener('pageshow', event => {
  if (event.persisted) showEntryTerms();
});
