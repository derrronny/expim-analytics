import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateFIFO } from '../src/domain/fifo.js';

test('FIFO: партии расходуются по порядку поступления, остаток считается верно', () => {
  const lots = [
    { id: 1, date: '2026-12-01', qty: 1, unitCost: 80000 },
    { id: 2, date: '2026-12-03', qty: 3, unitCost: 100000 },
  ];
  const sales = [
    { id: 1, date: '2026-12-05', qty: 2 },
    { id: 2, date: '2026-12-06', qty: 1 },
  ];

  const { allocations, shortages } = allocateFIFO(lots, sales);

  assert.deepEqual(shortages, []);
  assert.deepEqual(allocations, [
    { saleLineId: 1, purchaseLineId: 1, qty: 1, unitCost: 80000 },
    { saleLineId: 1, purchaseLineId: 2, qty: 1, unitCost: 100000 },
    { saleLineId: 2, purchaseLineId: 2, qty: 1, unitCost: 100000 },
  ]);

  // Себестоимость: (800 + 1000) + 1000 = 2800 ₽
  const cogs = allocations.reduce((sum, a) => sum + a.qty * a.unitCost, 0);
  assert.equal(cogs, 280000);
});

test('FIFO: продажа не может расходовать партию, поступившую позже даты продажи', () => {
  const lots = [
    { id: 1, date: '2026-12-01', qty: 1, unitCost: 80000 },
    { id: 2, date: '2026-12-10', qty: 5, unitCost: 50000 },
  ];
  const sales = [{ id: 1, date: '2026-12-05', qty: 2 }];

  const { allocations, shortages } = allocateFIFO(lots, sales);

  assert.equal(allocations.length, 1);
  assert.equal(allocations[0].purchaseLineId, 1);
  assert.deepEqual(shortages, [{ saleLineId: 1, date: '2026-12-05', missing: 1 }]);
});

test('FIFO: при равных датах порядок задаёт id (стабильная сортировка)', () => {
  const lots = [
    { id: 2, date: '2026-12-01', qty: 1, unitCost: 90000 },
    { id: 1, date: '2026-12-01', qty: 1, unitCost: 70000 },
  ];
  const sales = [{ id: 5, date: '2026-12-02', qty: 2 }];

  const { allocations } = allocateFIFO(lots, sales);

  assert.deepEqual(
    allocations.map((a) => [a.purchaseLineId, a.unitCost]),
    [
      [1, 70000],
      [2, 90000],
    ],
  );
});
