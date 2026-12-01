// إدارة الملفات: الخادم هو المصدر الأساسي، ونسخة في المتصفح كاحتياط.
// إذا فقد الخادم ملفاته (مثلاً إعادة تشغيل على خطة مجانية بلا قرص دائم)
// تُعاد رفع النسخة المحلية الأحدث تلقائياً عند الفتح التالي.

const INDEX_KEY = 'office:index';
const fileKey = (id) => `office:file:${id}`;

export function createFileStore(api, ls) {
  let index = [];
  try { index = JSON.parse(ls.get(INDEX_KEY) || '[]'); } catch { index = []; }
  const state = { online: false };

  const saveIndex = () => ls.set(INDEX_KEY, JSON.stringify(index));
  const upsertIndex = (meta) => {
    const i = index.findIndex((f) => f.id === meta.id);
    if (i >= 0) index[i] = { ...index[i], ...meta }; else index.push(meta);
    index.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    saveIndex();
  };
  const readLocal = (id) => {
    try { return JSON.parse(ls.get(fileKey(id)) || 'null'); } catch { return null; }
  };

  return {
    get online() { return state.online; },

    list: () => index.slice(),

    async sync() {
      const { files } = await api('/api/files');
      state.online = true;
      const remote = new Map(files.map((f) => [f.id, f]));
      // ارفع النسخ المحلية الأحدث أو غير الموجودة على الخادم
      for (const meta of index) {
        const r = remote.get(meta.id);
        if (!r || (meta.updatedAt || 0) > (r.updatedAt || 0)) {
          const local = readLocal(meta.id);
          if (local?.snapshot) {
            try {
              await api(`/api/files/${meta.id}`, { method: 'PUT', body: local });
              remote.set(meta.id, { id: meta.id, name: local.name, updatedAt: local.updatedAt });
            } catch { /* نحاول لاحقاً */ }
          }
        }
      }
      for (const r of remote.values()) upsertIndex({ id: r.id, name: r.name, updatedAt: r.updatedAt });
    },

    create(name) {
      const id = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      // ملف جديد بورقة واحدة باسم عربي بدل "Sheet1"
      const snapshot = {
        id,
        name: name || 'ملف جديد',
        sheetOrder: ['main'],
        sheets: { main: { id: 'main', name: 'الورقة 1' } },
      };
      const file = { id, name: snapshot.name, updatedAt: Date.now(), snapshot };
      upsertIndex({ id, name: file.name, updatedAt: file.updatedAt });
      return file;
    },

    async load(id) {
      const local = readLocal(id);
      if (state.online) {
        try {
          const remote = await api(`/api/files/${id}`);
          if (!local || (remote.updatedAt || 0) >= (local.updatedAt || 0)) {
            // نحدّث النسخة المحلية فوراً؛ وإلا بقيت قديمة، وإذا فقد الخادم ملفاته
            // أعادت sync() رفع النسخة القديمة فوق الأحدث.
            ls.set(fileKey(id), JSON.stringify(remote));
            upsertIndex({ id, name: remote.name, updatedAt: remote.updatedAt });
            return remote;
          }
        } catch { /* نستخدم المحلي */ }
      }
      if (local) return local;
      const meta = index.find((f) => f.id === id);
      return meta ? { ...meta, snapshot: null } : null;
    },

    /** يحفظ محلياً ثم على الخادم. يعيد true إذا نجح الحفظ على الخادم. */
    async save({ id, name, snapshot, activeSheet }) {
      const record = { id, name, updatedAt: Date.now(), activeSheet, snapshot };
      ls.set(fileKey(id), JSON.stringify(record));
      upsertIndex({ id, name, updatedAt: record.updatedAt });
      try {
        await api(`/api/files/${id}`, { method: 'PUT', body: record });
        state.online = true;
        return true;
      } catch {
        state.online = false;
        return false;
      }
    },

    async remove(id) {
      index = index.filter((f) => f.id !== id);
      saveIndex();
      ls.del(fileKey(id));
      try { await api(`/api/files/${id}`, { method: 'DELETE' }); } catch { /* ignore */ }
    },
  };
}
