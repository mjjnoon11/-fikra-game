// تحويل بين لقطة Univer وملفات Excel ‏(.xlsx) باستخدام ExcelJS (تُحمَّل عند الحاجة فقط).
// يُنقل: القيم، المعادلات، الخط الغامق/المائل/اللون/الحجم، لون الخلفية، تنسيق الأرقام،
// المحاذاة والتفاف النص، عرض الأعمدة، الدمج، تجميد الصفوف/الأعمدة، واتجاه الورقة.

const PX_PER_CHAR = 7; // تقريب عرض العمود: بكسل ↔ وحدة Excel
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const H_ALIGN = { 1: 'left', 2: 'center', 3: 'right' };
const H_ALIGN_BACK = { left: 1, center: 2, right: 3 };

async function loadExcelJS() {
  const mod = await import('exceljs');
  return mod.default || mod;
}

const toArgb = (hex) => {
  const h = String(hex || '').replace('#', '');
  if (/^[0-9a-f]{6}$/i.test(h)) return `FF${h.toUpperCase()}`;
  if (/^[0-9a-f]{8}$/i.test(h)) return h.toUpperCase();
  return null;
};
const fromArgb = (argb) => (argb && /^[0-9a-f]{8}$/i.test(argb) ? `#${argb.slice(2).toLowerCase()}` : null);

// ---------------- تصدير ----------------

export async function exportXlsx(snapshot, fileName) {
  const ExcelJS = await loadExcelJS();
  const book = new ExcelJS.Workbook();
  book.creator = 'مكتبي الذكي';
  book.created = new Date();
  const styles = snapshot.styles || {};

  for (const sheetId of snapshot.sheetOrder || Object.keys(snapshot.sheets || {})) {
    const sh = snapshot.sheets[sheetId];
    if (!sh) continue;
    const freeze = sh.freeze || {};
    const ws = book.addWorksheet(String(sh.name || 'Sheet').slice(0, 31), {
      views: [{
        rightToLeft: sh.rightToLeft === 1,
        ...(freeze.ySplit > 0 || freeze.xSplit > 0
          ? { state: 'frozen', ySplit: Math.max(0, freeze.ySplit || 0), xSplit: Math.max(0, freeze.xSplit || 0) }
          : {}),
      }],
    });

    for (const [c, col] of Object.entries(sh.columnData || {})) {
      if (col?.w) ws.getColumn(Number(c) + 1).width = Math.round((col.w / PX_PER_CHAR) * 10) / 10;
      if (col?.hd === 1) ws.getColumn(Number(c) + 1).hidden = true;
    }
    for (const [r, row] of Object.entries(sh.rowData || {})) {
      if (row?.h && row.ia === 0) ws.getRow(Number(r) + 1).height = row.h * 0.75;
    }

    for (const [r, row] of Object.entries(sh.cellData || {})) {
      for (const [c, cell] of Object.entries(row || {})) {
        if (!cell) continue;
        const target = ws.getCell(Number(r) + 1, Number(c) + 1);
        const v = cell.p?.body?.dataStream ? cell.p.body.dataStream.replace(/\r\n$/, '') : cell.v;
        if (cell.f) {
          target.value = { formula: String(cell.f).replace(/^=/, ''), result: v ?? undefined };
        } else if (cell.t === 3) {
          target.value = v === true || v === 1 || v === '1' || v === 'TRUE';
        } else if (v !== undefined && v !== null && v !== '') {
          target.value = v;
        }
        const st = typeof cell.s === 'string' ? styles[cell.s] : cell.s;
        if (st) applyStyleOut(target, st);
      }
    }

    for (const m of sh.mergeData || []) {
      try { ws.mergeCells(m.startRow + 1, m.startColumn + 1, m.endRow + 1, m.endColumn + 1); } catch { /* تداخل */ }
    }
  }

  const buf = await book.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: `${String(fileName || 'ملف').replace(/[\\/:*?"<>|]/g, '-')}.xlsx`,
  });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

function applyStyleOut(cell, st) {
  const font = {};
  if (st.bl === 1) font.bold = true;
  if (st.it === 1) font.italic = true;
  if (st.ul?.s === 1) font.underline = true;
  if (st.st?.s === 1) font.strike = true;
  if (st.fs) font.size = st.fs;
  if (st.ff) font.name = st.ff;
  const color = toArgb(st.cl?.rgb);
  if (color) font.color = { argb: color };
  if (Object.keys(font).length) cell.font = font;
  const bg = toArgb(st.bg?.rgb);
  if (bg) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bg } };
  if (st.n?.pattern) cell.numFmt = st.n.pattern;
  const align = {};
  if (H_ALIGN[st.ht]) align.horizontal = H_ALIGN[st.ht];
  if (st.tb === 3) align.wrapText = true;
  if (Object.keys(align).length) cell.alignment = align;
}

// ---------------- استيراد ----------------

