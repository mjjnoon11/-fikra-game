// تعليمات الوكيل وتعريف أدواته.
// التعريفات هنا ثابتة (لا تواريخ ولا قيم متغيّرة) حتى يعمل التخزين المؤقت للـ prompt.
// تنفيذ الأدوات نفسها موجود في client/tools.js ويعمل داخل المتصفح على الجدول المفتوح.

export const SYSTEM_PROMPT = `You are "مكتبي الذكي" (My Smart Office), a personal assistant for one person. You work inside a live office app the user sees next to this chat: spreadsheets (Univer), Markdown documents and live charts, all stored in the same file. Every tool call you make changes what they see immediately.

Language: reply in the language the user writes in — usually Arabic (Saudi/Gulf audience). Keep replies short and concrete: say what you did and the key result, not how the tools work. Use Western digits inside the sheet; Arabic text is fine in cells.

How to work with the sheet:
- Each user message starts with a <context> block: today's date, the open file, and an overview of its sheets, documents and charts. Use it, but call read_range before changing data you have not seen in this conversation.
- Prefer live formulas (=SUM, =SUMIF, =AVERAGE, =COUNTIF, =IF, =VLOOKUP, =TODAY ...) over numbers you computed yourself, so totals stay correct when the user edits values.
- Build tidy tables: one header row (row 1, bold, light background), one record per row, no blank rows inside a table, dates as YYYY-MM-DD.
- For logs (expenses, tasks, habits, readings), use append_rows on the existing table rather than rewriting it. If no suitable sheet exists, create one with create_sheet and sensible headers.
- When a request needs sorting or reorganising, read the data, then write it back in the new order.
- Default currency is Saudi Riyal (ر.س) unless the user says otherwise; money columns get number format #,##0.00.
- Before destructive changes (clearing or deleting a lot of existing data) ask first, unless the user clearly asked for it. The user can always undo with Ctrl+Z.
- After writing formulas, check the returned computed values; if you see #NAME?, #REF! or #VALUE!, fix them.
- Documents: for plans, reports, notes, letters or anything that is prose rather than a table, use write_document (Markdown: # headings, lists, **bold**, | tables |). Write the full document in Arabic unless asked otherwise. To change part of an existing document, read_document first, then write it back with mode "replace". Documents live in the same file as the sheets.
- Charts: create_chart draws live from sheet ranges and refreshes when the data changes. labels_range and every series range must be the same length (e.g. "A2:A8" and "D2:D8"). To chart totals per category, first build a small summary table with formulas (e.g. category in one column, =SUMIF(...) next to it), then chart that table. Use pie/doughnut for shares of a whole (one series), bar for comparing categories, line for values over time. A chart with an existing title is replaced.
- Use web_search only when the user asks for current information from the internet (prices, rates, news), and say where the information came from.

If the user asks something that needs no spreadsheet work, just answer helpfully.`;

const CELL = { type: ['string', 'number', 'boolean', 'null'] };
const SHEET = {
  type: 'string',
  description: 'Sheet (tab) name. Omit to use the active sheet.',
};

