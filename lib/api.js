'use strict';

// The JSON API. Used by the local server (local-server.js) and by the Vercel
// function (api/index.js), so both behave the same.

const db = require('./db');

const MAX_BODY_BYTES = 64 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- Validation ----------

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

function parseJsonText(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw new HttpError(400, "That request isn't valid JSON.");
  }
}

function readStream(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) reject(new HttpError(413, 'That request is too large.'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

async function readJson(req) {
  const type = String(req.headers['content-type'] || '').toLowerCase();
  if (!type.startsWith('application/json')) {
    req.resume();
    throw new HttpError(415, 'Send the request body as JSON.');
  }
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) {
    req.resume();
    throw new HttpError(413, 'That request is too large.');
  }

  // Vercel reads the body before the function runs and exposes it as req.body.
  // The plain Node server leaves it as a stream.
  let parsed;
  try {
    parsed = req.body;
  } catch {
    throw new HttpError(400, "That request isn't valid JSON.");
  }
  if (parsed === undefined) return parseJsonText(await readStream(req));
  if (Buffer.isBuffer(parsed)) return parseJsonText(parsed.toString('utf8'));
  if (typeof parsed === 'string') return parseJsonText(parsed);
  return parsed;
}

// ---------- Routes ----------

function found(item) {
  if (!item) throw new HttpError(404, "That item doesn't exist anymore.");
  return item;
}

async function route(req, res, pathname) {
  const { method } = req;

  if (pathname === '/api/items') {
    if (method === 'GET') return sendJson(res, 200, await db.listItems());
    if (method === 'POST') {
      const fields = parseItem(await readJson(req));
      return sendJson(res, 201, await db.createItem(fields));
    }
    throw new HttpError(405, 'Method not allowed.');
  }

  if (pathname === '/api/sample') {
    if (method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    await readJson(req);
    if (!(await db.loadSampleItems())) {
      throw new HttpError(409, 'Sample items can only be loaded into an empty inventory.');
    }
    return sendJson(res, 201, await db.listItems());
  }

  const match = pathname.match(/^\/api\/items\/(\d{1,15})(\/quantity)?$/);
  if (!match) throw new HttpError(404, 'Not found.');
  const id = Number(match[1]);

  if (match[2]) {
    if (method !== 'PATCH') throw new HttpError(405, 'Method not allowed.');
    const body = await readJson(req);
    const delta = Number(body && body.delta);
    if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 1_000_000) {
      throw new HttpError(400, 'The quantity change must be a whole number.');
    }
    return sendJson(res, 200, found(await db.adjustQuantity(id, delta)));
  }

  if (method === 'GET') return sendJson(res, 200, found(await db.getItem(id)));
  if (method === 'PUT') {
    const fields = parseItem(await readJson(req));
    return sendJson(res, 200, found(await db.updateItem(id, fields)));
  }
  if (method === 'DELETE') {
    if (!(await db.deleteItem(id))) found(null);
    return sendJson(res, 200, { ok: true });
  }
  throw new HttpError(405, 'Method not allowed.');
}

// Handles one /api/* request and always sends a JSON response.
async function handleApi(req, res) {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    await route(req, res, pathname);
  } catch (err) {
    if (res.headersSent) {
      res.end();
    } else if (err instanceof HttpError) {
      sendJson(res, err.status, { error: err.message });
    } else if (err instanceof db.DatabaseNotConfiguredError) {
      console.error(err);
      sendJson(res, 503, { error: "The database isn't connected yet. Try again later." });
    } else {
      console.error(err);
      sendJson(res, 500, { error: 'Something went wrong on the server. Try again.' });
    }
  }
}

module.exports = { handleApi, sendJson };