export async function importXlsx(file) {
  const ExcelJS = await loadExcelJS();
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await file.arrayBuffer());

  const styles = {};
  const styleIds = new Map();
  const styleRef = (obj) => {
    if (!obj || !Object.keys(obj).length) return undefined;
    const key = JSON.stringify(obj);
    if (!styleIds.has(key)) {
      const id = `x${styleIds.size}`;
      styleIds.set(key, id);
      styles[id] = obj;
    }
    return styleIds.get(key);
  };

  const sheets = {};
  const sheetOrder = [];
  let warnings = 0;

  book.eachSheet((ws, index) => {
    const id = `s${index}`;
    const cellData = {};
    let maxRow = 0;
    let maxCol = 0;

    ws.eachRow({ includeEmpty: false }, (row, r) => {
      row.eachCell({ includeEmpty: false }, (cell, c) => {
        // في الخلايا المدموجة تعيد ExcelJS قيمة الخلية الرئيسية لكل الخلايا؛ نكتفي بالرئيسية
        if (cell.isMerged && cell.master && cell.master.address !== cell.address) return;
        const out = convertCellIn(cell);
        if (out.warning) warnings++;
        const s = styleRef(styleIn(cell, out.isDate));
        if (out.v === undefined && !out.f && !s) return;
        const entry = {};
        if (out.v !== undefined) entry.v = out.v;
        if (out.t) entry.t = out.t;
        if (out.f) entry.f = out.f;
        if (s) entry.s = s;
        (cellData[r - 1] ||= {})[c - 1] = entry;
        maxRow = Math.max(maxRow, r);
        maxCol = Math.max(maxCol, c);
      });
    });

    const columnData = {};
    (ws.columns || []).forEach((col, i) => {
      if (!col) return;
      const entry = {};
      if (col.width) entry.w = Math.round(col.width * PX_PER_CHAR);
      if (col.hidden) entry.hd = 1;
      if (Object.keys(entry).length) columnData[i] = entry;
    });

    const mergeData = [];
    for (const ref of ws.model?.merges || []) {
      const m = String(ref).match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/i);
      if (!m) continue;
      mergeData.push({
        startRow: Number(m[2]) - 1, endRow: Number(m[4]) - 1,
        startColumn: colIndex(m[1]), endColumn: colIndex(m[3]),
      });
    }

    const view = ws.views?.[0] || {};
    const ySplit = view.state === 'frozen' ? view.ySplit || 0 : 0;
    const xSplit = view.state === 'frozen' ? view.xSplit || 0 : 0;

    sheets[id] = {
      id,
      name: ws.name,
      rowCount: Math.max(1000, maxRow + 100),
      columnCount: Math.max(26, maxCol + 5),
      cellData,
      columnData,
      mergeData,
      rightToLeft: view.rightToLeft ? 1 : 0,
      freeze: { xSplit, ySplit, startRow: ySplit > 0 ? ySplit : -1, startColumn: xSplit > 0 ? xSplit : -1 },
    };
    sheetOrder.push(id);
  });

  if (!sheetOrder.length) throw new Error('الملف لا يحتوي على أوراق');
  return { snapshot: { sheetOrder, sheets, styles }, warnings };
}

function colIndex(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const toSerial = (d) => (d.getTime() - EXCEL_EPOCH) / 86400000;

function convertCellIn(cell) {
  const val = cell.value;
  if (val === null || val === undefined) return {};
  if (typeof val === 'number') return { v: val, t: 2 };
  if (typeof val === 'boolean') return { v: val ? 1 : 0, t: 3 };
  if (typeof val === 'string') return { v: val, t: 1 };
  if (val instanceof Date) return { v: toSerial(val), t: 2, isDate: true };
  if (typeof val === 'object') {
    if ('formula' in val || 'sharedFormula' in val) {
      const formula = cell.formula || val.formula;
      const res = val.result;
      const v = res instanceof Date ? toSerial(res) : res && typeof res === 'object' ? undefined : res;
      if (formula) return { f: `=${formula}`, v, isDate: res instanceof Date };
      return { v, warning: true }; // معادلة مشتركة لم تُترجم: نحتفظ بالنتيجة
    }
    if (Array.isArray(val.richText)) return { v: val.richText.map((p) => p.text).join(''), t: 1 };
    if ('text' in val && 'hyperlink' in val) return { v: String(val.text), t: 1 };
    if ('error' in val) return { v: String(val.error), t: 1 };
  }
  return { v: String(val), t: 1 };
}

function styleIn(cell, isDate) {
  const s = {};
  const f = cell.font || {};
  if (f.bold) s.bl = 1;
  if (f.italic) s.it = 1;
  if (f.underline) s.ul = { s: 1 };
  if (f.strike) s.st = { s: 1 };
  if (f.size && f.size !== 11) s.fs = f.size;
  const fc = fromArgb(f.color?.argb);
  if (fc && fc !== '#000000') s.cl = { rgb: fc };
  const fill = cell.fill;
  if (fill?.type === 'pattern' && fill.pattern === 'solid') {
    const bg = fromArgb(fill.fgColor?.argb);
    if (bg) s.bg = { rgb: bg };
  }
  const fmt = cell.numFmt;
  if (fmt && fmt !== 'General') s.n = { pattern: fmt };
  else if (isDate) s.n = { pattern: 'yyyy-mm-dd' };
  const al = cell.alignment || {};
  if (H_ALIGN_BACK[al.horizontal]) s.ht = H_ALIGN_BACK[al.horizontal];
  if (al.wrapText) s.tb = 3;
  return s;
}
