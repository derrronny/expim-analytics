import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { resetDatabase } from '../src/seed.js';
import { DomainError } from '../src/domain/errors.js';
import {
  buildReport,
  listPurchases,
  listSales,
  purchaseDetail,
  saleDetail,
} from '../src/services/report.js';

function seededDb() {
  const db = openDb(':memory:');
  resetDatabase(db);
  return db;
}

test('Отчёт на тестовых данных: итоговые показатели сходятся с ручным расчётом', () => {
  const db = seededDb();
  const report = buildReport(db);

  // Выручка: 3000 + 1500 + 2400 = 6900 ₽
  assert.equal(report.kpis.revenueKopecks, 690000);
  // Себестоимость FIFO: 1800 + 1000 + 1200 = 4000 ₽
  assert.equal(report.kpis.cogsKopecks, 400000);
  // Расходы: 550 + 300 + 440 = 1290 ₽
  assert.equal(report.kpis.expensesKopecks, 129000);
  // Прибыль: 6900 - 4000 - 1290 = 1610 ₽
  assert.equal(report.kpis.profitKopecks, 161000);
  assert.ok(Math.abs(report.kpis.marginPct - 23.33) < 0.01);
  // Остатки: 1×1000 (Товар А) + 3×600 (Товар Б) = 2800 ₽
  assert.equal(report.kpis.stockValueKopecks, 280000);
  assert.equal(report.kpis.stockQty, 4);

  // Инвариант: себестоимость проданного + стоимость остатков = сумма закупок
  const purchasesTotal = listPurchases(db).reduce((sum, p) => sum + p.qty * p.unitCostKopecks, 0);
  assert.equal(purchasesTotal, 680000);
  assert.equal(report.kpis.cogsKopecks + report.kpis.stockValueKopecks, purchasesTotal);
});

test('Отчёт: разрезы по товарам, площадкам и дням', () => {
  const db = seededDb();
  const report = buildReport(db);

  const byProduct = Object.fromEntries(report.byProduct.map((r) => [r.productName, r]));
  assert.equal(byProduct['Товар А'].revenueKopecks, 450000);
  assert.equal(byProduct['Товар А'].cogsKopecks, 280000);
  assert.equal(byProduct['Товар А'].expensesKopecks, 85000);
  assert.equal(byProduct['Товар А'].profitKopecks, 85000);
  assert.ok(Math.abs(byProduct['Товар А'].marginPct - 18.89) < 0.01);

  assert.equal(byProduct['Товар Б'].revenueKopecks, 240000);
  assert.equal(byProduct['Товар Б'].cogsKopecks, 120000);
  assert.equal(byProduct['Товар Б'].expensesKopecks, 44000);
  assert.equal(byProduct['Товар Б'].profitKopecks, 76000);
  assert.ok(Math.abs(byProduct['Товар Б'].marginPct - 31.67) < 0.01);

  const byMarketplace = Object.fromEntries(report.byMarketplace.map((r) => [r.marketplaceCode, r]));
  assert.equal(byMarketplace['ozon'].revenueKopecks, 540000);
  assert.equal(byMarketplace['ozon'].profitKopecks, 141000);
  assert.equal(byMarketplace['wb'].revenueKopecks, 150000);
  assert.equal(byMarketplace['wb'].profitKopecks, 20000);

  assert.deepEqual(
    report.byDay.map((d) => [d.date, d.revenueKopecks, d.profitKopecks]),
    [
      ['2026-12-05', 300000, 65000],
      ['2026-12-06', 150000, 20000],
      ['2026-12-07', 240000, 76000],
    ],
  );

  assert.deepEqual(
    report.stock.map((s) => [s.productName, s.qty, s.valueKopecks]),
    [
      ['Товар Б', 3, 180000],
      ['Товар А', 1, 100000],
    ],
  );
});

test('Отчёт: фильтр по периоду', () => {
  const db = seededDb();
  const report = buildReport(db, { from: '2026-12-06', to: '2026-12-07' });

  assert.equal(report.kpis.revenueKopecks, 390000);
  assert.equal(report.kpis.cogsKopecks, 220000);
  assert.equal(report.kpis.expensesKopecks, 74000);
  assert.equal(report.kpis.profitKopecks, 96000);
  // Остатки на 07.12: А — 1 шт (1000 ₽), Б — 3 шт (1800 ₽)
  assert.equal(report.kpis.stockValueKopecks, 280000);
  assert.equal(listSales(db, { from: '2026-12-06', to: '2026-12-07' }).length, 2);
});

