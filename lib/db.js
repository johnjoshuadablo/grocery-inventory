'use strict';

// Database access. One code path for both places the app runs:
//   - locally:   a SQLite file (inventory.db) in the project folder
//   - on Vercel: a hosted Turso database (SQLite-compatible), set by env vars
// Both go through the libSQL client, so the SQL is identical.

const path = require('node:path');

const SCHEMA = `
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
  )
`;

const COLUMNS = `id, name, category, unit, quantity, price,
  low_stock_at AS lowStockAt, created_at AS createdAt, updated_at AS updatedAt`;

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

class DatabaseNotConfiguredError extends Error {}

let client;
let location;

function getClient() {
  if (client) return client;

  const remoteUrl = process.env.TURSO_DATABASE_URL;
  if (remoteUrl) {
    // Plain HTTPS suits short-lived serverless functions better than a websocket.
    const { createClient } = require('@libsql/client/web');
    client = createClient({
      url: remoteUrl.replace(/^libsql:\/\//, 'https://'),
      authToken: process.env.TURSO_AUTH_TOKEN,
    });
    location = 'Turso (hosted)';
  } else if (process.env.VERCEL) {
    // Vercel has no permanent disk, so a local file would silently lose data.
    throw new DatabaseNotConfiguredError('TURSO_DATABASE_URL is not set.');
  } else {
    const { createClient } = require('@libsql/client');
    const file = process.env.DB_PATH || path.join(__dirname, '..', 'inventory.db');
    client = createClient({ url: 'file:' + file });
    location = file;
  }
  return client;
}

// Create the table once per process, and retry on the next request if it fails.
let ready = null;
function init() {
  if (!ready) {
    ready = Promise.resolve()
      .then(() => getClient().execute(SCHEMA))
      .catch((err) => {
        ready = null;
        throw err;
      });
  }
  return ready;
}

async function query(sql, args = []) {
  await init();
  const result = await getClient().execute({ sql, args });
  const rows = result.rows.map((row) => {
    const item = {};
    result.columns.forEach((column, i) => {
      item[column] = row[i];
    });
    return item;
  });
  return { rows, rowsAffected: result.rowsAffected };
}

async function listItems() {
  return (await query(`SELECT ${COLUMNS} FROM items ORDER BY name COLLATE NOCASE, id`)).rows;
}

async function getItem(id) {
  return (await query(`SELECT ${COLUMNS} FROM items WHERE id = ?`, [id])).rows[0] || null;
}

async function createItem(fields) {
  const sql = `INSERT INTO items (name, category, unit, quantity, price, low_stock_at)
    VALUES (?, ?, ?, ?, ?, ?) RETURNING ${COLUMNS}`;
  return (await query(sql, fields)).rows[0];
}

async function updateItem(id, fields) {
  const sql = `UPDATE items SET name = ?, category = ?, unit = ?, quantity = ?, price = ?,
    low_stock_at = ?, updated_at = datetime('now') WHERE id = ? RETURNING ${COLUMNS}`;
  return (await query(sql, [...fields, id])).rows[0] || null;
}

async function adjustQuantity(id, delta) {
  const sql = `UPDATE items SET quantity = MAX(0, quantity + ?), updated_at = datetime('now')
    WHERE id = ? RETURNING ${COLUMNS}`;
  return (await query(sql, [delta, id])).rows[0] || null;
}

async function deleteItem(id) {
  return (await query('DELETE FROM items WHERE id = ?', [id])).rowsAffected > 0;
}

// Inserts the samples only if the table is empty, in one statement, so two
// simultaneous requests can't both load them.
async function loadSampleItems() {
  const placeholders = SAMPLE_ITEMS.map(() => '(?, ?, ?, ?, ?, ?)').join(', ');
  const sql = `INSERT INTO items (name, category, unit, quantity, price, low_stock_at)
    SELECT * FROM (VALUES ${placeholders}) WHERE NOT EXISTS (SELECT 1 FROM items)`;
  return (await query(sql, SAMPLE_ITEMS.flat())).rowsAffected > 0;
}

function describeLocation() {
  getClient();
  return location;
}

function close() {
  if (client) client.close();
}

module.exports = {
  DatabaseNotConfiguredError,
  listItems,
  getItem,
  createItem,
  updateItem,
  adjustQuantity,
  deleteItem,
  loadSampleItems,
  describeLocation,
  init,
  close,
};
