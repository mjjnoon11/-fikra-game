// تنفيذ أدوات الوكيل على الجدول المفتوح عبر Univer Facade API.
// كل أداة تُرجع كائناً بسيطاً يُرسَل إلى Claude كنتيجة (tool_result).

import { resolveChartData, CHART_TYPES } from './charts-ui.js';

const MAX_READ_CELLS = 3000;

export function colToIndex(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function indexToCol(i) {
  let s = '';
  i += 1;
  while (i > 0) {
    const r = (i - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
}

function parseCell(ref) {
  const m = String(ref).trim().toUpperCase().match(/^([A-Z]{1,3})(\d{1,7})$/);
  if (!m) throw new Error(`مرجع خلية غير صالح: "${ref}" (مثال صحيح: B3)`);
  return { col: colToIndex(m[1]), row: Number(m[2]) - 1 };
}

function parseRange(ref) {
  const [a, b] = String(ref).replace(/\$/g, '').split(':');
  const start = parseCell(a);
  const end = b ? parseCell(b) : start;
  return {
    row: Math.min(start.row, end.row),
    col: Math.min(start.col, end.col),
    numRows: Math.abs(end.row - start.row) + 1,
    numCols: Math.abs(end.col - start.col) + 1,
  };
}

const a1 = (row, col) => `${indexToCol(col)}${row + 1}`;
const a1Range = (r) => `${a1(r.row, r.col)}:${a1(r.row + r.numRows - 1, r.col + r.numCols - 1)}`;

function normalizeRows(values) {
  if (!Array.isArray(values) || values.length === 0) throw new Error('values يجب أن تكون مصفوفة صفوف غير فارغة');
  const rows = values.map((r) => (Array.isArray(r) ? r : [r]));
  const width = Math.max(...rows.map((r) => r.length));
  if (width === 0) throw new Error('الصفوف فارغة');
  return rows.map((r) => {
    const out = r.map((v) => (v === undefined ? null : v));
    while (out.length < width) out.push(null);
    return out;
  });
}

const isEmpty = (v) => v === null || v === undefined || v === '';

/**
 * الحجم المستخدم فعلياً (آخر صف/عمود فيه قيمة).
 * getLastRow وحده يحسب الخلايا المنسّقة الفارغة أيضاً، فنفحص القيم بأنفسنا.
 */
function usedSize(sheet) {
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 0 || lastCol < 0) return { rows: 0, cols: 0 };
  const values = sheet.getRange(0, 0, lastRow + 1, lastCol + 1).getValues();
  let rows = 0;
  let cols = 0;
  values.forEach((row, i) =>
    row.forEach((v, j) => {
      if (!isEmpty(v)) {
        if (i + 1 > rows) rows = i + 1;
        if (j + 1 > cols) cols = j + 1;
      }
    }),
  );
  return { rows, cols };
}

/**
 * @param getAPI  دالة تعيد univerAPI
 * @param ws      مساحة العمل (المستندات والرسوم) + دوال لإظهارها للمستخدم
 */
export function createToolRunner(getAPI, ws = null) {
  const wb = () => {
    const w = getAPI().getActiveWorkbook();
    if (!w) throw new Error('لا يوجد ملف مفتوح');
    return w;
  };
  const sheetOf = (name) => {
    if (!name) return wb().getActiveSheet();
    const s = wb().getSheetByName(name);
    if (!s) {
      const names = wb().getSheets().map((x) => x.getSheetName());
      throw new Error(`لا توجد ورقة باسم "${name}". الأوراق الموجودة: ${names.join('، ')}`);
    }
    return s;
  };

  async function settle() {
    // ننتظر انتهاء حساب المعادلات حتى تُرجَع القيم الصحيحة؛ مع حد زمني حتى لا نعلق.
    try {
      await Promise.race([
        getAPI().getFormula().onCalculationResultApplied(3000),
        new Promise((r) => setTimeout(r, 3200)),
      ]);
    } catch { /* لا توجد معادلات تحتاج حساباً */ }
  }

  function readBlock(sheet, r) {
    const range = sheet.getRange(r.row, r.col, r.numRows, r.numCols);
    const values = range.getValues();
    const formulas = range.getFormulas();
    const shown = range.getDisplayValues?.() ?? [];
    const f = {};
    const display = {};
    values.forEach((row, i) =>
      row.forEach((v, j) => {
        const ref = a1(r.row + i, r.col + j);
        if (formulas[i]?.[j]) f[ref] = formulas[i][j];
        // نعرض النص الظاهر فقط حين يختلف عن القيمة الخام (تواريخ، عملات، نسب...)
        const d = shown[i]?.[j];
        if (!isEmpty(v) && d !== undefined && d !== '' && String(d) !== String(v)) display[ref] = d;
      }),
    );
    return {
      values,
      formulas: Object.keys(f).length ? f : undefined,
      display_text: Object.keys(display).length ? display : undefined,
    };
  }

  async function writeBlock(sheet, startRow, startCol, rows) {
    const r = { row: startRow, col: startCol, numRows: rows.length, numCols: rows[0].length };
    sheet.getRange(r.row, r.col, r.numRows, r.numCols).setValues(rows);
    await settle();
    const after = readBlock(sheet, r);
    const errors = [];
    after.values.forEach((row, i) =>
      row.forEach((v, j) => {
        if (typeof v === 'string' && /^#(NAME\?|REF!|VALUE!|DIV\/0!|N\/A|NUM!|NULL!)/.test(v)) {
          errors.push(`${a1(r.row + i, r.col + j)}: ${v}`);
        }
      }),
    );
    return { written: a1Range(r), values: after.values, formula_errors: errors.length ? errors : undefined };
  }

  const tools = {
    get_workbook_info() {
      const active = wb().getActiveSheet().getSheetName();
      return {
        file: wb().getName(),
        sheets: wb().getSheets().map((s) => {
          const u = usedSize(s);
          return {
            name: s.getSheetName(),
            active: s.getSheetName() === active,
            used_rows: u.rows,
            used_columns: u.cols,
            used_range: u.rows ? `A1:${a1(u.rows - 1, u.cols - 1)}` : null,
            frozen_rows: s.getFrozenRows?.() ?? 0,
          };
        }),
      };
    },

    read_range({ sheet, range }) {
      const s = sheetOf(sheet);
      const r = parseRange(range);
      if (r.numRows * r.numCols > MAX_READ_CELLS) {
        throw new Error(`النطاق كبير (${r.numRows * r.numCols} خلية). اقرأ على دفعات أصغر من ${MAX_READ_CELLS} خلية.`);
      }
      return { sheet: s.getSheetName(), range: a1Range(r), ...readBlock(s, r) };
    },

    async write_range({ sheet, start_cell, values }) {
      const s = sheetOf(sheet);
      const start = parseCell(start_cell);
      const rows = normalizeRows(values);
      return { sheet: s.getSheetName(), ...(await writeBlock(s, start.row, start.col, rows)) };
    },

    async append_rows({ sheet, rows, start_column }) {
      const s = sheetOf(sheet);
      const data = normalizeRows(rows);
      const startRow = usedSize(s).rows; // أول صف فارغ بعد آخر صف فيه بيانات
      const startCol = start_column ? colToIndex(start_column) : 0;
      return { sheet: s.getSheetName(), ...(await writeBlock(s, startRow, startCol, data)) };
    },

    format_range({ sheet, range, bold, italic, font_color, background, font_size, number_format, horizontal_align, wrap }) {
      const s = sheetOf(sheet);
      const r = parseRange(range);
      const rg = s.getRange(r.row, r.col, r.numRows, r.numCols);
      const applied = [];
      if (bold !== undefined) { rg.setFontWeight(bold ? 'bold' : 'normal'); applied.push('bold'); }
      if (italic !== undefined) { rg.setFontStyle(italic ? 'italic' : 'normal'); applied.push('italic'); }
      if (font_color) { rg.setFontColor(font_color); applied.push('font_color'); }
      if (background) { rg.setBackgroundColor(background); applied.push('background'); }
      if (font_size) { rg.setFontSize(font_size); applied.push('font_size'); }
      if (horizontal_align) { rg.setHorizontalAlignment(horizontal_align); applied.push('align'); }
      if (wrap !== undefined) { rg.setWrap(wrap); applied.push('wrap'); }
      if (number_format) {
        if (typeof rg.setNumberFormat !== 'function') throw new Error('تنسيق الأرقام غير متاح في هذا الإصدار');
        rg.setNumberFormat(number_format);
        applied.push('number_format');
      }
      return { sheet: s.getSheetName(), range: a1Range(r), applied };
    },

    async create_sheet({ name, headers }) {
      const w = wb();
      const clean = String(name).trim().slice(0, 31);
      if (!clean) throw new Error('اسم الورقة فارغ');
      if (w.getSheetByName(clean)) throw new Error(`توجد ورقة باسم "${clean}" بالفعل`);
      const s = w.insertSheet(clean);
      w.setActiveSheet(s);
      if (Array.isArray(headers) && headers.length) {
        const rg = s.getRange(0, 0, 1, headers.length);
        rg.setValues([headers.map(String)]);
        rg.setFontWeight('bold');
        rg.setBackgroundColor('#e0e7ff');
        s.setFrozenRows?.(1);
        s.setColumnWidths?.(0, headers.length, 130);
      }
      return { created: clean, headers: headers || [] };
    },

    activate_sheet({ name }) {
      const s = sheetOf(name);
      wb().setActiveSheet(s);
      return { active: s.getSheetName() };
    },

    rename_sheet({ sheet, new_name }) {
      const s = sheetOf(sheet);
      const old = s.getSheetName();
      const clean = String(new_name).trim().slice(0, 31);
      if (wb().getSheetByName(clean)) throw new Error(`توجد ورقة باسم "${clean}" بالفعل`);
      s.setName(clean);
      return { renamed: old, to: clean };
    },

    clear_range({ sheet, range, mode = 'contents' }) {
      const s = sheetOf(sheet);
      const r = parseRange(range);
      const rg = s.getRange(r.row, r.col, r.numRows, r.numCols);
      if (mode === 'all') rg.clear(); else rg.clearContent();
      return { sheet: s.getSheetName(), cleared: a1Range(r), mode };
    },

    delete_rows({ sheet, start_row, count }) {
      const s = sheetOf(sheet);
      s.deleteRows(start_row - 1, count);
      return { sheet: s.getSheetName(), deleted_rows: `${start_row}-${start_row + count - 1}` };
    },

    set_layout({ sheet, column_widths, frozen_rows }) {
      const s = sheetOf(sheet);
      const done = {};
      if (column_widths) {
        for (const [col, width] of Object.entries(column_widths)) {
          s.setColumnWidth(colToIndex(col), Math.max(20, Math.min(800, Number(width) || 100)));
        }
        done.column_widths = column_widths;
      }
      if (frozen_rows !== undefined) {
        s.setFrozenRows(frozen_rows);
        done.frozen_rows = frozen_rows;
      }
      return { sheet: s.getSheetName(), ...done };
    },
  };

  // ---------- المستندات ----------
  tools.read_document = ({ title }) => {
    const doc = ws.workspace.findDoc(title);
    if (!doc) {
      const titles = ws.workspace.docs().map((d) => d.title);
      throw new Error(`لا يوجد مستند بعنوان "${title}". المستندات الموجودة: ${titles.join('، ') || 'لا شيء'}`);
    }
    return { title: doc.title, content: doc.content };
  };

  tools.write_document = ({ title, content, mode = 'replace' }) => {
    const text = String(content ?? '');
    let doc = ws.workspace.findDoc(title);
    let action;
    if (!doc) {
      doc = ws.workspace.createDoc(title, text);
      action = 'created';
    } else {
      const next = mode === 'append' ? `${doc.content.replace(/\s+$/, '')}\n\n${text}` : text;
      ws.workspace.updateDoc(doc.id, { content: next });
      action = mode === 'append' ? 'appended' : 'replaced';
    }
    ws.showDoc(doc.id);
    return { title: doc.title, action, characters: doc.content.length };
  };

  // ---------- الرسوم البيانية ----------
  tools.create_chart = ({ title, type, sheet, labels_range, series }) => {
    if (!CHART_TYPES.includes(type)) throw new Error(`نوع غير مدعوم: ${type}. المتاح: ${CHART_TYPES.join(', ')}`);
    if (!Array.isArray(series) || !series.length) throw new Error('series مطلوبة (سلسلة واحدة على الأقل)');
    if ((type === 'pie' || type === 'doughnut') && series.length > 1) throw new Error('الرسم الدائري/الحلقي يقبل سلسلة واحدة فقط');
    const sheetName = sheetOf(sheet).getSheetName();
    const spec = {
      title: String(title).slice(0, 120),
      type,
      sheet: sheetName,
      labels: String(labels_range),
      series: series.map((x) => ({ name: String(x.name || ''), range: String(x.range) })),
    };
    // نتحقق من البيانات قبل الحفظ حتى يعرف الوكيل إن كانت النطاقات خاطئة
    const data = resolveChartData(getAPI(), spec);
    if (!data.labels.length) throw new Error('نطاق العناوين فارغ — تأكد من labels_range');
    data.series.forEach((x) => {
      if (x.data.every((v) => v == null)) throw new Error(`السلسلة "${x.name}" لا تحتوي أرقاماً في ${spec.series.find((y) => y.name === x.name)?.range}`);
    });
    const chart = ws.workspace.upsertChart(spec);
    ws.showCharts();
    return { title: chart.title, type, points: data.labels.length, preview: data.labels.slice(0, 12).map((l, i) => [l, ...data.series.map((x) => x.data[i])]) };
  };

  tools.delete_chart = ({ title }) => {
    const chart = ws.workspace.findChart(title);
    if (!chart) throw new Error(`لا يوجد رسم بعنوان "${title}"`);
    ws.workspace.deleteChart(chart.id);
    return { deleted: chart.title };
  };

  return {
    has: (name) => Object.prototype.hasOwnProperty.call(tools, name),
    async run(name, input) {
      return await tools[name](input || {});
    },
    overview() {
      try {
        return { ...tools.get_workbook_info(), ...(ws ? ws.workspace.summary() : {}) };
      } catch {
        return null;
      }
    },
  };
}

/** وصف عربي قصير لما تفعله الأداة — يظهر للمستخدم أثناء العمل. */
export function describeTool(name, input = {}) {
  const sh = input.sheet ? ` في «${input.sheet}»` : '';
  switch (name) {
    case 'get_workbook_info': return 'يستعرض أوراق الملف';
    case 'read_range': return `يقرأ ${input.range || ''}${sh}`;
    case 'write_range': return `يكتب من ${input.start_cell || ''}${sh}`;
    case 'append_rows': return `يضيف ${input.rows?.length ?? ''} صف${sh}`;
    case 'format_range': return `ينسّق ${input.range || ''}${sh}`;
    case 'create_sheet': return `ينشئ ورقة «${input.name || ''}»`;
    case 'activate_sheet': return `يفتح ورقة «${input.name || ''}»`;
    case 'rename_sheet': return `يعيد تسمية الورقة إلى «${input.new_name || ''}»`;
    case 'clear_range': return `يمسح ${input.range || ''}${sh}`;
    case 'delete_rows': return `يحذف ${input.count ?? ''} صف${sh}`;
    case 'set_layout': return `يضبط التخطيط${sh}`;
    case 'read_document': return `يقرأ المستند «${input.title || ''}»`;
    case 'write_document': return `${input.mode === 'append' ? 'يضيف إلى' : 'يكتب'} المستند «${input.title || ''}»`;
    case 'create_chart': return `يرسم «${input.title || ''}»`;
    case 'delete_chart': return `يحذف الرسم «${input.title || ''}»`;
    case 'web_search': return `يبحث في الويب: ${input.query || ''}`;
    default: return name;
  }
}