test('Детализация: из каких партий сложилась себестоимость продажи', () => {
  const db = seededDb();
  const sales = listSales(db);
  const sale = sales.find((s) => s.date === '2026-12-05');
  const detail = saleDetail(db, sale.saleLineId);

  assert.equal(detail.sale.revenueKopecks, 300000);
  assert.equal(detail.sale.cogsKopecks, 180000);
  assert.deepEqual(
    detail.allocations.map((a) => [a.purchaseDate, a.qty, a.unitCostKopecks]),
    [
      ['2026-12-01', 1, 80000],
      ['2026-12-03', 1, 100000],
    ],
  );
  assert.deepEqual(
    detail.expenses.map((e) => [e.kind, e.amountKopecks]),
    [
      ['commission', 30000],
      ['logistics', 10000],
      ['ads', 15000],
    ],
  );

  const purchase = listPurchases(db).find((p) => p.docNumber === 'П-001');
  const pDetail = purchaseDetail(db, purchase.purchaseLineId);
  assert.equal(pDetail.purchase.allocatedQty, 1);
  assert.equal(pDetail.purchase.remainingQty, 0);
  assert.equal(pDetail.consumed.length, 1);
});

test('Отчёт: остаток партии в поступлениях считается на конец периода :to и сходится с KPI остатков', () => {
  const db = seededDb();

  // На 04.12 продаж Товара А ещё не было: партии 1 шт (П-001) и 3 шт (П-002) целы.
  const aTo04 = listPurchases(db, { to: '2026-12-04' }).filter(
    (p) => p.productName === 'Товар А',
  );
  assert.deepEqual(
    aTo04.map((p) => [p.docNumber, p.remainingQty]),
    [
      ['П-002', 3],
      ['П-001', 1],
    ],
  );
  const sumTo04 = aTo04.reduce((sum, p) => sum + p.remainingQty, 0);
  const stockA04 = buildReport(db, { to: '2026-12-04' }).stock.find(
    (s) => s.productName === 'Товар А',
  );
  assert.equal(sumTo04, 4);
  assert.equal(stockA04.qty, 4);

  // На 07.12 продажи 05.12 и 06.12 списали 3 шт: осталась 1 шт из партии П-002.
  const aTo07 = listPurchases(db, { to: '2026-12-07' }).filter(
    (p) => p.productName === 'Товар А',
  );
  assert.deepEqual(
    aTo07.map((p) => [p.docNumber, p.remainingQty]),
    [
      ['П-002', 1],
      ['П-001', 0],
    ],
  );
  const stockA07 = buildReport(db, { to: '2026-12-07' }).stock.find(
    (s) => s.productName === 'Товар А',
  );
  assert.equal(stockA07.qty, 1);

  // Детализация поступления тоже учитывает период: на 04.12 партия П-002 не расходовалась.
  const p002 = listPurchases(db).find((p) => p.docNumber === 'П-002');
  const detail04 = purchaseDetail(db, p002.purchaseLineId, { to: '2026-12-04' });
  assert.equal(detail04.purchase.remainingQty, 3);
  assert.equal(detail04.consumed.length, 0);

  const detail07 = purchaseDetail(db, p002.purchaseLineId, { to: '2026-12-07' });
  assert.equal(detail07.purchase.allocatedQty, 2);
  assert.equal(detail07.purchase.remainingQty, 1);
  assert.equal(
    detail07.consumed.reduce((sum, c) => sum + c.qty, 0),
    2,
  );
});

test('Отчёт: несуществующие даты периода отклоняются с DomainError 400', () => {
  const db = seededDb();
  const isBadDate = (err) =>
    err instanceof DomainError && err.status === 400 && /несуществующая дата/.test(err.message);

  assert.throws(() => buildReport(db, { from: '2026-02-30' }), isBadDate);
  assert.throws(() => buildReport(db, { from: '2026-13-99' }), isBadDate);
  assert.throws(() => listPurchases(db, { to: '2026-02-30' }), isBadDate);
  assert.throws(
    () => buildReport(db, { from: '2026-12-07', to: '2026-12-01' }),
    (err) =>
      err instanceof DomainError &&
      err.status === 400 &&
      /позже даты окончания/.test(err.message),
  );
});
