/* EXPIM Analytics — клиентская логика дашборда (без сборки и зависимостей) */

const $ = (sel, root = document) => root.querySelector(sel);

const state = {
  meta: null,
  presets: [],
  dataRangeKey: null,
  report: null,
  sales: [],
  purchases: [],
  tab: 'sales',
  period: { from: '', to: '' },
  preset: 'all',
};

/* ---------- Форматирование ---------- */

const nf0 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const NBSP = '\u00A0';

function fmtRub(kopecks, { sign = false } = {}) {
  const hasKop = Math.abs(kopecks) % 100 !== 0;
  const abs = Math.abs(kopecks) / 100;
  const body = hasKop ? nf2.format(abs) : nf0.format(abs);
  const prefix = kopecks < 0 ? '−' : sign && kopecks > 0 ? '+' : '';
  return `${prefix}${body}${NBSP}₽`;
}

function fmtPct(pct) {
  if (pct === null || pct === undefined) return '—';
  return `${nf1.format(pct)}${NBSP}%`;
}

function fmtQty(qty) {
  return `${nf0.format(qty)}${NBSP}шт`;
}

function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

function fmtDateShort(iso) {
  const [, m, d] = iso.split('-');
  return `${d}.${m}`;
}

function fmtAxis(kopecks) {
  const rub = kopecks / 100;
  if (rub === 0) return '0';
  if (Math.abs(rub) >= 1000) return `${nf1.format(rub / 1000)}${NBSP}тыс.${NBSP}₽`;
  return `${nf0.format(rub)}${NBSP}₽`;
}

function plural(n, forms) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return forms[0];
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return forms[1];
  return forms[2];
}

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);

/* ---------- API ---------- */

async function api(path, options) {
  const res = await fetch(path, options);
  let data = {};
  try {
    data = await res.json();
  } catch {
    /* пустой ответ */
  }
  if (!res.ok) throw new Error(data.error || `Ошибка ${res.status}`);
  return data;
}

function periodQuery() {
  const qs = new URLSearchParams();
  if (state.period.from) qs.set('from', state.period.from);
  if (state.period.to) qs.set('to', state.period.to);
  const str = qs.toString();
  return str ? `?${str}` : '';
}

let toastTimer = null;
function toast(message, kind = 'success') {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast show ${kind}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    el.hidden = true;
  }, 3400);
}

async function load() {
  try {
    const q = periodQuery();
    const [meta, report, sales, purchases] = await Promise.all([
      api('/api/meta'),
      api(`/api/report${q}`),
      api(`/api/sales${q}`),
      api(`/api/purchases${q}`),
    ]);
    state.meta = meta;
    state.report = report;
    state.sales = sales;
    state.purchases = purchases;
    syncPresets(meta);
    renderAll();
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------- Период ---------- */

function buildPresets(meta) {
  const presets = [{ id: 'all', label: 'Всё время', from: '', to: '' }];
  const range = meta?.dataRange;
  if (range?.minDate && range?.maxDate) {
    const [y, m] = range.maxDate.split('-').map(Number);
    const mm = String(m).padStart(2, '0');
    const lastDay = String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0');
    const monthLabel = new Intl.DateTimeFormat('ru-RU', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(y, m - 1, 1)));
    presets.push({
      id: 'month',
      label: monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1),
      from: `${y}-${mm}-01`,
      to: `${y}-${mm}-${lastDay}`,
    });

    const start = new Date(`${range.minDate}T00:00:00Z`);
    const weekEnd = new Date(start.getTime() + 6 * 86400000).toISOString().slice(0, 10);
    const end = weekEnd > range.maxDate ? range.maxDate : weekEnd;
    presets.push({
      id: 'week',
      label: `${fmtDateShort(range.minDate)}–${fmtDateShort(end)}`,
      from: range.minDate,
      to: end,
    });
  }
  return presets;
}

