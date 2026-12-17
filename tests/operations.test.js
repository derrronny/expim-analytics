import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { resetDatabase } from '../src/seed.js';
import { addPurchase, addSale } from '../src/domain/operations.js';
import { buildReport, listSales } from '../src/services/report.js';
import { parseRubToKopecks, MAX_KOPECKS } from '../src/domain/money.js';

function seededDb() {
  const db = openDb(':memory:');
  resetDatabase(db);
  return db;
}

test('Операции: продажа без остатка отклоняется, данные не меняются', () => {
  const db = seededDb();
  const before = buildReport(db).kpis;

  assert.throws(
    () =>
      addSale(db, {
        date: '2026-12-08',
        marketplace: 'ozon',
        productId: 1,
        qty: 2, // в наличии после 07.12 остался 1 шт Товара А
        unitPriceKopecks: 150000,
      }),
    /Недостаточно товара «Товар А»/,
  );

  const after = buildReport(db).kpis;
  assert.deepEqual(after, before);
  assert.equal(listSales(db).length, 3);
});

test('Операции: задним числом добавленная закупка пересчитывает FIFO последующих продаж', () => {
  const db = seededDb();

  // Поступление 02.12 по 500 ₽ вклинивается между партиями 01.12 (800 ₽) и 03.12 (1000 ₽).
  addPurchase(db, {
    date: '2026-12-02',
    productId: 1,
    qty: 1,
    unitCostKopecks: 50000,
    docNumber: 'П-004',
    supplier: 'Поставщик 3',
  });

  const report = buildReport(db);
  // Продажа 05.12 (2 шт): 800 + 500 = 1300 вместо 1800
  // Продажа 06.12 (1 шт): 1000
  // Продажа 07.12 (2 шт Товара Б): 1200
  assert.equal(report.kpis.cogsKopecks, 350000);
  assert.equal(report.kpis.profitKopecks, 211000);
  // Остатки: A 2×1000 = 2000, Б 3×600 = 1800 -> 3800
  assert.equal(report.kpis.stockValueKopecks, 380000);
  // Инвариант сохраняется: 3500 + 3800 = 6800 + 500 закупок
  assert.equal(report.kpis.cogsKopecks + report.kpis.stockValueKopecks, 730000);

  const sale = listSales(db).find((s) => s.date === '2026-12-05');
  assert.equal(sale.cogsKopecks, 130000);
});

test('Операции: добавление продажи пересчитывает показатели и остатки', () => {
  const db = seededDb();
  const result = addSale(db, {
    date: '2026-12-08',
    marketplace: 'ozon',
    productId: 1,
    qty: 1,
    unitPriceKopecks: 150000,
    commissionKopecks: 15000,
    logisticsKopecks: 5000,
    adsKopecks: 0,
  });
  assert.ok(result.saleLineId > 0);

  const report = buildReport(db);
  // Выручка 6900 + 1500 = 8400, себестоимость 4000 + 1000 = 5000,
  // расходы 1290 + 200 = 1490, прибыль 8400 - 5000 - 1490 = 1910
  assert.equal(report.kpis.revenueKopecks, 840000);
  assert.equal(report.kpis.cogsKopecks, 500000);
  assert.equal(report.kpis.expensesKopecks, 149000);
  assert.equal(report.kpis.profitKopecks, 191000);
  // Остатки: Товар А продан полностью, остался только Б: 3×600 = 1800
  assert.equal(report.kpis.stockValueKopecks, 180000);
  assert.equal(report.kpis.stockQty, 3);
});

test('Деньги: разбор рублей в копейки без float-ошибок', () => {
  assert.equal(parseRubToKopecks('1 500'), 150000);
  assert.equal(parseRubToKopecks('1500,50'), 150050);
  assert.equal(parseRubToKopecks('0.1'), 10);
  assert.equal(parseRubToKopecks('1 234 567,89'), 123456789);
  assert.throws(() => parseRubToKopecks('12,345'), /некорректная сумма/);
  assert.throws(() => parseRubToKopecks('-5'), /некорректная сумма/);
});

test('Деньги: дробные копейки и огромные суммы отклоняются, точные числа принимаются', () => {
  assert.equal(parseRubToKopecks(1500), 150000);
  assert.equal(parseRubToKopecks(1500.5), 150050);
  assert.equal(parseRubToKopecks(0.1), 10);
  assert.equal(parseRubToKopecks('10000000000000'), MAX_KOPECKS);

  assert.throws(() => parseRubToKopecks(1.005), /некорректная сумма/);
  assert.throws(() => parseRubToKopecks(1500.999), /некорректная сумма/);
  assert.throws(() => parseRubToKopecks('999999999999999999999'), /слишком большая сумма/);
  assert.throws(() => parseRubToKopecks('10000000000000.01'), /слишком большая сумма/);
  assert.throws(() => parseRubToKopecks(999999999999999999999), /некорректная сумма/);
  assert.throws(() => parseRubToKopecks(Infinity), /некорректная сумма/);
});
