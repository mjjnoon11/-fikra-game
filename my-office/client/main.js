import { createUniver, LocaleType } from '@univerjs/presets';
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core';
import SheetsCoreArSA from '@univerjs/preset-sheets-core/locales/ar-SA';
import '@univerjs/preset-sheets-core/lib/index.css';

import { api, setPassword, getPassword, AuthError } from './api.js';
import { createFileStore } from './files.js';
import { createToolRunner, describeTool } from './tools.js';
import { renderMarkdown, escapeHtml } from './markdown.js';

const $ = (sel) => document.querySelector(sel);
const MAX_STEPS = 30;

const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

// ---------------- Univer ----------------

const { univerAPI } = createUniver({
  locale: LocaleType.AR_SA,
  locales: { [LocaleType.AR_SA]: SheetsCoreArSA },
  presets: [UniverSheetsCorePreset({ container: 'sheet' })],
});

const tools = createToolRunner(() => univerAPI);
window.__office = { univerAPI, tools }; // للفحص والاختبار من أدوات المطوّر
const store = createFileStore(api, ls);

let currentFile = null; // { id, name }
let loading = false;

function openWorkbook(file) {
  loading = true;
  const prev = univerAPI.getActiveWorkbook();
  if (prev) univerAPI.disposeUnit(prev.getId());
  const snapshot = file.snapshot ? { ...file.snapshot } : { name: file.name, sheetOrder: [] };
  snapshot.id = file.id;
  snapshot.name = file.name;
  const wb = univerAPI.createWorkbook(snapshot);
  const lastSheet = file.activeSheet || ls.get(`office:sheet:${file.id}`);
  const target = lastSheet && wb.getSheets().find((s) => s.getSheetId() === lastSheet);
  if (target) wb.setActiveSheet(target);
  currentFile = { id: file.id, name: file.name };
  lastSavedJson = JSON.stringify(snapshotNow()) + (univerAPI.getActiveWorkbook()?.getActiveSheet()?.getSheetId() || '');
  loading = false;
  ls.set('office:last-file', file.id);
  renderFileBar();
  loadChat();
}

function snapshotNow() {
  return univerAPI.getActiveWorkbook()?.save() ?? null;
}

// ---------------- الحفظ التلقائي ----------------

let lastSavedJson = '';
let saveTimer = null;

function setSaveState(state) {
  const el = $('#save-state');
  el.dataset.state = state;
  el.textContent = { saved: 'محفوظ ✓', saving: 'جارٍ الحفظ…', dirty: 'تغييرات غير محفوظة', offline: 'محفوظ على الجهاز فقط' }[state] || '';
}

function scheduleSave(delay = 1500) {
  if (loading || !currentFile) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, delay);
}

async function saveNow() {
  clearTimeout(saveTimer);
  if (!currentFile) return;
  const snap = snapshotNow();
  if (!snap) return;
  const json = JSON.stringify(snap) + (univerAPI.getActiveWorkbook()?.getActiveSheet()?.getSheetId() || '');
  if (json === lastSavedJson) { setSaveState(store.online ? 'saved' : 'offline'); return; }
  setSaveState('saving');
  const activeSheet = univerAPI.getActiveWorkbook()?.getActiveSheet()?.getSheetId();
  const ok = await store.save({ id: currentFile.id, name: currentFile.name, snapshot: snap, activeSheet });
  lastSavedJson = json;
  setSaveState(ok ? 'saved' : 'offline');
}

const onAnyCommand = () => {
  if (loading || !currentFile) return;
  const sheet = univerAPI.getActiveWorkbook()?.getActiveSheet();
  if (sheet) ls.set(`office:sheet:${currentFile.id}`, sheet.getSheetId());
  scheduleSave();
};
if (univerAPI.Event?.CommandExecuted) univerAPI.addEvent(univerAPI.Event.CommandExecuted, onAnyCommand);
else univerAPI.onCommandExecuted?.(onAnyCommand);
window.addEventListener('beforeunload', () => { saveNow(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) saveNow(); });

