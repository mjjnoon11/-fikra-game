// مكتبي الذكي — خادم Node.js
// يقدّم الواجهة المبنية من public/، ويحفظ الملفات، ويتوسّط بين المتصفح و Claude API
// بحيث لا يصل مفتاح API إلى المتصفح أبداً. أدوات الجدول نفسها تُنفَّذ في المتصفح.

import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { SYSTEM_PROMPT, TOOLS } from './agent-config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(here, 'public');
const PORT = Number(process.env.PORT) || 3100;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(here, 'data'));
const FILES_DIR = path.join(DATA_DIR, 'files');
const APP_PASSWORD = process.env.APP_PASSWORD || '';
const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-5';
const EFFORT = process.env.CLAUDE_EFFORT || 'medium';
const MAX_BODY = 8 * 1024 * 1024;

const anthropic = process.env.ANTHROPIC_API_KEY ? new Anthropic() : null;

await fs.mkdir(FILES_DIR, { recursive: true });

if (!APP_PASSWORD) {
  console.warn('⚠️  APP_PASSWORD غير مضبوط — أي شخص يعرف الرابط يستطيع استخدام الوكيل على حسابك.');
}
if (!anthropic) {
  console.warn('⚠️  ANTHROPIC_API_KEY غير مضبوط — المحادثة مع الوكيل لن تعمل حتى تضيفه.');
}

// ---------- أدوات مساعدة ----------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('الطلب أكبر من المسموح'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('JSON غير صالح'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function passwordOk(req) {
  if (!APP_PASSWORD) return true;
  const given = Buffer.from(String(req.headers['x-app-password'] || ''));
  const expected = Buffer.from(APP_PASSWORD);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const FILE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const filePath = (id) => path.join(FILES_DIR, `${id}.json`);

async function writeAtomic(target, data) {
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, data);
  await fs.rename(tmp, target);
}

// ---------- الملفات ----------

async function listFiles() {
  const names = await fs.readdir(FILES_DIR);
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      const f = JSON.parse(await fs.readFile(path.join(FILES_DIR, n), 'utf8'));
      out.push({ id: f.id, name: f.name, updatedAt: f.updatedAt });
    } catch { /* ملف تالف: نتجاهله */ }
  }
  return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

async function handleFiles(req, res, id) {
  if (!id) {
    if (req.method === 'GET') return sendJson(res, 200, { files: await listFiles() });
    return sendJson(res, 405, { error: 'طريقة غير مدعومة' });
  }
  if (!FILE_ID.test(id)) return sendJson(res, 400, { error: 'معرّف ملف غير صالح' });

  if (req.method === 'GET') {
    if (!existsSync(filePath(id))) return sendJson(res, 404, { error: 'الملف غير موجود' });
    return sendJson(res, 200, JSON.parse(await fs.readFile(filePath(id), 'utf8')));
  }
  if (req.method === 'PUT') {
    const body = await readBody(req);
    if (!body.snapshot || typeof body.snapshot !== 'object') {
      return sendJson(res, 400, { error: 'snapshot مفقود' });
    }
    const record = {
      id,
      name: String(body.name || 'ملف بدون اسم').slice(0, 120),
      updatedAt: Number(body.updatedAt) || Date.now(),
      activeSheet: typeof body.activeSheet === 'string' ? body.activeSheet.slice(0, 64) : undefined,
      snapshot: body.snapshot,
    };
    await writeAtomic(filePath(id), JSON.stringify(record));
    return sendJson(res, 200, { ok: true, updatedAt: record.updatedAt });
  }
  if (req.method === 'DELETE') {
    await fs.rm(filePath(id), { force: true });
    return sendJson(res, 200, { ok: true });
  }
  return sendJson(res, 405, { error: 'طريقة غير مدعومة' });
}

// ---------- الوكيل ----------

function validMessages(messages) {
  return (
    Array.isArray(messages) &&
    messages.length > 0 &&
    messages.length <= 400 &&
    messages.every((m) => m && (m.role === 'user' || m.role === 'assistant') && m.content != null)
  );
}

