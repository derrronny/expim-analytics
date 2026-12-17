import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../db.js';

let cache = null;

/**
 * Парсит queries/report.sql на именованные секции:
 *   -- name: byProduct
 *   SELECT ...
 */
export function loadQueries(file = path.join(ROOT, 'queries', 'report.sql')) {
  if (file === path.join(ROOT, 'queries', 'report.sql') && cache) return cache;
  const text = readFileSync(file, 'utf8');
  const parts = text.split(/^-- name:\s*/m).slice(1);
  const queries = {};
  for (const part of parts) {
    const newline = part.indexOf('\n');
    const name = part.slice(0, newline).trim();
    const sql = part
      .slice(newline + 1)
      .split(/^-- name:/m)[0]
      .replace(/;\s*$/, '')
      .trim();
    if (name) queries[name] = sql;
  }
  if (file === path.join(ROOT, 'queries', 'report.sql')) cache = queries;
  return queries;
}