// ---------------- شريط الملفات ----------------

function renderFileBar() {
  const sel = $('#file-select');
  sel.innerHTML = store.list()
    .map((f) => `<option value="${escapeHtml(f.id)}"${f.id === currentFile?.id ? ' selected' : ''}>${escapeHtml(f.name)}</option>`)
    .join('');
}

async function switchFile(id) {
  if (id === currentFile?.id) return;
  await saveNow();
  const file = await store.load(id);
  if (file) openWorkbook(file);
}

$('#file-select').addEventListener('change', (e) => switchFile(e.target.value));

$('#btn-new').addEventListener('click', async () => {
  const name = prompt('اسم الملف الجديد:', 'ملف جديد');
  if (!name) return;
  await saveNow();
  openWorkbook(store.create(name.trim()));
  lastSavedJson = '';
  await saveNow();
});

$('#btn-rename').addEventListener('click', async () => {
  if (!currentFile) return;
  const name = prompt('الاسم الجديد:', currentFile.name);
  if (!name || name.trim() === currentFile.name) return;
  currentFile.name = name.trim();
  univerAPI.getActiveWorkbook()?.setName(currentFile.name);
  lastSavedJson = '';
  await saveNow();
  renderFileBar();
});

$('#btn-delete').addEventListener('click', async () => {
  if (!currentFile) return;
  if (!confirm(`حذف «${currentFile.name}» نهائياً؟ لا يمكن التراجع عن هذا.`)) return;
  const id = currentFile.id;
  currentFile = null;
  await store.remove(id);
  ls.del(`office:chat:${id}`);
  const next = store.list()[0];
  openWorkbook(next ? await store.load(next.id) : store.create('ملفي الأول'));
  if (!next) { lastSavedJson = ''; await saveNow(); }
});

$('#btn-export').addEventListener('click', async () => {
  await saveNow();
  const data = JSON.stringify({ format: 'my-office/v1', name: currentFile.name, snapshot: snapshotNow() });
  const blob = new Blob([data], { type: 'application/json' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: `${currentFile.name}.office.json`,
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

$('#btn-import').addEventListener('click', () => $('#import-input').click());
$('#import-input').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (!data.snapshot) throw new Error();
    await saveNow();
    const file = store.create(data.name || f.name.replace(/\.office\.json$|\.json$/, ''));
    file.snapshot = data.snapshot;
    openWorkbook(file);
    lastSavedJson = '';
    await saveNow();
  } catch {
    alert('الملف غير صالح. استورد ملفاً صدّرته من «مكتبي الذكي».');
  }
});

// ---------------- المحادثة ----------------

let messages = []; // رسائل Claude API كما هي (تشمل كتل التفكير وكتل الأدوات دون تعديل)
let log = [];      // ما يُعرض للمستخدم
let busy = false;
let abortCtrl = null;

const chatKey = () => `office:chat:${currentFile?.id}`;

function loadChat() {
  messages = [];
  log = [];
  try {
    const saved = JSON.parse(ls.get(chatKey()) || 'null');
    if (saved) { messages = saved.messages || []; log = saved.log || []; }
  } catch { /* ignore */ }
  renderLog();
}

function persistChat() {
  if (!currentFile) return;
  // المحادثات الطويلة جداً قد تتجاوز سعة التخزين؛ عندها نحفظ السجل المعروض فقط.
  if (!ls.set(chatKey(), JSON.stringify({ messages, log }))) {
    ls.set(chatKey(), JSON.stringify({ messages: [], log }));
  }
}

const SUGGESTIONS = [
  'أنشئ لي جدول مصاريف شهري بأعمدة: التاريخ، البند، الفئة، المبلغ — مع إجمالي تلقائي',
  'سجّل مصروف اليوم: بنزين 80، غداء 45، قهوة 18',
  'سوّ لي خطة مذاكرة أسبوعية للإنجليزي، ساعة كل يوم',
  'أنشئ قائمة مهام بأعمدة: المهمة، الأولوية، الموعد، الحالة',
];

function renderLog() {
  const box = $('#messages');
  if (!log.length) {
    box.innerHTML = `
      <div class="empty">
        <div class="empty-icon">✨</div>
        <h2>أهلاً بك في مكتبك الذكي</h2>
        <p>اطلب ما تريد بالعربي، وسأعمل على الجدول أمامك مباشرة.</p>
        <div class="chips">${SUGGESTIONS.map((s) => `<button class="chip" type="button">${escapeHtml(s)}</button>`).join('')}</div>
      </div>`;
    box.querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => send(b.textContent)));
    return;
  }
  box.innerHTML = log.map(renderEntry).join('');
  box.scrollTop = box.scrollHeight;
}

