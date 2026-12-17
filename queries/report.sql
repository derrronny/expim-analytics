-- Отчётные SQL-запросы прототипа.
-- Сервер загружает этот файл и выполняет секции по имени (-- name: xxx).
-- Параметры: :from и :to (ISO-даты, включительно).
-- Все суммы — в копейках.

-- name: byProduct
SELECT
  f.product_id                                        AS productId,
  f.product_name                                      AS productName,
  SUM(f.qty)                                          AS qty,
  SUM(f.revenue_kopecks)                              AS revenueKopecks,
  SUM(f.cogs_kopecks)                                 AS cogsKopecks,
  SUM(f.commission_kopecks)                           AS commissionKopecks,
  SUM(f.logistics_kopecks)                            AS logisticsKopecks,
  SUM(f.ads_kopecks)                                  AS adsKopecks,
  SUM(f.expenses_kopecks)                             AS expensesKopecks,
  SUM(f.revenue_kopecks - f.cogs_kopecks - f.expenses_kopecks) AS profitKopecks
FROM v_sale_line_finance f
WHERE f.sold_at BETWEEN :from AND :to
GROUP BY f.product_id, f.product_name
ORDER BY profitKopecks DESC, f.product_name ASC;

-- name: byMarketplace
SELECT
  f.marketplace_code                                  AS marketplaceCode,
  f.marketplace_name                                  AS marketplaceName,
  SUM(f.qty)                                          AS qty,
  SUM(f.revenue_kopecks)                              AS revenueKopecks,
  SUM(f.cogs_kopecks)                                 AS cogsKopecks,
  SUM(f.commission_kopecks)                           AS commissionKopecks,
  SUM(f.logistics_kopecks)                            AS logisticsKopecks,
  SUM(f.ads_kopecks)                                  AS adsKopecks,
  SUM(f.expenses_kopecks)                             AS expensesKopecks,
  SUM(f.revenue_kopecks - f.cogs_kopecks - f.expenses_kopecks) AS profitKopecks
FROM v_sale_line_finance f
WHERE f.sold_at BETWEEN :from AND :to
GROUP BY f.marketplace_code, f.marketplace_name
ORDER BY revenueKopecks DESC;

-- name: byDay
SELECT
  f.sold_at                                           AS date,
  SUM(f.revenue_kopecks)                              AS revenueKopecks,
  SUM(f.cogs_kopecks)                                 AS cogsKopecks,
  SUM(f.expenses_kopecks)                             AS expensesKopecks,
  SUM(f.revenue_kopecks - f.cogs_kopecks - f.expenses_kopecks) AS profitKopecks
FROM v_sale_line_finance f
WHERE f.sold_at BETWEEN :from AND :to
GROUP BY f.sold_at
ORDER BY f.sold_at;

-- name: totals
SELECT
  COUNT(*)                                            AS salesCount,
  COALESCE(SUM(f.qty), 0)                             AS qty,
  COALESCE(SUM(f.revenue_kopecks), 0)                 AS revenueKopecks,
  COALESCE(SUM(f.cogs_kopecks), 0)                    AS cogsKopecks,
  COALESCE(SUM(f.commission_kopecks), 0)              AS commissionKopecks,
  COALESCE(SUM(f.logistics_kopecks), 0)               AS logisticsKopecks,
  COALESCE(SUM(f.ads_kopecks), 0)                     AS adsKopecks,
  COALESCE(SUM(f.expenses_kopecks), 0)                AS expensesKopecks,
  COALESCE(SUM(f.revenue_kopecks - f.cogs_kopecks - f.expenses_kopecks), 0) AS profitKopecks
FROM v_sale_line_finance f
WHERE f.sold_at BETWEEN :from AND :to;

-- name: sales
SELECT
  f.sale_line_id                                      AS saleLineId,
  f.sale_id                                           AS saleId,
  f.sold_at                                           AS date,
  f.marketplace_code                                  AS marketplaceCode,
  f.marketplace_name                                  AS marketplaceName,
  s.external_order_id                                 AS externalOrderId,
  f.product_id                                        AS productId,
  f.product_name                                      AS productName,
  f.qty                                               AS qty,
  f.unit_price_kopecks                                AS unitPriceKopecks,
  f.revenue_kopecks                                   AS revenueKopecks,
  f.cogs_kopecks                                      AS cogsKopecks,
  f.commission_kopecks                                AS commissionKopecks,
  f.logistics_kopecks                                 AS logisticsKopecks,
  f.ads_kopecks                                       AS adsKopecks,
  f.expenses_kopecks                                  AS expensesKopecks,
  f.revenue_kopecks - f.cogs_kopecks - f.expenses_kopecks AS profitKopecks
FROM v_sale_line_finance f
JOIN sales s ON s.id = f.sale_id
WHERE f.sold_at BETWEEN :from AND :to
ORDER BY f.sold_at DESC, f.sale_line_id DESC;

-- name: purchases
-- Остаток партии — на конец периода :to: списываем только продажи с sold_at <= :to.
WITH alloc AS (
  SELECT a.purchase_line_id, SUM(a.qty) AS allocated_qty
  FROM fifo_allocations a
  JOIN sale_lines sl ON sl.id = a.sale_line_id
  JOIN sales s       ON s.id = sl.sale_id
  WHERE s.sold_at <= :to
  GROUP BY a.purchase_line_id
)
SELECT
  pl.id                                               AS purchaseLineId,
  pl.purchase_id                                      AS purchaseId,
  p.purchased_at                                      AS date,
  p.doc_number                                        AS docNumber,
  p.supplier                                          AS supplier,
  pl.product_id                                       AS productId,
  pr.name                                             AS productName,
  pl.qty                                              AS qty,
  pl.unit_cost_kopecks                                AS unitCostKopecks,
  COALESCE(a.allocated_qty, 0)                        AS allocatedQty,
  pl.qty - COALESCE(a.allocated_qty, 0)               AS remainingQty
