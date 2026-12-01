// تبويب الرسوم البيانية: يرسم كل رسم من بيانات الجدول الحية باستخدام Chart.js
// (تُحمَّل المكتبة عند أول فتح للتبويب فقط).

import { escapeHtml } from './markdown.js';

export const CHART_TYPES = ['bar', 'line', 'pie', 'doughnut', 'horizontal_bar'];
const PALETTE = ['#4338ca', '#0891b2', '#ea580c', '#16a34a', '#db2777', '#ca8a04', '#7c3aed', '#dc2626', '#0d9488', '#64748b'];
const TYPE_LABEL = { bar: 'أعمدة', horizontal_bar: 'أشرطة أفقية', line: 'خطّي', pie: 'دائري', doughnut: 'حلقي' };

let chartLib = null;
async function loadChartJs() {
  if (!chartLib) {
    const mod = await import('chart.js/auto');
    chartLib = mod.default;
    chartLib.defaults.font.family = "'IBM Plex Sans Arabic', system-ui, sans-serif";
    chartLib.defaults.color = '#3b3f52';
  }
  return chartLib;
}

const flat = (rows) => rows.flat(); // 2D → 1D

/** يقرأ بيانات الرسم من الجدول. يُستخدم في الرسم وفي التحقق عند إنشائه. */
export function resolveChartData(univerAPI, spec) {
  const wb = univerAPI.getActiveWorkbook();
  const sheet = spec.sheet ? wb.getSheetByName(spec.sheet) : wb.getActiveSheet();
  if (!sheet) throw new Error(`لا توجد ورقة باسم "${spec.sheet}"`);
  const read = (range) => {
    const rg = sheet.getRange(range);
    return flat(rg.getDisplayValues ? rg.getDisplayValues() : rg.getValues());
  };
  const readNum = (range) => flat(sheet.getRange(range).getValues()).map((v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    // نص مثل "1,250 ر.س": نستخرج الرقم، أما النص بلا أرقام فليس قيمة
    const cleaned = String(v ?? '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[^\d.-]/g, '');
    if (!/\d/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  });
  const labels = read(spec.labels).map((v) => (v == null ? '' : String(v)));
  const series = (spec.series || []).map((s) => ({ name: s.name, data: readNum(s.range) }));
  // نُسقط الصفوف الفارغة في آخر النطاق (عنوان فارغ وكل القيم فارغة)
  let n = labels.length;
  while (n > 0 && !labels[n - 1] && series.every((s) => s.data[n - 1] == null)) n--;
  return {
    labels: labels.slice(0, n),
    series: series.map((s) => ({ ...s, data: s.data.slice(0, n) })),
  };
}

export function mountCharts(root, workspace, getAPI) {
  const instances = new Map();
  let visible = false;
  let pending = false;

  root.innerHTML = `
    <div class="charts">
      <div class="charts-empty">
        <div class="empty-icon">📈</div>
        <h2>لا توجد رسوم بيانية بعد</h2>
        <p>اطلب من الوكيل مثلاً: «ارسم لي مصاريفي حسب الفئة رسماً دائرياً».<br>الرسوم تتحدّث تلقائياً كلما تغيّرت بيانات الجدول.</p>
      </div>
      <div class="charts-grid"></div>
    </div>`;
  const grid = root.querySelector('.charts-grid');
  const empty = root.querySelector('.charts-empty');

  function destroyAll() {
    instances.forEach((c) => c.destroy());
    instances.clear();
  }

  async function render() {
    if (!visible) { pending = true; return; }
    pending = false;
    const charts = workspace.charts();
    empty.hidden = charts.length > 0;
    destroyAll();
    grid.innerHTML = charts.map((c) => `
      <figure class="chart-card" data-id="${c.id}">
        <figcaption>
          <span>${escapeHtml(c.title)} <small>· ${TYPE_LABEL[c.type] || c.type}</small></span>
          <span class="chart-actions">
            <button class="icon-btn" type="button" data-act="png" title="تنزيل صورة" aria-label="تنزيل صورة">⬇️</button>
            <button class="icon-btn" type="button" data-act="delete" title="حذف الرسم" aria-label="حذف الرسم">🗑️</button>
          </span>
        </figcaption>
        <div class="chart-box"><canvas></canvas></div>
        <p class="chart-error" hidden></p>
      </figure>`).join('');
    if (!charts.length) return;

    const Chart = await loadChartJs();
    for (const spec of charts) {
      const card = grid.querySelector(`[data-id="${spec.id}"]`);
      if (!card) continue;
      try {
        const { labels, series } = resolveChartData(getAPI(), spec);
        const round = spec.type === 'pie' || spec.type === 'doughnut';
        const horizontal = spec.type === 'horizontal_bar';
        const chart = new Chart(card.querySelector('canvas'), {
          type: horizontal ? 'bar' : spec.type,
          data: {
            labels,
            datasets: series.map((s, i) => ({
              label: s.name,
              data: s.data,
              backgroundColor: round ? labels.map((_, j) => PALETTE[j % PALETTE.length]) : PALETTE[i % PALETTE.length],
              borderColor: round ? '#fff' : PALETTE[i % PALETTE.length],
              borderWidth: round ? 2 : spec.type === 'line' ? 2.5 : 0,
              borderRadius: spec.type === 'bar' || horizontal ? 6 : 0,
              tension: 0.3,
              fill: false,
            })),
          },
          options: {
            indexAxis: horizontal ? 'y' : 'x',
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 300 },
            plugins: {
              legend: { position: 'bottom', rtl: true, display: round || series.length > 1 },
              tooltip: { rtl: true },
            },
            scales: round ? {} : {
              x: { grid: { display: horizontal } },
              y: { grid: { display: !horizontal }, beginAtZero: true },
            },
          },
        });
        instances.set(spec.id, chart);
      } catch (err) {
        const e = card.querySelector('.chart-error');
        e.hidden = false;
        e.textContent = `تعذّر رسم هذا الرسم: ${err.message}`;
      }
    }
  }

  grid.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const id = btn.closest('.chart-card').dataset.id;
    const spec = workspace.findChart(id);
    if (btn.dataset.act === 'delete' && spec && confirm(`حذف الرسم «${spec.title}»؟`)) workspace.deleteChart(id);
    if (btn.dataset.act === 'png') {
      const chart = instances.get(id);
      if (chart) {
        const a = Object.assign(document.createElement('a'), { href: chart.toBase64Image('image/png', 1), download: `${spec?.title || 'chart'}.png` });
        a.click();
      }
    }
  });

  workspace.onChange((kind) => { if (kind === 'charts' || kind === 'load') render(); });

  return {
    setVisible(v) {
      visible = v;
      if (v && pending) render();
    },
    /** يُستدعى عند تغيّر بيانات الجدول. */
    dataChanged() { if (workspace.charts().length) render(); },
    render,
  };
}