function renderEntry(e) {
  if (e.kind === 'user') return `<div class="msg user">${escapeHtml(e.text).replace(/\n/g, '<br>')}</div>`;
  if (e.kind === 'assistant') return `<div class="msg assistant">${renderMarkdown(e.text)}</div>`;
  if (e.kind === 'tool') {
    return `<div class="tool ${e.error ? 'err' : ''}"><span>${e.error ? '⚠️' : '🛠️'}</span> ${escapeHtml(e.text)}</div>`;
  }
  if (e.kind === 'error') return `<div class="msg error">${escapeHtml(e.text)}</div>`;
  return '';
}

function pushLog(entry) {
  log.push(entry);
  renderLog();
}

function setBusy(on, label = 'يفكّر…') {
  busy = on;
  $('#send').hidden = on;
  $('#stop').hidden = !on;
  $('#status').hidden = !on;
  $('#status-text').textContent = label;
  $('#input').disabled = false;
}

function contextBlock() {
  const now = new Date();
  const iso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const day = now.toLocaleDateString('ar-SA-u-ca-gregory', { weekday: 'long' });
  return `<context>\ntoday: ${iso} (${day})\nworkbook: ${JSON.stringify(tools.overview())}\n</context>`;
}

async function send(text) {
  text = String(text || '').trim();
  if (!text || busy || !currentFile) return;
  $('#input').value = '';
  autoGrow();
  showPane('chat');

  const startLen = messages.length;
  const startLog = log.length;
  messages.push({ role: 'user', content: [{ type: 'text', text: contextBlock() }, { type: 'text', text }] });
  pushLog({ kind: 'user', text });
  setBusy(true);
  abortCtrl = new AbortController();

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const res = await api('/api/chat', { method: 'POST', body: { messages }, signal: abortCtrl.signal });

      if (res.stop_reason === 'refusal') {
        // نحذف الجولة المرفوضة حتى يبقى سجل المحادثة سليماً للطلبات التالية.
        messages.length = startLen;
        pushLog({ kind: 'error', text: 'اعتذر النموذج عن تنفيذ هذا الطلب. جرّب صياغة مختلفة.' });
        break;
      }

      messages.push({ role: 'assistant', content: res.content });

      for (const block of res.content) {
        if (block.type === 'text' && block.text.trim()) pushLog({ kind: 'assistant', text: block.text });
        if (block.type === 'server_tool_use') pushLog({ kind: 'tool', text: describeTool(block.name, block.input) });
      }

      if (res.stop_reason === 'pause_turn') continue; // بحث الويب يحتاج متابعة
      if (res.stop_reason === 'max_tokens') {
        pushLog({ kind: 'error', text: 'توقّف الرد لأنه طويل جداً. اطلب منه المتابعة.' });
        break;
      }
      if (res.stop_reason !== 'tool_use') break;

      const results = [];
      for (const block of res.content) {
        if (block.type !== 'tool_use') continue;
        $('#status-text').textContent = describeTool(block.name, block.input) + '…';
        let content;
        let isError = false;
        try {
          if (!tools.has(block.name)) throw new Error(`أداة غير معروفة: ${block.name}`);
          content = JSON.stringify(await tools.run(block.name, block.input));
        } catch (err) {
          isError = true;
          content = String(err?.message || err);
        }
        pushLog({ kind: 'tool', text: describeTool(block.name, block.input), error: isError });
        results.push({ type: 'tool_result', tool_use_id: block.id, content, ...(isError ? { is_error: true } : {}) });
      }
      // كل النتائج في رسالة واحدة (مهم لاستدعاء الأدوات المتوازي).
      messages.push({ role: 'user', content: results });
      $('#status-text').textContent = 'يفكّر…';
      if (step === MAX_STEPS - 1) pushLog({ kind: 'error', text: 'توقّف الوكيل بعد عدد كبير من الخطوات. اطلب منه المتابعة إن لزم.' });
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      messages.length = startLen;
      log.length = startLog + 1;
      pushLog({ kind: 'error', text: 'أوقفتَ الطلب.' });
    } else if (err instanceof AuthError) {
      messages.length = startLen;
      showLogin('كلمة المرور مطلوبة أو غير صحيحة.');
    } else {
      messages.length = startLen;
      pushLog({ kind: 'error', text: err.message || 'حدث خطأ غير متوقع.' });
    }
  } finally {
    abortCtrl = null;
    setBusy(false);
    persistChat();
    saveNow();
  }
}

