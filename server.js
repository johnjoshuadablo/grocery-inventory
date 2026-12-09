'use strict';

// Grocery inventory – a small local web app.
// No dependencies: Node's built-in HTTP server and SQLite module.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '127.0.0.1';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'inventory.db');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 64 * 1024;

// ---------- Database ----------

const db = new DatabaseSync(DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS items (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT    NOT NULL,
    category     TEXT    NOT NULL,
    unit         TEXT    NOT NULL DEFAULT 'pc',
    quantity     INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    price        REAL    NOT NULL DEFAULT 0 CHECK (price >= 0),
    low_stock_at INTEGER NOT NULL DEFAULT 0 CHECK (low_stock_at >= 0),
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
  );
`);

const COLUMNS = `id, name, category, unit, quantity, price,
  low_stock_at AS lowStockAt, created_at AS createdAt, updated_at AS updatedAt`;

const q = {
  all: db.prepare(`SELECT ${COLUMNS} FROM items ORDER BY name COLLATE NOCASE, id`),
  one: db.prepare(`SELECT ${COLUMNS} FROM items WHERE id = ?`),
  count: db.prepare('SELECT COUNT(*) AS n FROM items'),
  insert: db.prepare(
    'INSERT INTO items (name, category, unit, quantity, price, low_stock_at) VALUES (?, ?, ?, ?, ?, ?)'
  ),
  update: db.prepare(
    `UPDATE items SET name = ?, category = ?, unit = ?, quantity = ?, price = ?, low_stock_at = ?,
       updated_at = datetime('now') WHERE id = ?`
  ),
  adjust: db.prepare(
    `UPDATE items SET quantity = MAX(0, quantity + ?), updated_at = datetime('now') WHERE id = ?`
  ),
  remove: db.prepare('DELETE FROM items WHERE id = ?'),
};

const SAMPLE_ITEMS = [
  ['Jasmine rice 5 kg', 'Pantry', 'bag', 14, 285, 5],
  ['Fresh milk 1 L', 'Dairy', 'carton', 3, 98, 6],
  ['Eggs, medium', 'Dairy', 'tray', 9, 240, 4],
  ['Bananas, lakatan', 'Produce', 'kg', 0, 95, 5],
  ['Canned tuna 155 g', 'Pantry', 'can', 42, 38, 12],
  ['Cooking oil 1 L', 'Pantry', 'bottle', 4, 112, 6],
  ['Bottled water 500 mL', 'Beverages', 'bottle', 60, 15, 24],
  ['Frozen chicken nuggets', 'Frozen', 'pack', 7, 189, 3],
];

// ---------- Validation ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function text(value, label, max, fallback) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) {
    if (fallback !== undefined) return fallback;
    throw new HttpError(400, `Enter a ${label}.`);
  }
  if (s.length > max) throw new HttpError(400, `Keep the ${label} under ${max} characters.`);
  return s;
}

function wholeNumber(value, label, fallback) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    throw new HttpError(400, `Enter a ${label}.`);
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 1_000_000_000) {
    throw new HttpError(400, `The ${label} must be a whole number, 0 or more.`);
  }
  return n;
}

function money(value, label, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000_000) {
    throw new HttpError(400, `The ${label} must be a number, 0 or more.`);
  }
  return Math.round(n * 100) / 100;
}

function parseItem(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Send the item as a JSON object.');
  }
  return [
    text(body.name, 'name', 100),
    text(body.category, 'category', 50),
    text(body.unit, 'unit', 20, 'pc'),
    wholeNumber(body.quantity, 'quantity', 0),
    money(body.price, 'price', 0),
    wholeNumber(body.lowStockAt, 'low stock level', 0),
  ];
}

// ---------- HTTP helpers ----------

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] || '');
    if (!type.toLowerCase().startsWith('application/json')) {
      req.resume();
      reject(new HttpError(415, 'Send the request body as JSON.'));
      return;
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return reject(new HttpError(413, 'That request is too large.'));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new HttpError(400, "That request isn't valid JSON."));
      }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, 'Bad request.');
  }
  if (rel === '/') rel = '/index.html';
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, 'Not found.');

  fs.readFile(file, (err, data) => {
    if (err) {
      sendJson(res, 404, { error: 'Not found.' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

// ---------- API ----------

function getItemOr404(id) {
  const item = q.one.get(id);
  if (!item) throw new HttpError(404, "That item doesn't exist anymore.");
  return item;
}

async function handleApi(req, res, pathname) {
  const { method } = req;

  if (pathname === '/api/items') {
    if (method === 'GET') return sendJson(res, 200, q.all.all());
    if (method === 'POST') {
      const fields = parseItem(await readJson(req));
      const { lastInsertRowid } = q.insert.run(...fields);
      return sendJson(res, 201, getItemOr404(Number(lastInsertRowid)));
    }
    throw new HttpError(405, 'Method not allowed.');
  }

  if (pathname === '/api/sample') {
    if (method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    await readJson(req);
    if (q.count.get().n > 0) {
      throw new HttpError(409, 'Sample items can only be loaded into an empty inventory.');
    }
    db.exec('BEGIN');
    try {
      for (const row of SAMPLE_ITEMS) q.insert.run(...row);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return sendJson(res, 201, q.all.all());
  }

  const match = pathname.match(/^\/api\/items\/(\d{1,15})(\/quantity)?$/);
  if (!match) throw new HttpError(404, 'Not found.');
  const id = Number(match[1]);
  const isQuantity = Boolean(match[2]);

  if (isQuantity) {
    if (method !== 'PATCH') throw new HttpError(405, 'Method not allowed.');
    const body = await readJson(req);
    const delta = Number(body && body.delta);
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1_000_000) {
      throw new HttpError(400, 'The quantity change must be a whole number.');
    }
    getItemOr404(id);
    q.adjust.run(delta, id);
    return sendJson(res, 200, getItemOr404(id));
  }

  if (method === 'GET') return sendJson(res, 200, getItemOr404(id));
  if (method === 'PUT') {
    const fields = parseItem(await readJson(req));
    getItemOr404(id);
    q.update.run(...fields, id);
    return sendJson(res, 200, getItemOr404(id));
  }
  if (method === 'DELETE') {
    getItemOr404(id);
    q.remove.run(id);
    return sendJson(res, 200, { ok: true });
  }
  throw new HttpError(405, 'Method not allowed.');
}

// ---------- Server ----------

const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, `http://${HOST}`);
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname);
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, pathname);
    } else {
      throw new HttpError(405, 'Method not allowed.');
    }
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (err instanceof HttpError) {
      sendJson(res, err.status, { error: err.message });
    } else {
      console.error(err);
      sendJson(res, 500, { error: 'Something went wrong on the server. Try again.' });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Grocery inventory is running at http://localhost:${PORT}`);
  console.log(`Database: ${DB_PATH}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