function syncPresets(meta) {
  const range = meta?.dataRange;
  const key = `${range?.minDate ?? ''}|${range?.maxDate ?? ''}`;
  if (state.presets.length && state.dataRangeKey === key) return;
  state.dataRangeKey = key;
  state.presets = buildPresets(meta);
  // Сохраняем выбранный пресет, только если он всё ещё описывает текущий период.
  const selected = state.presets.find((p) => p.id === state.preset);
  const stillActual =
    selected && selected.from === state.period.from && selected.to === state.period.to;
  if (!stillActual && state.preset !== 'custom') {
    state.preset = state.period.from || state.period.to ? 'custom' : 'all';
  }
  renderChips();
}

function renderChips() {
  const el = $('#presetChips');
  el.innerHTML = state.presets
    .map(
      (p) =>
        `<button type="button" class="chip ${state.preset === p.id ? 'active' : ''}" data-preset="${p.id}">${esc(p.label)}</button>`,
    )
    .join('');
}

function syncDateInputs() {
  $('#dateFrom').value = state.period.from || '';
  $('#dateTo').value = state.period.to || '';
}

function applyPreset(id) {
  const preset = state.presets.find((p) => p.id === id);
  if (!preset) return;
  state.preset = id;
  state.period = { from: preset.from, to: preset.to };
  renderChips();
  syncDateInputs();
  load();
}

/* ---------- Рендер ---------- */

function renderAll() {
  renderKpis();
  renderChart();
  renderOps();
  renderByProduct();
  renderByMarketplace();
  renderExpenses();
  renderStock();
}

function empty(message) {
  return `<div class="empty">${esc(message)}</div>`;
}

function periodLabel({ from, to }) {
  if (from && to) return `${fmtDate(from)} — ${fmtDate(to)}`;
  if (from) return `с ${fmtDate(from)}`;
  if (to) return `по ${fmtDate(to)}`;
  return 'за всё время';
}

function renderKpis() {
  const k = state.report.kpis;
  const profitClass = k.profitKopecks >= 0 ? 'pos' : 'neg';
  const salesWord = plural(k.salesCount, ['продажа', 'продажи', 'продаж']);
  $('#kpis').innerHTML = `
    <article class="kpi">
      <div class="kpi-label">Выручка</div>
      <div class="kpi-value">${fmtRub(k.revenueKopecks)}</div>
      <div class="kpi-hint">${k.salesCount} ${salesWord} · ${fmtQty(k.qty)} · ${esc(periodLabel(state.period))}</div>
    </article>
    <article class="kpi">
      <div class="kpi-label">Прибыль</div>
      <div class="kpi-value ${profitClass}">${fmtRub(k.profitKopecks, { sign: true })}</div>
      <div class="kpi-hint">себестоимость ${fmtRub(k.cogsKopecks)} · расходы ${fmtRub(k.expensesKopecks)}</div>
    </article>
    <article class="kpi">
      <div class="kpi-label">Маржинальность</div>
      <div class="kpi-value">${fmtPct(k.marginPct)}</div>
      <div class="kpi-hint">прибыль / выручка</div>
    </article>
    <article class="kpi">
      <div class="kpi-label">Остатки на конец периода</div>
      <div class="kpi-value">${fmtRub(k.stockValueKopecks)}</div>
      <div class="kpi-hint">${fmtQty(k.stockQty)} на складе по себестоимости</div>
    </article>`;
}

function niceStep(rawStep) {
  if (!(rawStep > 0)) return 1;
  const exp = Math.floor(Math.log10(rawStep));
  const base = Math.pow(10, exp);
  const n = rawStep / base;
  const mult = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return mult * base;
}