async function handleChat(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'طريقة غير مدعومة' });
  if (!anthropic) {
    return sendJson(res, 503, { error: 'مفتاح ANTHROPIC_API_KEY غير مضبوط على الخادم.' });
  }
  const { messages } = await readBody(req);
  if (!validMessages(messages)) return sendJson(res, 400, { error: 'صيغة المحادثة غير صالحة' });

  try {
    // البث (stream) يحمي من انتهاء مهلة الطلب في الردود الطويلة؛ نعيد الرسالة كاملة في النهاية.
    const stream = anthropic.beta.messages.stream({
      model: MODEL,
      max_tokens: 32000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: EFFORT },
      cache_control: { type: 'ephemeral' },
      system: SYSTEM_PROMPT,
      tools: TOOLS,
      messages,
    });
    req.on('close', () => { if (!res.writableEnded) stream.abort(); });
    const msg = await stream.finalMessage();
    return sendJson(res, 200, {
      content: msg.content,
      stop_reason: msg.stop_reason,
      stop_details: msg.stop_details ?? null,
      usage: msg.usage,
      model: msg.model,
    });
  } catch (err) {
    if (err instanceof Anthropic.APIUserAbortError) return;
    let status = 502;
    let message = 'تعذّر الاتصال بـ Claude. حاول مرة أخرى.';
    if (err instanceof Anthropic.AuthenticationError) {
      status = 500; message = 'مفتاح API غير صالح. تحقّق من ANTHROPIC_API_KEY.';
    } else if (err instanceof Anthropic.PermissionDeniedError) {
      status = 500; message = 'مفتاح API لا يملك صلاحية لهذا النموذج.';
    } else if (err instanceof Anthropic.RateLimitError) {
      status = 429; message = 'تم تجاوز حد الطلبات مؤقتاً. انتظر دقيقة ثم أعد المحاولة.';
    } else if (err instanceof Anthropic.BadRequestError) {
      status = 400; message = `طلب غير صالح: ${err.message}`;
    } else if (err instanceof Anthropic.APIError) {
      message = `خطأ من Claude API (${err.status ?? '؟'}): ${err.message}`;
    }
    console.error('[chat]', err?.message || err);
    return sendJson(res, status, { error: message });
  }
}

// ---------- الملفات الثابتة ----------

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const target = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!target.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403); return res.end();
  }
  let stat;
  try { stat = await fs.stat(target); } catch { stat = null; }
  const file = stat?.isFile() ? target : path.join(PUBLIC_DIR, 'index.html');
  const ext = path.extname(file);
  const hashed = file.includes(`${path.sep}build${path.sep}chunks${path.sep}`) || file.includes(`${path.sep}build${path.sep}assets${path.sep}`);
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-cache' : hashed ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Accept-Encoding',
  };
  const compressible = ['.js', '.css', '.html', '.json', '.svg', '.webmanifest'].includes(ext);
  if (compressible && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    const gz = await gzipCached(file);
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
    return res.end(req.method === 'HEAD' ? undefined : gz);
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

// ملفات الواجهة ثابتة بعد البناء، فنضغطها مرة واحدة ونحتفظ بها في الذاكرة.
const gzCache = new Map();
async function gzipCached(file) {
  const { mtimeMs } = await fs.stat(file);
  const hit = gzCache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.data;
  const data = zlib.gzipSync(await fs.readFile(file), { level: 6 });
  gzCache.set(file, { mtimeMs, data });
  return data;
}

// ---------- التوجيه ----------

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  try {
    if (pathname === '/api/health') return sendJson(res, 200, { ok: true });
    if (pathname === '/api/config') {
      return sendJson(res, 200, {
        needsPassword: Boolean(APP_PASSWORD),
        hasKey: Boolean(anthropic),
        model: MODEL,
      });
    }
    if (pathname.startsWith('/api/')) {
      if (!passwordOk(req)) return sendJson(res, 401, { error: 'كلمة المرور غير صحيحة' });
      if (pathname === '/api/login') return sendJson(res, 200, { ok: true });
      if (pathname === '/api/chat') return await handleChat(req, res);
      const m = pathname.match(/^\/api\/files(?:\/([^/]+))?$/);
      if (m) return await handleFiles(req, res, m[1]);
      return sendJson(res, 404, { error: 'غير موجود' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405); return res.end();
    }
    return await serveStatic(req, res, pathname);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) sendJson(res, err.status || 500, { error: err.message || 'خطأ في الخادم' });
  }
});

server.listen(PORT, () => {
  console.log(`مكتبي الذكي يعمل على http://localhost:${PORT} (النموذج: ${MODEL})`);
});
