import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DomainError } from './domain/errors.js';
import { parseRubToKopecks } from './domain/money.js';
import { addPurchase, addSale } from './domain/operations.js';
import {
  buildReport,
  listPurchases,
  listSales,
  meta,
  purchaseDetail,
  saleDetail,
} from './services/report.js';
import { resetDatabase } from './seed.js';
import { ROOT } from './db.js';

const PUBLIC_DIR = path.join(ROOT, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, error) {
  if (error instanceof DomainError) {
    sendJson(res, error.status, { error: error.message });
    return;
  }
  console.error('[api] unexpected error:', error);
  sendJson(res, 500, { error: 'Внутренняя ошибка сервера' });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new DomainError('Слишком большой запрос', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        const parsed = JSON.parse(text);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new DomainError('Некорректный JSON в теле запроса', 400));
      }
    });
    req.on('error', reject);
  });
}

function parseOptionalRub(value, fieldName) {
  if (value === undefined || value === null || value === '') return 0;
  return parseRubToKopecks(value, fieldName);
}

function periodFromQuery(url) {
  return {
    from: url.searchParams.get('from') || '',
    to: url.searchParams.get('to') || '',
  };
}

async function handleApi(db, req, res, url) {
  const { pathname } = url;
  const method = req.method;

  if (method === 'GET' && pathname === '/api/meta') {
    return sendJson(res, 200, meta(db));
  }
  if (method === 'GET' && pathname === '/api/report') {
    return sendJson(res, 200, buildReport(db, periodFromQuery(url)));
  }
  if (method === 'GET' && pathname === '/api/sales') {
    return sendJson(res, 200, listSales(db, periodFromQuery(url)));
  }
  if (method === 'GET' && pathname === '/api/purchases') {
    return sendJson(res, 200, listPurchases(db, periodFromQuery(url)));
  }

  let match = pathname.match(/^\/api\/sales\/(\d+)\/detail$/);
  if (method === 'GET' && match) {
    return sendJson(res, 200, saleDetail(db, match[1]));
  }
  match = pathname.match(/^\/api\/purchases\/(\d+)\/detail$/);
  if (method === 'GET' && match) {
    return sendJson(res, 200, purchaseDetail(db, match[1], periodFromQuery(url)));
  }

  if (method === 'POST' && pathname === '/api/purchases') {
    const body = await readJson(req);
    const result = addPurchase(db, {
      date: body.date,
      productId: body.productId,
      qty: body.qty,
      unitCostKopecks: parseRubToKopecks(body.unitPrice, 'Цена закупки'),
      supplier: body.supplier,
      docNumber: body.docNumber,
    });
    return sendJson(res, 201, { ok: true, ...result });
  }

  if (method === 'POST' && pathname === '/api/sales') {
    const body = await readJson(req);
    const result = addSale(db, {
      date: body.date,
      marketplace: body.marketplace,
      productId: body.productId,
      qty: body.qty,
      unitPriceKopecks: parseRubToKopecks(body.unitPrice, 'Цена продажи'),
      commissionKopecks: parseOptionalRub(body.commission, 'Комиссия'),
      logisticsKopecks: parseOptionalRub(body.logistics, 'Логистика'),
      adsKopecks: parseOptionalRub(body.ads, 'Реклама'),
      externalOrderId: body.externalOrderId,
    });
    return sendJson(res, 201, { ok: true, ...result });
  }

  if (method === 'POST' && pathname === '/api/reset') {
    resetDatabase(db);
    return sendJson(res, 200, { ok: true });
  }

  sendJson(res, 404, { error: 'Метод API не найден' });
}

async function serveStatic(res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const target = path.resolve(PUBLIC_DIR, relative);
  if (!target.startsWith(PUBLIC_DIR + path.sep) && target !== PUBLIC_DIR) {
    sendJson(res, 403, { error: 'Доступ запрещён' });
    return;
  }
  try {
    const content = await readFile(target);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: 'Файл не найден' });
  }
}

export function createHandler(db) {
  return async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        await handleApi(db, req, res, url);
      } else {
        await serveStatic(res, url.pathname);
      }
    } catch (error) {
      sendError(res, error);
    }
  };
}
