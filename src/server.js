import http from 'node:http';
import { openDb, DB_PATH } from './db.js';
import { ensureSeeded } from './seed.js';
import { createHandler } from './api.js';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

const db = openDb(DB_PATH);
ensureSeeded(db);

const server = http.createServer(createHandler(db));

server.listen(PORT, HOST, () => {
  console.log(`EXPIM Analytics запущен: http://localhost:${PORT}`);
  console.log(`База данных: ${DB_PATH}`);
});