$('#composer').addEventListener('submit', (e) => { e.preventDefault(); send($('#input').value); });
$('#input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send($('#input').value); }
});
function autoGrow() {
  const el = $('#input');
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 160) + 'px';
}
$('#input').addEventListener('input', autoGrow);
$('#stop').addEventListener('click', () => abortCtrl?.abort());
$('#btn-clear-chat').addEventListener('click', () => {
  if (busy || !log.length) return;
  if (!confirm('بدء محادثة جديدة؟ الجدول لن يتأثر.')) return;
  messages = [];
  log = [];
  persistChat();
  renderLog();
});

// ---------------- الجوال: التبديل بين المحادثة والجدول ----------------

function showPane(which) {
  document.body.dataset.pane = which;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.pane === which));
  if (which === 'sheet') requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}
document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showPane(t.dataset.pane)));

// ---------------- تسجيل الدخول ----------------

function showLogin(msg) {
  $('#login-error').textContent = msg || '';
  $('#login').hidden = false;
  $('#login-password').focus();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  setPassword($('#login-password').value);
  try {
    await api('/api/login', { method: 'POST' });
    $('#login').hidden = true;
    if (!currentFile) await boot();
  } catch (err) {
    $('#login-error').textContent = err instanceof AuthError ? 'كلمة المرور غير صحيحة.' : err.message;
  }
});

// ---------------- البدء ----------------

async function boot() {
  const cfg = await api('/api/config').catch(() => ({}));
  if (cfg.model) $('#model').textContent = cfg.model;
  if (cfg.hasKey === false) {
    pushLog({ kind: 'error', text: 'تنبيه: مفتاح Claude API غير مضبوط على الخادم بعد، لذا لن يرد الوكيل. أضف ANTHROPIC_API_KEY في إعدادات الخادم.' });
  }
  if (cfg.needsPassword && !getPassword()) { showLogin(); return; }
  try {
    await store.sync();
  } catch (err) {
    if (err instanceof AuthError) { showLogin('كلمة المرور غير صحيحة.'); return; }
    setSaveState('offline');
  }
  const lastId = ls.get('office:last-file');
  const pick = store.list().find((f) => f.id === lastId) || store.list()[0];
  const file = pick ? await store.load(pick.id) : null;
  openWorkbook(file || store.create('ملفي الأول'));
  if (!pick) { lastSavedJson = ''; await saveNow(); }
  setSaveState(store.online ? 'saved' : 'offline');
}

showPane('chat');
boot();