FROM purchase_lines pl
JOIN purchases p    ON p.id = pl.purchase_id
JOIN products pr    ON pr.id = pl.product_id
LEFT JOIN alloc a   ON a.purchase_line_id = pl.id
WHERE p.purchased_at BETWEEN :from AND :to
ORDER BY p.purchased_at DESC, pl.id DESC;

-- name: stock
-- Остатки на конец периода :to: только партии, поступившие до :to,
-- за вычетом того, что съели продажи до :to (включительно).
WITH alloc_to AS (
  SELECT a.purchase_line_id, SUM(a.qty) AS allocated_qty
  FROM fifo_allocations a
  JOIN sale_lines sl ON sl.id = a.sale_line_id
  JOIN sales s       ON s.id = sl.sale_id
  WHERE s.sold_at <= :to
  GROUP BY a.purchase_line_id
)
SELECT
  pl.product_id                                       AS productId,
  pr.name                                             AS productName,
  SUM(pl.qty - COALESCE(at.allocated_qty, 0))         AS qty,
  SUM((pl.qty - COALESCE(at.allocated_qty, 0)) * pl.unit_cost_kopecks) AS valueKopecks
FROM purchase_lines pl
JOIN purchases p   ON p.id = pl.purchase_id
JOIN products pr   ON pr.id = pl.product_id
LEFT JOIN alloc_to at ON at.purchase_line_id = pl.id
WHERE p.purchased_at <= :to
GROUP BY pl.product_id, pr.name
HAVING SUM(pl.qty - COALESCE(at.allocated_qty, 0)) > 0
ORDER BY valueKopecks DESC;

-- name: saleLine
SELECT
  f.sale_line_id                                      AS saleLineId,
  f.sale_id                                           AS saleId,
  f.sold_at                                           AS date,
  f.marketplace_code                                  AS marketplaceCode,
  f.marketplace_name                                  AS marketplaceName,
  s.external_order_id                                 AS externalOrderId,
  f.product_id                                        AS productId,
  f.product_name                                      AS productName,
  f.qty                                               AS qty,
  f.unit_price_kopecks                                AS unitPriceKopecks,
  f.revenue_kopecks                                   AS revenueKopecks,
  f.cogs_kopecks                                      AS cogsKopecks,
  f.commission_kopecks                                AS commissionKopecks,
  f.logistics_kopecks                                 AS logisticsKopecks,
  f.ads_kopecks                                       AS adsKopecks,
  f.expenses_kopecks                                  AS expensesKopecks,
  f.revenue_kopecks - f.cogs_kopecks - f.expenses_kopecks AS profitKopecks
FROM v_sale_line_finance f
JOIN sales s ON s.id = f.sale_id
WHERE f.sale_line_id = :saleLineId;

-- name: saleAllocations
SELECT
  a.purchase_line_id                                  AS purchaseLineId,
  a.qty                                               AS qty,
  a.unit_cost_kopecks                                 AS unitCostKopecks,
  p.purchased_at                                      AS purchaseDate,
  p.doc_number                                        AS docNumber,
  p.supplier                                          AS supplier
FROM fifo_allocations a
JOIN purchase_lines pl ON pl.id = a.purchase_line_id
JOIN purchases p       ON p.id = pl.purchase_id
WHERE a.sale_line_id = :saleLineId
ORDER BY p.purchased_at, a.purchase_line_id;

-- name: purchaseLine
SELECT
  pl.id                                               AS purchaseLineId,
  pl.purchase_id                                      AS purchaseId,
  p.purchased_at                                      AS date,
  p.doc_number                                        AS docNumber,
  p.supplier                                          AS supplier,
  pl.product_id                                       AS productId,
  pr.name                                             AS productName,
  pl.qty                                              AS qty,
  pl.unit_cost_kopecks                                AS unitCostKopecks,
  COALESCE((
    SELECT SUM(a.qty)
    FROM fifo_allocations a
    JOIN sale_lines sl ON sl.id = a.sale_line_id
    JOIN sales s       ON s.id = sl.sale_id
    WHERE a.purchase_line_id = pl.id AND s.sold_at <= :to
  ), 0) AS allocatedQty
FROM purchase_lines pl
JOIN purchases p ON p.id = pl.purchase_id
JOIN products pr ON pr.id = pl.product_id
WHERE pl.id = :purchaseLineId;

-- name: purchaseConsumed
SELECT
  a.sale_line_id                                      AS saleLineId,
  a.qty                                               AS qty,
  s.sold_at                                           AS saleDate,
  s.marketplace_code                                  AS marketplaceCode,
  sl.product_id                                       AS productId
FROM fifo_allocations a
JOIN sale_lines sl ON sl.id = a.sale_line_id
JOIN sales s       ON s.id = sl.sale_id
WHERE a.purchase_line_id = :purchaseLineId AND s.sold_at <= :to
ORDER BY s.sold_at, a.sale_line_id;