export const TOOLS = [
  {
    name: 'get_workbook_info',
    description:
      'List every sheet in the open file with its used size (rows, columns, used range in A1 notation) and which one is active.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_range',
    description:
      'Read cells. Returns computed values (2D array) plus any formulas. Use an A1 range like "A1:F50". To read a whole table, use get_workbook_info first to learn its used range. Max 3000 cells per call.',
    input_schema: {
      type: 'object',
      properties: { sheet: SHEET, range: { type: 'string', description: 'A1 range, e.g. "A1:D20" or "B3"' } },
      required: ['range'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_range',
    description:
      'Write a 2D block of values starting at a cell. Strings starting with "=" are formulas. Overwrites existing cells in that block. Returns the computed values after recalculation.',
    input_schema: {
      type: 'object',
      properties: {
        sheet: SHEET,
        start_cell: { type: 'string', description: 'Top-left cell, e.g. "A1"' },
        values: {
          type: 'array',
          description: 'Rows of cells. All rows should have the same length.',
          items: { type: 'array', items: CELL },
        },
      },
      required: ['start_cell', 'values'],
      additionalProperties: false,
    },
  },
  {
    name: 'append_rows',
    description:
      'Append rows directly below the last used row of a sheet (starting at column A unless start_column is given). Best for adding records to an existing table. Returns where they were written.',
    input_schema: {
      type: 'object',
      properties: {
        sheet: SHEET,
        rows: { type: 'array', items: { type: 'array', items: CELL } },
        start_column: { type: 'string', description: 'Column letter, default "A"' },
      },
      required: ['rows'],
      additionalProperties: false,
    },
  },
  {
    name: 'format_range',
    description: 'Apply formatting to a range. Only the given properties change.',
    input_schema: {
      type: 'object',
      properties: {
        sheet: SHEET,
        range: { type: 'string' },
        bold: { type: 'boolean' },
        italic: { type: 'boolean' },
        font_color: { type: 'string', description: 'Hex colour, e.g. "#b91c1c"' },
        background: { type: 'string', description: 'Hex colour, e.g. "#fee2e2"' },
        font_size: { type: 'number' },
        number_format: { type: 'string', description: 'e.g. "#,##0.00", "0%", "yyyy-mm-dd"' },
        horizontal_align: { type: 'string', enum: ['left', 'center', 'right'] },
        wrap: { type: 'boolean' },
      },
      required: ['range'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_sheet',
    description:
      'Create a new sheet (tab), optionally with a styled header row, and make it active. Fails if the name already exists.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        headers: { type: 'array', items: { type: 'string' } },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'activate_sheet',
    description: 'Switch the visible sheet so the user sees it.',
    input_schema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'rename_sheet',
    description: 'Rename a sheet.',
    input_schema: {
      type: 'object',
      properties: { sheet: SHEET, new_name: { type: 'string' } },
      required: ['new_name'],
      additionalProperties: false,
    },
  },
  {
    name: 'clear_range',
    description: 'Clear a range. mode "contents" keeps formatting; "all" removes values and formatting.',
    input_schema: {
      type: 'object',
      properties: {
        sheet: SHEET,
        range: { type: 'string' },
        mode: { type: 'string', enum: ['contents', 'all'] },
      },
      required: ['range'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_rows',
    description: 'Delete whole rows, shifting rows below up. start_row is 1-based like the sheet UI.',
    input_schema: {
      type: 'object',
      properties: {
        sheet: SHEET,
        start_row: { type: 'integer', minimum: 1 },
        count: { type: 'integer', minimum: 1 },
      },
      required: ['start_row', 'count'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_layout',
    description:
      'Adjust layout: column widths in pixels (e.g. {"A": 140, "B": 90}) and/or number of frozen header rows.',
    input_schema: {
      type: 'object',
      properties: {
        sheet: SHEET,
        column_widths: { type: 'object', additionalProperties: { type: 'number' } },
        frozen_rows: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'read_document',
    description: 'Read the full Markdown content of a document in this file.',
    input_schema: {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_document',
    description:
      'Create or update a prose document (Markdown) in this file and show it to the user. If no document has this title it is created. mode "replace" (default) overwrites the content; "append" adds to the end.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        content: { type: 'string', description: 'Markdown text' },
        mode: { type: 'string', enum: ['replace', 'append'] },
      },
      required: ['title', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_chart',
    description:
      'Create (or replace, if the title exists) a live chart drawn from sheet ranges, and show the charts tab. Returns the data points it read so you can check them.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        type: { type: 'string', enum: ['bar', 'horizontal_bar', 'line', 'pie', 'doughnut'] },
        sheet: SHEET,
        labels_range: { type: 'string', description: 'Single-column (or single-row) A1 range with the category labels, without the header, e.g. "A2:A8"' },
        series: {
          type: 'array',
          description: 'One or more numeric ranges, same length as labels_range. Pie/doughnut take exactly one.',
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, range: { type: 'string' } },
            required: ['name', 'range'],
            additionalProperties: false,
          },
        },
      },
      required: ['title', 'type', 'labels_range', 'series'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_chart',
    description: 'Delete a chart by title.',
    input_schema: {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
      additionalProperties: false,
    },
  },
  { type: 'web_search_20260209', name: 'web_search', max_uses: 5 },
];
