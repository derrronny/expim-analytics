import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, openDb, DB_PATH } from './db.js';
import { addPurchase, addSale } from './domain/operations.js';

export function loadSeed() {
  return JSON.parse(readFileSync(path.join(ROOT, 'db', 'seed.json'), 'utf8'));
}

export function isSeeded(db) {
  return db.prepare('SELECT COUNT(*) AS c FROM products').get().c > 0;
}

/**
 * Полностью очищает таблицы и загружает тестовый набор из db/seed.json.
 * Загрузка идёт через те же операции addPurchase/addSale, что и ручной ввод,
 * поэтому FIFO-аллокации считаются тем же кодом.
 */
export function resetDatabase(db, seed = loadSeed()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`
      DELETE FROM fifo_allocations;
      DELETE FROM expenses;
      DELETE FROM sale_lines;
      DELETE FROM sales;
      DELETE FROM purchase_lines;
      DELETE FROM purchases;
      DELETE FROM marketplace_skus;
      DELETE FROM products;
      DELETE FROM marketplaces;
    `);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const insMarketplace = db.prepare('INSERT INTO marketplaces (code, name) VALUES (?, ?)');
  for (const m of seed.marketplaces) insMarketplace.run(m.code, m.name);

  const insProduct = db.prepare('INSERT INTO products (sku, name) VALUES (?, ?)');
  const insSku = db.prepare(
    'INSERT INTO marketplace_skus (product_id, marketplace_code, external_id) VALUES (?, ?, ?)',
  );
  const productIds = new Map();
  for (const p of seed.products) {
    const id = Number(insProduct.run(p.sku, p.name).lastInsertRowid);
    productIds.set(p.sku, id);
    for (const s of p.skus ?? []) insSku.run(id, s.marketplace, s.externalId);
  }

  for (const purchase of seed.purchases) {
    for (const line of purchase.lines) {
      addPurchase(db, {
        date: purchase.date,
        productId: productIds.get(line.sku),
        qty: line.qty,
        unitCostKopecks: line.unitCost * 100,
        supplier: purchase.supplier,
        docNumber: purchase.docNumber,
      });
    }
  }

  for (const sale of seed.sales) {
    for (const line of sale.lines) {
      const expenses = line.expenses ?? {};
      addSale(db, {
        date: sale.date,
        marketplace: sale.marketplace,
        externalOrderId: sale.externalOrderId ?? null,
        productId: productIds.get(line.sku),
        qty: line.qty,
        unitPriceKopecks: line.unitPrice * 100,
        commissionKopecks: (expenses.commission ?? 0) * 100,
        logisticsKopecks: (expenses.logistics ?? 0) * 100,
        adsKopecks: (expenses.ads ?? 0) * 100,
      });
    }
  }
}

export function ensureSeeded(db) {
  if (!isSeeded(db)) resetDatabase(db);
}

// CLI: npm run reset
const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  const db = openDb(DB_PATH);
  resetDatabase(db);
  const counts = {
    purchases: db.prepare('SELECT COUNT(*) AS c FROM purchase_lines').get().c,
    sales: db.prepare('SELECT COUNT(*) AS c FROM sale_lines').get().c,
    allocations: db.prepare('SELECT COUNT(*) AS c FROM fifo_allocations').get().c,
  };
  console.log(`База ${DB_PATH} пересоздана:`, counts);
  db.close();
}
