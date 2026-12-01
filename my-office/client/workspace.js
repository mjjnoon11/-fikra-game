// مساحة العمل: المستندات والرسوم البيانية المرتبطة بالملف المفتوح.
// تُخزَّن داخل لقطة الملف نفسها (custom.office) فتُحفظ وتُصدَّر وتُنسخ احتياطياً مع الجدول.

const newId = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

export function createWorkspace(getWorkbook) {
  let state = { docs: [], charts: [] };
  const listeners = new Set();

  function emit(kind) {
    const wb = getWorkbook();
    if (wb) {
      const custom = { ...(wb.getCustomMetadata?.() || {}), office: state };
      wb.setCustomMetadata(custom);
    }
    listeners.forEach((fn) => fn(kind));
  }

  return {
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** يُستدعى بعد فتح ملف: يقرأ المستندات والرسوم من اللقطة. */
    load() {
      const office = getWorkbook()?.getCustomMetadata?.()?.office;
      state = {
        docs: Array.isArray(office?.docs) ? office.docs : [],
        charts: Array.isArray(office?.charts) ? office.charts : [],
      };
      listeners.forEach((fn) => fn('load'));
    },

    // ---------- المستندات ----------
    docs: () => state.docs,
    findDoc(titleOrId) {
      const key = norm(titleOrId);
      return state.docs.find((d) => d.id === titleOrId) || state.docs.find((d) => norm(d.title) === key);
    },
    createDoc(title = 'مستند جديد', content = '') {
      const doc = { id: newId('d'), title: String(title).slice(0, 120), content, updatedAt: Date.now() };
      state.docs = [doc, ...state.docs];
      emit('docs');
      return doc;
    },
    updateDoc(id, patch) {
      const doc = state.docs.find((d) => d.id === id);
      if (!doc) return null;
      Object.assign(doc, patch, { updatedAt: Date.now() });
      if (patch.title !== undefined) doc.title = String(patch.title).slice(0, 120) || 'بدون عنوان';
      emit('docs');
      return doc;
    },
    deleteDoc(id) {
      state.docs = state.docs.filter((d) => d.id !== id);
      emit('docs');
    },

    // ---------- الرسوم البيانية ----------
    charts: () => state.charts,
    findChart(titleOrId) {
      const key = norm(titleOrId);
      return state.charts.find((c) => c.id === titleOrId) || state.charts.find((c) => norm(c.title) === key);
    },
    /** ينشئ رسماً أو يستبدل رسماً بنفس العنوان. */
    upsertChart(spec) {
      const existing = this.findChart(spec.title);
      if (existing) {
        Object.assign(existing, spec, { id: existing.id, updatedAt: Date.now() });
        emit('charts');
        return existing;
      }
      const chart = { id: newId('c'), ...spec, updatedAt: Date.now() };
      state.charts = [...state.charts, chart];
      emit('charts');
      return chart;
    },
    deleteChart(id) {
      state.charts = state.charts.filter((c) => c.id !== id);
      emit('charts');
    },

    /** ملخص قصير يُرسل للوكيل في سياق كل رسالة. */
    summary() {
      return {
        documents: state.docs.map((d) => ({ title: d.title, characters: d.content.length })),
        charts: state.charts.map((c) => ({ title: c.title, type: c.type, sheet: c.sheet, labels: c.labels, series: c.series })),
      };
    },
  };
}
