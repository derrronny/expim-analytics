import { DomainError } from './errors.js';
import { recalcAllocations } from './fifo.js';

/** Выполняет fn в транзакции; при ошибке откатывает изменения. */
export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function assertDate(value, field = 'Дата') {
  const s = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw new DomainError(`Поле «${field}»: ожидается дата в формате ГГГГ-ММ-ДД`);
  }
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    throw new DomainError(`Поле «${field}»: несуществующая дата ${s}`);
  }
  return s;
}

function assertInt(value, field, { min = 0 } = {}) {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(n)) {
    throw new DomainError(`Поле «${field}»: ожидается целое число`);
  }
  if (n < min) {
    throw new DomainError(
      min === 1
        ? `Поле «${field}»: должно быть больше нуля`
        : `Поле «${field}»: не может быть отрицательным`,
    );
  }
  return n;
}

function ensureProduct(db, productId) {
  const product = db.prepare('SELECT id, sku, name FROM products WHERE id = ?').get(productId);
  if (!product) throw new DomainError('Товар не найден', 404);
  return product;
}

function ensureMarketplace(db, code) {
  const marketplace = db
    .prepare('SELECT code, name FROM marketplaces WHERE code = ?')
    .get(code);
  if (!marketplace) throw new DomainError('Площадка не найдена', 404);
  return marketplace;
}

/**
 * Добавляет поступление (одна партия = одна строка документа).
 * После вставки пересчитывает FIFO: задним числом новое поступление
 * меняет себестоимость последующих продаж.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{date:string, productId:number, qty:number, unitCostKopecks:number,
 *          supplier?:string, docNumber?:string}} input
 */
export function addPurchase(db, input) {
  const date = assertDate(input.date);
  const productId = assertInt(input.productId, 'Товар', { min: 1 });
  const qty = assertInt(input.qty, 'Количество', { min: 1 });
  const unitCostKopecks = assertInt(input.unitCostKopecks, 'Цена закупки', { min: 0 });

  return withTransaction(db, () => {
    ensureProduct(db, productId);
    const purchase = db
      .prepare('INSERT INTO purchases (doc_number, supplier, purchased_at) VALUES (?, ?, ?)')
      .run(trimOrNull(input.docNumber), trimOrNull(input.supplier), date);
    const line = db
      .prepare(
        `INSERT INTO purchase_lines (purchase_id, product_id, qty, unit_cost_kopecks)
         VALUES (?, ?, ?, ?)`,
      )
      .run(purchase.lastInsertRowid, productId, qty, unitCostKopecks);
    recalcAllocations(db);
    return {
      purchaseId: Number(purchase.lastInsertRowid),
      purchaseLineId: Number(line.lastInsertRowid),
    };
  });
}

/**
 * Добавляет продажу (одна строка = один товар на одной площадке).
 * Расходы привязываются к строке продажи.
 * Если остатка не хватает — транзакция откатывается.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{date:string, marketplace:string, productId:number, qty:number,
 *          unitPriceKopecks:number, commissionKopecks?:number,
 *          logisticsKopecks?:number, adsKopecks?:number,
 *          externalOrderId?:string}} input
 */
export function addSale(db, input) {
  const date = assertDate(input.date);
  const marketplace = String(input.marketplace ?? '').trim();
  if (!marketplace) throw new DomainError('Поле «Площадка» обязательно');
  const productId = assertInt(input.productId, 'Товар', { min: 1 });
  const qty = assertInt(input.qty, 'Количество', { min: 1 });
  const unitPriceKopecks = assertInt(input.unitPriceKopecks, 'Цена продажи', { min: 0 });
  const commissionKopecks = assertInt(input.commissionKopecks ?? 0, 'Комиссия', { min: 0 });
  const logisticsKopecks = assertInt(input.logisticsKopecks ?? 0, 'Логистика', { min: 0 });
  const adsKopecks = assertInt(input.adsKopecks ?? 0, 'Реклама', { min: 0 });

  return withTransaction(db, () => {
    ensureProduct(db, productId);
    ensureMarketplace(db, marketplace);

    const sale = db
      .prepare(
        'INSERT INTO sales (sold_at, marketplace_code, external_order_id) VALUES (?, ?, ?)',
      )
      .run(date, marketplace, trimOrNull(input.externalOrderId));
    const line = db
      .prepare(
        `INSERT INTO sale_lines (sale_id, product_id, qty, unit_price_kopecks)
         VALUES (?, ?, ?, ?)`,
      )
      .run(sale.lastInsertRowid, productId, qty, unitPriceKopecks);
    const saleLineId = Number(line.lastInsertRowid);

    const insertExpense = db.prepare(
      'INSERT INTO expenses (sale_line_id, kind, amount_kopecks) VALUES (?, ?, ?)',
    );
    if (commissionKopecks > 0) insertExpense.run(saleLineId, 'commission', commissionKopecks);
    if (logisticsKopecks > 0) insertExpense.run(saleLineId, 'logistics', logisticsKopecks);
    if (adsKopecks > 0) insertExpense.run(saleLineId, 'ads', adsKopecks);

    // Если остатка не хватит, recalcAllocations бросит ошибку -> ROLLBACK.
    recalcAllocations(db);

    return { saleId: Number(sale.lastInsertRowid), saleLineId };
  });
}

function trimOrNull(value) {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s === '' ? null : s;
}