function renderChart() {
  const days = state.report.byDay;
  const el = $('#chart');
  if (!days.length) {
    el.innerHTML = empty('За выбранный период продаж нет — добавьте продажу или измените период');
    return;
  }

  const W = 660;
  const H = 240;
  const padL = 66;
  const padR = 14;
  const padT = 18;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const values = days.flatMap((d) => [d.revenueKopecks, d.profitKopecks]);
  const rawMax = Math.max(0, ...values);
  const rawMin = Math.min(0, ...values);
  const absMax = Math.max(rawMax, rawMin < 0 ? -rawMin : 0) || 1;
  const step = niceStep(absMax / 5);
  const maxV = Math.ceil(rawMax / step) * step;
  const minV = rawMin < 0 ? -Math.ceil(-rawMin / step) * step : 0;
  const tickCount = Math.max(1, Math.round((maxV - minV) / step));
  const span = maxV - minV || 1;
  const y = (v) => padT + plotH * (1 - (v - minV) / span);
  const zeroY = y(0);

  let grid = '';
  for (let i = 0; i <= tickCount; i++) {
    const v = minV + step * i;
    const yy = y(v);
    grid += `<line x1="${padL}" x2="${W - padR}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}" stroke="#eef1f7" stroke-width="1"/>`;
    grid += `<text x="${padL - 8}" y="${(yy + 4).toFixed(1)}" text-anchor="end" class="axis-label">${fmtAxis(v)}</text>`;
  }

  const groupW = plotW / days.length;
  const barW = Math.min(26, groupW * 0.26);
  const gap = Math.min(8, groupW * 0.08);
  let bars = '';
  days.forEach((d, i) => {
    const cx = padL + groupW * i + groupW / 2;
    const revX = cx - barW - gap / 2;
    const profX = cx + gap / 2;
    const bar = (x, v, fill, title) => {
      const top = Math.min(y(v), zeroY);
      const h = Math.max(1.5, Math.abs(y(v) - zeroY));
      return `<g><title>${esc(title)}</title><rect x="${x.toFixed(1)}" y="${top.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="${fill}"/></g>`;
    };
    bars += bar(revX, d.revenueKopecks, '#c7d2fe', `${fmtDate(d.date)} · выручка ${fmtRub(d.revenueKopecks)}`);
    bars += bar(
      profX,
      d.profitKopecks,
      d.profitKopecks >= 0 ? '#34d399' : '#f87171',
      `${fmtDate(d.date)} · прибыль ${fmtRub(d.profitKopecks, { sign: true })}`,
    );
    bars += `<text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" class="axis-label">${fmtDateShort(d.date)}</text>`;
  });

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Выручка и прибыль по дням">${grid}<line x1="${padL}" x2="${W - padR}" y1="${zeroY.toFixed(1)}" y2="${zeroY.toFixed(1)}" stroke="#cbd5e1" stroke-width="1"/>${bars}</svg>`;
}

function mpDot(code, name) {
  const letter = esc((name || code || '?').slice(0, 1).toUpperCase());
  const cls = code === 'ozon' ? 'mp-ozon' : code === 'wb' ? 'mp-wb' : '';
  return `<span class="mp-dot ${cls}">${letter}</span>`;
}

