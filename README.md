# Grocery inventory

A simple local inventory app. Track items, quantities, prices and low-stock levels in a SQLite database.

## Run

Requires Node.js 22.13 or newer. There are no dependencies to install.

```bash
npm start
```

Then open http://localhost:3000.

## How it works

- `server.js` – HTTP server and JSON API, using Node's built-in `node:sqlite` module.
- `public/index.html` – the whole user interface in one page.
- `inventory.db` – the SQLite database, created on first run and not committed to git.

Set `PORT` or `DB_PATH` to change the port or the database location.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/items` | List all items |
| POST | `/api/items` | Add an item |
| PUT | `/api/items/:id` | Update an item |
| PATCH | `/api/items/:id/quantity` | Change quantity by `{ "delta": n }` |
| DELETE | `/api/items/:id` | Delete an item |
| POST | `/api/sample` | Load sample items into an empty inventory |
