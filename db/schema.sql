-- EXPIM · Прототип управленческой аналитики
-- СУБД: SQLite (файл data/expim.db, создаётся автоматически)
-- Деньги хранятся в копейках (INTEGER), даты — в формате ISO YYYY-MM-DD.

PRAGMA foreign_keys = ON;

-- ============================================================
-- Справочники
-- ============================================================

CREATE TABLE IF NOT EXISTS marketplaces (
  code TEXT PRIMARY KEY,          -- 'ozon' | 'wb'
  name TEXT NOT NULL              -- отображаемое название
);

CREATE TABLE IF NOT EXISTS products (
  id   INTEGER PRIMARY KEY,
  sku  TEXT NOT NULL UNIQUE,      -- внутренний артикул
  name TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT 'шт'
);

-- Один товар может продаваться на разных маркетплейсах под разными ID.
CREATE TABLE IF NOT EXISTS marketplace_skus (
  id               INTEGER PRIMARY KEY,
  product_id       INTEGER NOT NULL REFERENCES products(id),
  marketplace_code TEXT    NOT NULL REFERENCES marketplaces(code),
  external_id      TEXT    NOT NULL,     -- SKU/артикул на площадке
  UNIQUE (marketplace_code, external_id)
);
CREATE INDEX IF NOT EXISTS idx_marketplace_skus_product ON marketplace_skus(product_id);

-- ============================================================
-- Закупки (поступления). Документ -> строки (партии товара).
-- Каждая строка purchase_lines — отдельная партия со своей ценой.
-- ============================================================

CREATE TABLE IF NOT EXISTS purchases (
  id          INTEGER PRIMARY KEY,
  doc_number  TEXT,
  supplier    TEXT,
  purchased_at TEXT NOT NULL CHECK (purchased_at GLOB '????-??-??'),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS purchase_lines (
  id                INTEGER PRIMARY KEY,
  purchase_id       INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  product_id        INTEGER NOT NULL REFERENCES products(id),
  qty               INTEGER NOT NULL CHECK (qty > 0),
  unit_cost_kopecks INTEGER NOT NULL CHECK (unit_cost_kopecks >= 0)
);
CREATE INDEX IF NOT EXISTS idx_purchase_lines_product ON purchase_lines(product_id);
CREATE INDEX IF NOT EXISTS idx_purchase_lines_purchase ON purchase_lines(purchase_id);

-- ============================================================
-- Продажи. Документ -> строки (площадка + товар + цена).
-- Расходы привязаны к строке продажи (площадка + товар).
-- ============================================================

CREATE TABLE IF NOT EXISTS sales (
  id               INTEGER PRIMARY KEY,
  sold_at          TEXT NOT NULL CHECK (sold_at GLOB '????-??-??'),
  marketplace_code TEXT NOT NULL REFERENCES marketplaces(code),
  external_order_id TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(sold_at);

CREATE TABLE IF NOT EXISTS sale_lines (
  id                 INTEGER PRIMARY KEY,
  sale_id            INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  product_id         INTEGER NOT NULL REFERENCES products(id),
  qty                INTEGER NOT NULL CHECK (qty > 0),
  unit_price_kopecks INTEGER NOT NULL CHECK (unit_price_kopecks >= 0)
);
CREATE INDEX IF NOT EXISTS idx_sale_lines_sale ON sale_lines(sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_lines_product ON sale_lines(product_id);

CREATE TABLE IF NOT EXISTS expenses (
  id             INTEGER PRIMARY KEY,
  sale_line_id   INTEGER NOT NULL REFERENCES sale_lines(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('commission', 'logistics', 'ads')),
  amount_kopecks INTEGER NOT NULL CHECK (amount_kopecks >= 0),
  UNIQUE (sale_line_id, kind)
);

-- ============================================================
-- FIFO-аллокации: материализованный след расчёта себестоимости.
-- Строка = «эта продажа (sale_line) съела qty шт. из этой партии
-- (purchase_line) по цене unit_cost_kopecks».
-- Пересчитывается при любом изменении закупок/продаж.
-- ============================================================

CREATE TABLE IF NOT EXISTS fifo_allocations (
  id                 INTEGER PRIMARY KEY,
  sale_line_id       INTEGER NOT NULL REFERENCES sale_lines(id) ON DELETE CASCADE,
  purchase_line_id   INTEGER NOT NULL REFERENCES purchase_lines(id),
  qty                INTEGER NOT NULL CHECK (qty > 0),
  unit_cost_kopecks  INTEGER NOT NULL CHECK (unit_cost_kopecks >= 0),
  UNIQUE (sale_line_id, purchase_line_id)
);
CREATE INDEX IF NOT EXISTS idx_fifo_sale_line ON fifo_allocations(sale_line_id);
CREATE INDEX IF NOT EXISTS idx_fifo_purchase_line ON fifo_allocations(purchase_line_id);

-- ============================================================
-- Представление: финансы по каждой строке продажи.
-- ============================================================

DROP VIEW IF EXISTS v_sale_line_finance;
CREATE VIEW v_sale_line_finance AS
SELECT
  sl.id                                  AS sale_line_id,
  s.id                                   AS sale_id,
  s.sold_at                              AS sold_at,
  s.marketplace_code                     AS marketplace_code,
  m.name                                 AS marketplace_name,
  sl.product_id                          AS product_id,
  p.name                                 AS product_name,
  sl.qty                                 AS qty,
  sl.unit_price_kopecks                  AS unit_price_kopecks,
  sl.qty * sl.unit_price_kopecks         AS revenue_kopecks,
  COALESCE(cogs.cogs_kopecks, 0)         AS cogs_kopecks,
  COALESCE(exp.commission_kopecks, 0)    AS commission_kopecks,
  COALESCE(exp.logistics_kopecks, 0)     AS logistics_kopecks,
  COALESCE(exp.ads_kopecks, 0)           AS ads_kopecks,
  COALESCE(exp.commission_kopecks, 0)
    + COALESCE(exp.logistics_kopecks, 0)
    + COALESCE(exp.ads_kopecks, 0)       AS expenses_kopecks
FROM sale_lines sl
JOIN sales s        ON s.id = sl.sale_id
JOIN products p     ON p.id = sl.product_id
JOIN marketplaces m ON m.code = s.marketplace_code
LEFT JOIN (
  SELECT sale_line_id, SUM(qty * unit_cost_kopecks) AS cogs_kopecks
  FROM fifo_allocations
  GROUP BY sale_line_id
) cogs ON cogs.sale_line_id = sl.id
LEFT JOIN (
  SELECT
    sale_line_id,
    SUM(CASE WHEN kind = 'commission' THEN amount_kopecks ELSE 0 END) AS commission_kopecks,
    SUM(CASE WHEN kind = 'logistics'  THEN amount_kopecks ELSE 0 END) AS logistics_kopecks,
    SUM(CASE WHEN kind = 'ads'        THEN amount_kopecks ELSE 0 END) AS ads_kopecks
  FROM expenses
  GROUP BY sale_line_id
) exp ON exp.sale_line_id = sl.id;
