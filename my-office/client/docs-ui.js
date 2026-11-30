// تبويب المستندات: قائمة المستندات + محرّر Markdown مع معاينة وتصدير وطباعة.

import { renderMarkdown, escapeHtml } from './markdown.js';

export function mountDocs(root, workspace) {
  let currentId = null;
  let mode = 'preview'; // 'edit' | 'preview'
  let typingTimer = null;

  root.innerHTML = `
    <div class="docs">
      <aside class="docs-list">
        <button class="primary small" data-act="new" type="button">＋ مستند جديد</button>
        <select class="docs-select" aria-label="اختر مستنداً"></select>
        <ul class="docs-items"></ul>
      </aside>
      <section class="doc-editor">
        <div class="doc-empty">
          <div class="empty-icon">📝</div>
          <h2>لا توجد مستندات بعد</h2>
          <p>اطلب من الوكيل: «اكتب لي خطة مشروع فِكرة للربع القادم»، أو أنشئ مستنداً بنفسك.</p>
        </div>
        <div class="doc-body" hidden>
          <div class="doc-toolbar">
            <input class="doc-title" aria-label="عنوان المستند" />
            <div class="seg" role="group" aria-label="وضع العرض">
              <button type="button" data-mode="preview">معاينة</button>
              <button type="button" data-mode="edit">تعديل</button>
            </div>
            <button class="icon-btn" data-act="md" type="button" title="تنزيل Markdown" aria-label="تنزيل Markdown">⬇️</button>
            <button class="icon-btn" data-act="print" type="button" title="طباعة / حفظ PDF" aria-label="طباعة أو حفظ PDF">🖨️</button>
            <button class="icon-btn" data-act="delete" type="button" title="حذف المستند" aria-label="حذف المستند">🗑️</button>
          </div>
          <textarea class="doc-text" dir="auto" placeholder="اكتب هنا… (يدعم تنسيق Markdown: # عنوان، **غامق**، - قائمة، | جدول |)"></textarea>
          <article class="doc-preview msg-like"></article>
        </div>
      </section>
    </div>`;

  const $ = (s) => root.querySelector(s);
  const titleEl = $('.doc-title');
  const textEl = $('.doc-text');
  const previewEl = $('.doc-preview');

  function current() { return workspace.docs().find((d) => d.id === currentId) || null; }

  function renderList() {
    const docs = workspace.docs();
    if (!docs.some((d) => d.id === currentId)) currentId = docs[0]?.id ?? null;
    $('.docs-items').innerHTML = docs
      .map((d) => `<li><button type="button" data-id="${d.id}" class="${d.id === currentId ? 'active' : ''}">${escapeHtml(d.title)}</button></li>`)
      .join('');
    $('.docs-select').innerHTML = docs
      .map((d) => `<option value="${d.id}"${d.id === currentId ? ' selected' : ''}>${escapeHtml(d.title)}</option>`)
      .join('');
    $('.docs-select').hidden = !docs.length;
  }

  function renderEditor() {
    const doc = current();
    $('.doc-empty').hidden = Boolean(doc);
    $('.doc-body').hidden = !doc;
    if (!doc) return;
    if (document.activeElement !== titleEl) titleEl.value = doc.title;
    if (document.activeElement !== textEl) textEl.value = doc.content;
    previewEl.innerHTML = doc.content.trim() ? renderMarkdown(doc.content) : '<p class="muted">المستند فارغ. اضغط «تعديل» للكتابة.</p>';
    textEl.hidden = mode !== 'edit';
    previewEl.hidden = mode !== 'preview';
    root.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  }

  function render() { renderList(); renderEditor(); }

  function select(id, newMode) {
    flush();
    currentId = id;
    if (newMode) mode = newMode;
    render();
  }

  function flush() {
    if (!typingTimer) return;
    clearTimeout(typingTimer);
    typingTimer = null;
    const doc = current();
    if (doc && (doc.content !== textEl.value || doc.title !== titleEl.value)) {
      workspace.updateDoc(doc.id, { content: textEl.value, title: titleEl.value });
    }
  }

  const queue = () => { clearTimeout(typingTimer); typingTimer = setTimeout(() => { typingTimer = 1; flush(); }, 600); };
  textEl.addEventListener('input', queue);
  titleEl.addEventListener('input', queue);
  titleEl.addEventListener('blur', flush);
  textEl.addEventListener('blur', flush);

  root.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.id) return select(btn.dataset.id);
    if (btn.dataset.mode) { flush(); mode = btn.dataset.mode; renderEditor(); if (mode === 'edit') textEl.focus(); return; }
    const doc = current();
    switch (btn.dataset.act) {
      case 'new': {
        flush();
        const d = workspace.createDoc('مستند جديد', '');
        select(d.id, 'edit');
        titleEl.focus();
        titleEl.select();
        break;
      }
      case 'delete':
        if (doc && confirm(`حذف المستند «${doc.title}»؟`)) workspace.deleteDoc(doc.id);
        break;
      case 'md':
        if (doc) download(`${doc.title}.md`, doc.content, 'text/markdown');
        break;
      case 'print':
        if (doc) printDoc(doc);
        break;
      default:
    }
  });
  $('.docs-select').addEventListener('change', (e) => select(e.target.value));

  workspace.onChange((kind) => { if (kind === 'docs' || kind === 'load') render(); });

  return {
    flush,
    /** يفتح مستنداً (يستخدمه الوكيل حتى يرى المستخدم ما كُتب). */
    show(id) { select(id, 'preview'); },
    render,
  };
}

function download(name, text, type) {
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` })),
    download: name.replace(/[\\/:*?"<>|]/g, '-'),
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function printDoc(doc) {
  const w = window.open('', '_blank');
  if (!w) { alert('اسمح بالنوافذ المنبثقة لهذا الموقع حتى تعمل الطباعة.'); return; }
  w.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${escapeHtml(doc.title)}</title>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;600;700&display=swap" rel="stylesheet">
<style>
body{font-family:'IBM Plex Sans Arabic',system-ui,sans-serif;max-width:760px;margin:32px auto;padding:0 24px;line-height:1.8;color:#1c1f2e}
h1.title{font-size:26px;border-bottom:2px solid #4338ca;padding-bottom:8px}
table{border-collapse:collapse;width:100%;margin:10px 0}th,td{border:1px solid #d0d3e0;padding:6px 10px;text-align:start}th{background:#eef0ff}
code{background:#f1f2f8;padding:1px 5px;border-radius:4px}pre{background:#f1f2f8;padding:12px;border-radius:8px;direction:ltr;text-align:left;white-space:pre-wrap}
@media print{body{margin:0}}
</style></head><body><h1 class="title">${escapeHtml(doc.title)}</h1>${renderMarkdown(doc.content)}
<script>document.fonts.ready.then(()=>setTimeout(()=>print(),150))<\/script></body></html>`);
  w.document.close();
}
