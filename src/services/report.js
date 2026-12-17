import { DomainError } from '../domain/errors.js';
import { loadQueries } from '../domain/queries.js';

const MIN_DATE = '0000-01-01';
const MAX_DATE = '9999-12-31';

function normalizePeriod({ from, to } = {}) {
  const f = (from ?? '').trim();
  const t = (to ?? '').trim();
  for (const [value, label] of [
    [f, 'Дата начала'],
    [t, 'Дата окончания'],
  ]) {
    if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new DomainError(`Поле «${label}»: ожидается дата в формате ГГГГ-ММ-ДД`, 400);
    }
  }
  if (f && t && f > t) {
    throw new DomainError('Дата начала периода позже даты окончания', 400);
  }
  return { from: f || null, to: t || null, fromSql: f || MIN_DATE, toSql: t || MAX_DATE };
}

export function marginPct(profitKopecks, revenueKopecks) {
  if (!revenueKopecks) return null;
  return Math.round((profitKopecks / revenueKopecks) * 10000) / 100;
}

function withMargin(row) {
  return { ...row, marginPct: marginPct(row.profitKopecks, row.revenueKopecks) };
}

/**
 * Сводный отчёт за период: KPI, разрезы по товарам / площадкам / дням, остатки.
 * Все агрегаты считаются SQL-запросами из queries/report.sql.
 */
export function buildReport(db, period = {}) {
  const p = normalizePeriod(period);
  const q = loadQueries();
  const sqlParams = { from: p.fromSql, to: p.toSql };

  const byProduct = db.prepare(q.byProduct).all(sqlParams).map(withMargin);
  const byMarketplace = db.prepare(q.byMarketplace).all(sqlParams).map(withMargin);
  const byDay = db.prepare(q.byDay).all(sqlParams);
  const totalsRow = db.prepare(q.totals).get(sqlParams);
  const stock = db.prepare(q.stock).all({ to: p.toSql });

  const stockQty = stock.reduce((sum, row) => sum + row.qty, 0);
  const stockValueKopecks = stock.reduce((sum, row) => sum + row.valueKopecks, 0);

  const kpis = withMargin(totalsRow);
  kpis.stockQty = stockQty;
  kpis.stockValueKopecks = stockValueKopecks;

  return {
    period: { from: p.from, to: p.to },
    kpis,
    byProduct,
    byMarketplace,
    byDay,
    stock,
  };
}

export function listSales(db, period = {}) {
  const p = normalizePeriod(period);
  const q = loadQueries();
  return db
    .prepare(q.sales)
    .all({ from: p.fromSql, to: p.toSql })
    .map(withMargin);
}

export function listPurchases(db, period = {}) {
  const p = normalizePeriod(period);
  const q = loadQueries();
  return db.prepare(q.purchases).all({ from: p.fromSql, to: p.toSql });
}

export function saleDetail(db, saleLineId) {
  const id = Number(saleLineId);
  if (!Number.isInteger(id)) throw new DomainError('Некорректный идентификатор продажи', 400);
  const q = loadQueries();
  const sale = db.prepare(q.saleLine).get({ saleLineId: id });
  if (!sale) throw new DomainError('Строка продажи не найдена', 404);
  const allocations = db.prepare(q.saleAllocations).all({ saleLineId: id });
  const expenses = [
    { kind: 'commission', label: 'Комиссия площадки', amountKopecks: sale.commissionKopecks },
    { kind: 'logistics', label: 'Логистика', amountKopecks: sale.logisticsKopecks },
    { kind: 'ads', label: 'Реклама', amountKopecks: sale.adsKopecks },
  ];
  return { sale: withMargin(sale), allocations, expenses };
}

export function purchaseDetail(db, purchaseLineId) {
  const id = Number(purchaseLineId);
  if (!Number.isInteger(id)) throw new DomainError('Некорректный идентификатор поступления', 400);
  const q = loadQueries();
  const line = db.prepare(q.purchaseLine).get({ purchaseLineId: id });
  if (!line) throw new DomainError('Строка поступления не найдена', 404);
  const consumed = db.prepare(q.purchaseConsumed).all({ purchaseLineId: id });
  return {
    purchase: {
      ...line,
      remainingQty: line.qty - line.allocatedQty,
      totalKopecks: line.qty * line.unitCostKopecks,
    },
    consumed,
  };
}

function todayLocal() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function meta(db) {
  const q = loadQueries();
  const stock = db.prepare(q.stock).all({ to: MAX_DATE });
  const stockByProduct = new Map(stock.map((s) => [s.productId, s.qty]));
  const products = db
    .prepare('SELECT id, sku, name FROM products ORDER BY id')
    .all()
    .map((prod) => ({ ...prod, stockQty: stockByProduct.get(prod.id) ?? 0 }));
  const marketplaces = db.prepare('SELECT code, name FROM marketplaces ORDER BY code').all();
  const range = db
    .prepare(
      `SELECT MIN(d) AS minDate, MAX(d) AS maxDate FROM (
         SELECT purchased_at AS d FROM purchases
         UNION ALL
         SELECT sold_at AS d FROM sales
       )`,
    )
    .get();
  return {
    products,
    marketplaces,
    today: todayLocal(),
    dataRange: { minDate: range.minDate, maxDate: range.maxDate },
  };
}