function renderOps() {
  document.querySelectorAll('#opsTabs .tab').forEach((btn) => {
    const active = btn.dataset.tab === state.tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  const el = $('#opsTable');
  if (state.tab === 'sales') {
    if (!state.sales.length) {
      el.innerHTML = empty('За выбранный период продаж нет');
      return;
    }
    const rows = state.sales
      .map(
        (s) => `<tr class="row-click" data-sale-id="${s.saleLineId}" title="Нажмите, чтобы увидеть детализацию расчёта">
          <td>${fmtDate(s.date)}</td>
          <td><span class="mp-badge">${mpDot(s.marketplaceCode, s.marketplaceName)}${esc(s.marketplaceName)}</span></td>
          <td class="strong">${esc(s.productName)}</td>
          <td class="num">${s.qty}</td>
          <td class="num">${fmtRub(s.revenueKopecks)}</td>
          <td class="num">${fmtRub(s.cogsKopecks)}</td>
          <td class="num">${fmtRub(s.expensesKopecks)}</td>
          <td class="num strong ${s.profitKopecks >= 0 ? 'pos' : 'neg'}">${fmtRub(s.profitKopecks, { sign: true })}</td>
          <td class="num"><span class="badge ${s.profitKopecks >= 0 ? 'pos' : 'neg'}">${fmtPct(s.marginPct)}</span></td>
        </tr>`,
      )
      .join('');
    el.innerHTML = `<div class="table-scroll"><table class="table">
      <thead><tr>
        <th>Дата</th><th>Площадка</th><th>Товар</th><th class="num">Кол-во</th>
        <th class="num">Выручка</th><th class="num">Себест.</th><th class="num">Расходы</th>
        <th class="num">Прибыль</th><th class="num">Маржа</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
  } else {
    if (!state.purchases.length) {
      el.innerHTML = empty('За выбранный период поступлений нет');
      return;
    }
    const rows = state.purchases
      .map(
        (p) => `<tr class="row-click" data-purchase-id="${p.purchaseLineId}" title="Нажмите, чтобы увидеть, в какие продажи ушла партия">
          <td>${fmtDate(p.date)}</td>
          <td class="strong">${esc(p.productName)}</td>
          <td class="num">${p.qty}</td>
          <td class="num">${fmtRub(p.unitCostKopecks)}</td>
          <td class="num">${fmtRub(p.qty * p.unitCostKopecks)}</td>
          <td class="num">${fmtQty(p.remainingQty)} <span class="muted small">из ${p.qty}</span></td>
          <td>${p.docNumber ? esc(p.docNumber) : '<span class="muted">—</span>'}${p.supplier ? `<div class="muted small">${esc(p.supplier)}</div>` : ''}</td>
        </tr>`,
      )
      .join('');
    el.innerHTML = `<div class="table-scroll"><table class="table">
      <thead><tr>
        <th>Дата</th><th>Товар</th><th class="num">Кол-во</th><th class="num">Цена закупки</th>
        <th class="num">Сумма</th><th class="num">Остаток партии на конец периода</th><th>Документ</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
  }
}

function renderByProduct() {
  const rows = state.report.byProduct;
  const el = $('#byProduct');
  if (!rows.length) {
    el.innerHTML = empty('За выбранный период продаж нет');
    return;
  }
  const maxAbs = Math.max(...rows.map((r) => Math.abs(r.profitKopecks)), 1);
  el.innerHTML = rows
    .map((r) => {
      const positive = r.profitKopecks >= 0;
      const width = Math.max(4, Math.round((Math.abs(r.profitKopecks) / maxAbs) * 100));
      return `<div class="prod">
        <div class="prod-head">
          <span class="prod-name">${esc(r.productName)}</span>
          <span class="prod-profit ${positive ? 'pos' : 'neg'}">${fmtRub(r.profitKopecks, { sign: true })}</span>
        </div>
        <div class="bar"><span class="${positive ? 'fill-pos' : 'fill-neg'}" style="width:${width}%"></span></div>
        <div class="prod-meta">Выручка ${fmtRub(r.revenueKopecks)} · себестоимость ${fmtRub(r.cogsKopecks)} · расходы ${fmtRub(r.expensesKopecks)}</div>
        <div class="prod-meta"><span class="badge ${positive ? 'pos' : 'neg'}">маржа ${fmtPct(r.marginPct)}</span> <span class="muted">${fmtQty(r.qty)} продано</span></div>
      </div>`;
    })
    .join('');
}

function renderByMarketplace() {
  const rows = state.report.byMarketplace;
  const el = $('#byMarketplace');
  if (!rows.length) {
    el.innerHTML = empty('За выбранный период продаж нет');
    return;
  }
  const maxRevenue = Math.max(...rows.map((r) => r.revenueKopecks), 1);
  el.innerHTML = rows
    .map((r) => {
      const positive = r.profitKopecks >= 0;
      const width = Math.max(4, Math.round((r.revenueKopecks / maxRevenue) * 100));
      return `<div class="mp-row">
        <div class="mp-logo ${r.marketplaceCode === 'ozon' ? 'mp-ozon' : r.marketplaceCode === 'wb' ? 'mp-wb' : ''}">${esc(r.marketplaceName.slice(0, 1).toUpperCase())}</div>
        <div class="mp-body">
          <div class="mp-head">
            <span class="mp-name">${esc(r.marketplaceName)}</span>
            <span class="mp-profit ${positive ? 'pos' : 'neg'}">${fmtRub(r.profitKopecks, { sign: true })}</span>
          </div>
          <div class="bar"><span class="fill-rev" style="width:${width}%"></span></div>
          <div class="prod-meta">Выручка ${fmtRub(r.revenueKopecks)} · расходы ${fmtRub(r.expensesKopecks)} · маржа ${fmtPct(r.marginPct)}</div>
        </div>
      </div>`;
    })
    .join('');
}

function renderExpenses() {
  const k = state.report.kpis;
  const total = k.expensesKopecks;
  const el = $('#expensesBreakdown');
  if (!total) {
    el.innerHTML = empty('Расходов за выбранный период нет');
    return;
  }
  const parts = [
    { label: 'Комиссия площадок', value: k.commissionKopecks, cls: 'seg-commission' },
    { label: 'Логистика', value: k.logisticsKopecks, cls: 'seg-logistics' },
    { label: 'Реклама', value: k.adsKopecks, cls: 'seg-ads' },
  ];
  const shareOfRevenue = k.revenueKopecks ? (total / k.revenueKopecks) * 100 : null;
  el.innerHTML = `
    <div class="exp-total">
      <span class="exp-sum">${fmtRub(total)}</span>
      <span class="muted">${fmtPct(shareOfRevenue)} от выручки</span>
    </div>
    <div class="stack">${parts
      .filter((p) => p.value > 0)
      .map((p) => `<span class="${p.cls}" style="flex:${p.value}"></span>`)
      .join('')}</div>
    <div class="exp-list">${parts
      .map(
        (p) => `<div class="exp-row">
          <span class="exp-name"><i class="dot ${p.cls}"></i>${p.label}</span>
          <span class="exp-val">${fmtRub(p.value)} <span class="muted">· ${nf1.format((p.value / total) * 100)}${NBSP}%</span></span>
        </div>`,
      )
      .join('')}</div>`;
}

function renderStock() {
  const rows = state.report.stock;
  const el = $('#stock');
  if (!rows.length) {
    el.innerHTML = empty('Остатков нет — всё продано');
    return;
  }
  el.innerHTML =
    rows
      .map(
        (s) => `<div class="stock-row">
          <span class="stock-name">${esc(s.productName)}</span>
          <span class="stock-qty muted">${fmtQty(s.qty)}</span>
          <span class="stock-val">${fmtRub(s.valueKopecks)}</span>
        </div>`,
      )
      .join('') +
    `<div class="stock-total"><span>Итого</span><span>${fmtRub(state.report.kpis.stockValueKopecks)}</span></div>`;
}

/* ---------- Drawer (детализация) ---------- */

function openDrawer(html) {
  const drawer = $('#drawer');
  drawer.innerHTML = html;
  $('#scrim').hidden = false;
  drawer.hidden = false;
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => drawer.classList.add('open'));
}

function closeDrawer() {
  const drawer = $('#drawer');
  drawer.classList.remove('open');
  drawer.hidden = true;
  $('#scrim').hidden = true;
  document.body.classList.remove('no-scroll');
}

function dSection(title, body) {
  return `<section class="d-section"><h3>${title}</h3>${body}</section>`;
}

async function openSaleDrawer(saleLineId) {
  try {
    const detail = await api(`/api/sales/${saleLineId}/detail`);
    const s = detail.sale;
    const positive = s.profitKopecks >= 0;
    const allocationsHtml = detail.allocations
      .map(
        (a) => `<div class="alloc">
          <div class="alloc-main">
            <span class="alloc-date">Партия от ${fmtDate(a.purchaseDate)}</span>
            <span>${a.qty} шт × ${fmtRub(a.unitCostKopecks)} = <b>${fmtRub(a.qty * a.unitCostKopecks)}</b></span>
          </div>
          <div class="alloc-meta muted">${a.docNumber ? `Документ ${esc(a.docNumber)}` : 'Без номера документа'}${a.supplier ? ` · ${esc(a.supplier)}` : ''}</div>
        </div>`,
      )
      .join('');
    const expensesRows = detail.expenses
      .filter((e) => e.amountKopecks > 0)
      .map((e) => `<div class="kv"><span>${esc(e.label)}</span><span class="num">${fmtRub(e.amountKopecks)}</span></div>`)
      .join('');

    openDrawer(`
      <div class="drawer-head">
        <div>
          <div class="drawer-kicker">Продажа · ${esc(s.marketplaceName)}</div>
          <div class="drawer-title">${esc(s.productName)} · ${fmtDate(s.date)}</div>
          ${s.externalOrderId ? `<div class="drawer-sub">Заказ ${esc(s.externalOrderId)}</div>` : ''}
        </div>
        <button class="icon-btn" type="button" data-close-drawer aria-label="Закрыть">×</button>
      </div>
      <div class="drawer-body">
        ${dSection(
          'Строка продажи',
          `<div class="kv"><span>${esc(s.productName)}</span><span class="num">${s.qty} шт × ${fmtRub(s.unitPriceKopecks)} = <b>${fmtRub(s.revenueKopecks)}</b></span></div>`,
        )}
        ${dSection(`Себестоимость по FIFO — ${fmtRub(s.cogsKopecks)}`, allocationsHtml || empty('Нет аллокаций'))}
        ${dSection(`Расходы — ${fmtRub(s.expensesKopecks)}`, expensesRows || '<div class="muted">Расходов нет</div>')}
        ${dSection(
          'Результат',
          `<div class="result">
            <div class="kv"><span>Выручка</span><span class="num">${fmtRub(s.revenueKopecks)}</span></div>
            <div class="kv"><span>− Себестоимость</span><span class="num">${fmtRub(s.cogsKopecks)}</span></div>
            <div class="kv"><span>− Расходы</span><span class="num">${fmtRub(s.expensesKopecks)}</span></div>
            <div class="kv total"><span>Прибыль</span><span class="num ${positive ? 'pos' : 'neg'}">${fmtRub(s.profitKopecks, { sign: true })}</span></div>
            <div class="kv"><span>Маржинальность</span><span class="num">${fmtPct(s.marginPct)}</span></div>
          </div>`,
        )}
      </div>`);
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function openPurchaseDrawer(purchaseLineId) {
  try {
    const detail = await api(`/api/purchases/${purchaseLineId}/detail${periodQuery()}`);
    const p = detail.purchase;
    const mpNames = Object.fromEntries((state.meta?.marketplaces ?? []).map((m) => [m.code, m.name]));
    const consumedHtml = detail.consumed.length
      ? detail.consumed
          .map(
            (c) => `<div class="kv">
              <span>${fmtDate(c.saleDate)} · ${esc(mpNames[c.marketplaceCode] ?? c.marketplaceCode)}</span>
              <span class="num">${c.qty} шт</span>
            </div>`,
          )
          .join('')
      : '<div class="muted">Партия ещё не расходовалась</div>';

    openDrawer(`
      <div class="drawer-head">
        <div>
          <div class="drawer-kicker">Поступление</div>
          <div class="drawer-title">${esc(p.productName)} · ${fmtDate(p.date)}</div>
          <div class="drawer-sub">${p.docNumber ? `Документ ${esc(p.docNumber)}` : 'Без номера документа'}${p.supplier ? ` · ${esc(p.supplier)}` : ''}</div>
        </div>
        <button class="icon-btn" type="button" data-close-drawer aria-label="Закрыть">×</button>
      </div>
      <div class="drawer-body">
        ${dSection(
          'Партия',
          `<div class="kv"><span>${esc(p.productName)}</span><span class="num">${p.qty} шт × ${fmtRub(p.unitCostKopecks)} = <b>${fmtRub(p.totalKopecks)}</b></span></div>`,
        )}
        ${dSection(
          'Остаток партии на конец периода',
          `<div class="kv"><span>Не израсходовано</span><span class="num"><b>${fmtQty(p.remainingQty)}</b> из ${p.qty}</span></div>
           <div class="kv"><span>Стоимость остатка</span><span class="num">${fmtRub(p.remainingQty * p.unitCostKopecks)}</span></div>`,
        )}
        ${dSection('Израсходовано по продажам (FIFO)', consumedHtml)}
      </div>`);
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------- Modal (формы) ---------- */

function openModal(html) {
  $('#modal').innerHTML = html;
  $('#modalBackdrop').hidden = false;
  document.body.classList.add('no-scroll');
  const first = $('#modal input, #modal select');
  if (first) setTimeout(() => first.focus(), 30);
}

function closeModal() {
  $('#modalBackdrop').hidden = true;
  $('#modal').innerHTML = '';
  document.body.classList.remove('no-scroll');
}

function productOptions() {
  return state.meta.products
    .map(
      (p) => `<option value="${p.id}">${esc(p.name)} · в наличии ${p.stockQty} шт</option>`,
    )
    .join('');
}

function setFormError(message) {
  const el = $('#formError');
  if (!el) return;
  if (!message) {
    el.hidden = true;
    el.textContent = '';
  } else {
    el.hidden = false;
    el.textContent = message;
  }
}

function openPurchaseForm() {
  const today = state.meta.today;
  openModal(`
    <div class="modal-head">
      <div>
        <div class="drawer-kicker">Закупки</div>
        <h2 class="modal-title">Новое поступление</h2>
      </div>
      <button class="icon-btn" type="button" data-close-modal aria-label="Закрыть">×</button>
    </div>
    <form id="purchaseForm" class="form" novalidate>
      <div class="field-row">
        <label class="field"><span>Дата поступления</span><input type="date" name="date" value="${today}" required /></label>
        <label class="field"><span>Количество, шт</span><input type="number" name="qty" min="1" step="1" value="1" required /></label>
      </div>
      <label class="field"><span>Товар</span><select name="productId">${productOptions()}</select></label>
      <div class="field-row">
        <label class="field"><span>Цена закупки за шт, ₽</span><input type="text" name="unitPrice" inputmode="decimal" placeholder="1 000" required /></label>
        <label class="field"><span>Номер документа</span><input type="text" name="docNumber" placeholder="П-004" /></label>
      </div>
      <label class="field"><span>Поставщик</span><input type="text" name="supplier" placeholder="необязательно" /></label>
      <div class="form-hint">Поступление задним числом пересчитает себестоимость последующих продаж по FIFO.</div>
      <div class="form-error" id="formError" hidden></div>
      <div class="modal-actions">
        <button type="button" class="btn ghost" data-close-modal>Отмена</button>
        <button type="submit" class="btn primary">Добавить поступление</button>
      </div>
    </form>`);

  $('#purchaseForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    const submitBtn = form.querySelector('button[type="submit"]');
    const payload = Object.fromEntries(new FormData(form).entries());
    setFormError('');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Сохраняем…';
    try {
      await api('/api/purchases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      closeModal();
      await load();
      toast('Поступление добавлено · показатели пересчитаны');
    } catch (error) {
      setFormError(error.message);
      submitBtn.disabled = false;
      submitBtn.textContent = 'Добавить поступление';
    }
  });
}

function openSaleForm() {
  const today = state.meta.today;
  const marketplaces = state.meta.marketplaces
    .map((m) => `<option value="${esc(m.code)}">${esc(m.name)}</option>`)
    .join('');
  openModal(`
    <div class="modal-head">
      <div>
        <div class="drawer-kicker">Продажи</div>
        <h2 class="modal-title">Новая продажа</h2>
      </div>
      <button class="icon-btn" type="button" data-close-modal aria-label="Закрыть">×</button>
    </div>
    <form id="saleForm" class="form" novalidate>
      <div class="field-row">
        <label class="field"><span>Дата продажи</span><input type="date" name="date" value="${today}" required /></label>
        <label class="field"><span>Площадка</span><select name="marketplace">${marketplaces}</select></label>
      </div>
      <label class="field"><span>Товар</span><select name="productId">${productOptions()}</select></label>
      <div class="field-row">
        <label class="field"><span>Количество, шт</span><input type="number" name="qty" min="1" step="1" value="1" required /></label>
        <label class="field"><span>Цена продажи за шт, ₽</span><input type="text" name="unitPrice" inputmode="decimal" placeholder="1 500" required /></label>
      </div>
      <div class="field-row three">
        <label class="field"><span>Комиссия, ₽</span><input type="text" name="commission" inputmode="decimal" value="0" /></label>
        <label class="field"><span>Логистика, ₽</span><input type="text" name="logistics" inputmode="decimal" value="0" /></label>
        <label class="field"><span>Реклама, ₽</span><input type="text" name="ads" inputmode="decimal" value="0" /></label>
      </div>
      <div class="form-hint">Расходы указываются на всю продажу (не за единицу). Если остатка не хватит — продажа не будет создана.</div>
      <div class="form-error" id="formError" hidden></div>
      <div class="modal-actions">
        <button type="button" class="btn ghost" data-close-modal>Отмена</button>
        <button type="submit" class="btn primary">Добавить продажу</button>
      </div>
    </form>`);

  $('#saleForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.target;
    const submitBtn = form.querySelector('button[type="submit"]');
    const payload = Object.fromEntries(new FormData(form).entries());
    setFormError('');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Сохраняем…';
    try {
      await api('/api/sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      closeModal();
      await load();
      toast('Продажа добавлена · показатели пересчитаны');
    } catch (error) {
      setFormError(error.message);
      submitBtn.disabled = false;
      submitBtn.textContent = 'Добавить продажу';
    }
  });
}

/* ---------- События ---------- */

function init() {
  document.addEventListener('click', (event) => {
    const saleRow = event.target.closest('[data-sale-id]');
    if (saleRow) return openSaleDrawer(saleRow.dataset.saleId);

    const purchaseRow = event.target.closest('[data-purchase-id]');
    if (purchaseRow) return openPurchaseDrawer(purchaseRow.dataset.purchaseId);

    if (event.target.closest('[data-close-drawer]')) return closeDrawer();
    if (event.target.closest('[data-close-modal]')) return closeModal();
    if (event.target === $('#scrim')) return closeDrawer();
    if (event.target === $('#modalBackdrop')) return closeModal();

    const tab = event.target.closest('[data-tab]');
    if (tab) {
      state.tab = tab.dataset.tab;
      return renderOps();
    }

    const chip = event.target.closest('[data-preset]');
    if (chip) return applyPreset(chip.dataset.preset);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!$('#modalBackdrop').hidden) closeModal();
    else if (!$('#drawer').hidden) closeDrawer();
  });

  $('#btnPurchase').addEventListener('click', openPurchaseForm);
  $('#btnSale').addEventListener('click', openSaleForm);

  const onDateChange = () => {
    const from = $('#dateFrom').value;
    const to = $('#dateTo').value;
    if (from && to && from > to) {
      toast('Дата начала периода позже даты окончания', 'error');
      return;
    }
    state.preset = 'custom';
    state.period = { from, to };
    renderChips();
    load();
  };
  $('#dateFrom').addEventListener('change', onDateChange);
  $('#dateTo').addEventListener('change', onDateChange);

  $('#btnReset').addEventListener('click', async () => {
    const ok = window.confirm('Вернуть демо-данные из задания? Все добавленные операции будут удалены.');
    if (!ok) return;
    try {
      await api('/api/reset', { method: 'POST' });
      state.preset = 'all';
      state.period = { from: '', to: '' };
      state.presets = [];
      state.dataRangeKey = null;
      renderChips();
      syncDateInputs();
      await load();
      toast('Демо-данные восстановлены');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  load();
}

init();
