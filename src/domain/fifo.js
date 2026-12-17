import { DomainError } from './errors.js';

/**
 * Нехватка остатка при расчёте FIFO.
 * Бросается внутри транзакции — вызывающий код откатывает вставку.
 */
export class InsufficientStockError extends DomainError {
  constructor({ productId, productName, date, missing }) {
    super(
      `Недостаточно товара «${productName}» на ${formatRuDate(date)}: ` +
        `не хватает ${missing} шт.`,
      422,
    );
    this.name = 'InsufficientStockError';
    this.details = { productId, productName, date, missing };
  }
}

export function formatRuDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

function compareByDateThenId(a, b) {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  return a.id - b.id;
}

/**
 * Чистый FIFO-планировщик.
 *
 * Правила:
 *  - партии расходуются в порядке (дата поступления, id строки);
 *  - продажа может расходовать только партии, поступившие не позже даты продажи;
 *  - продажи обрабатываются в порядке (дата продажи, id строки).
 *
 * @param {{id:number,date:string,qty:number,unitCost:number}[]} lots
 * @param {{id:number,date:string,qty:number}[]} sales
 * @returns {{allocations:{saleLineId:number,purchaseLineId:number,qty:number,unitCost:number}[], shortages:{saleLineId:number,date:string,missing:number}[]}}
 */
export function allocateFIFO(lots, sales) {
  const pool = [...lots]
    .sort(compareByDateThenId)
    .map((lot) => ({ ...lot, remaining: lot.qty }));
  const queue = [...sales].sort(compareByDateThenId);
  const allocations = [];
  const shortages = [];

  for (const sale of queue) {
    let need = sale.qty;
    for (const lot of pool) {
      if (need === 0) break;
      // Партии отсортированы по дате: более поздние уже не подходят.
      if (lot.date > sale.date) break;
      if (lot.remaining <= 0) continue;
      const take = Math.min(need, lot.remaining);
      lot.remaining -= take;
      need -= take;
      allocations.push({
        saleLineId: sale.id,
        purchaseLineId: lot.id,
        qty: take,
        unitCost: lot.unitCost,
      });
    }
    if (need > 0) {
      shortages.push({ saleLineId: sale.id, date: sale.date, missing: need });
    }
  }

  return { allocations, shortages, pool };
}

/**
 * Полный пересчёт FIFO-аллокаций в БД. Вызывается внутри транзакции.
 * Для прототипа пересчитываем все товары; в целевой системе —
 * только затронутые товары и только с даты изменения (см. ARCHITECTURE.md).
 */
export function recalcAllocations(db) {
  const lots = db
    .prepare(
      `SELECT pl.id, p.purchased_at AS date, pl.qty, pl.unit_cost_kopecks AS unitCost,
              pl.product_id AS productId
       FROM purchase_lines pl
       JOIN purchases p ON p.id = pl.purchase_id
       ORDER BY p.purchased_at, pl.id`,
    )
    .all();
  const sales = db
    .prepare(
      `SELECT sl.id, s.sold_at AS date, sl.qty, sl.product_id AS productId
       FROM sale_lines sl
       JOIN sales s ON s.id = sl.sale_id
       ORDER BY s.sold_at, sl.id`,
    )
    .all();

  const lotsByProduct = new Map();
  for (const lot of lots) {
    if (!lotsByProduct.has(lot.productId)) lotsByProduct.set(lot.productId, []);
    lotsByProduct.get(lot.productId).push(lot);
  }
  const salesByProduct = new Map();
  for (const sale of sales) {
    if (!salesByProduct.has(sale.productId)) salesByProduct.set(sale.productId, []);
    salesByProduct.get(sale.productId).push(sale);
  }

  const productIds = new Set([...lotsByProduct.keys(), ...salesByProduct.keys()]);
  const allAllocations = [];
  const nameStmt = db.prepare('SELECT name FROM products WHERE id = ?');

  for (const productId of productIds) {
    const productLots = lotsByProduct.get(productId) ?? [];
    const productSales = salesByProduct.get(productId) ?? [];
    const { allocations, shortages } = allocateFIFO(productLots, productSales);
    if (shortages.length > 0) {
      const first = shortages[0];
      const productName = nameStmt.get(productId)?.name ?? `#${productId}`;
      throw new InsufficientStockError({
        productId,
        productName,
        date: first.date,
        missing: first.missing,
      });
    }
    allAllocations.push(...allocations);
  }

  db.exec('DELETE FROM fifo_allocations');
  const insert = db.prepare(
    `INSERT INTO fifo_allocations (sale_line_id, purchase_line_id, qty, unit_cost_kopecks)
     VALUES (?, ?, ?, ?)`,
  );
  for (const a of allAllocations) {
    insert.run(a.saleLineId, a.purchaseLineId, a.qty, a.unitCost);
  }
  return allAllocations.length;
}
