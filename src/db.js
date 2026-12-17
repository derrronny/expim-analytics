import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const DB_PATH = process.env.EXPIM_DB || path.join(ROOT, 'data', 'expim.db');
export const SCHEMA_PATH = path.join(ROOT, 'db', 'schema.sql');

/**
 * Открывает SQLite-базу и применяет схему (идемпотентно).
 * @param {string} [dbPath] путь к файлу или ':memory:'
 */
export function openDb(dbPath = DB_PATH) {
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
  return db;
}
