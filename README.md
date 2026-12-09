# Grocery inventory

A simple inventory app. Track items, quantities, prices and low-stock levels in a SQLite database – a local file on your computer, or a hosted [Turso](https://turso.tech) database when deployed to Vercel.

## Run locally

Requires Node.js 22.

```bash
npm install
npm start
```

Then open http://localhost:3000. Data is saved to `inventory.db` in the project folder.

Set `PORT` or `DB_PATH` to change the port or the database file.

## Deploy to Vercel

Vercel has no permanent disk, so the deployed app stores its data in Turso instead of a local file. It needs two environment variables, which the Turso integration from the Vercel Marketplace sets for you:

- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN`

The deployed app has no login. Anyone with the link can view and change the inventory.

## How it works

- `public/index.html` – the whole user interface in one page.
- `lib/api.js` – the JSON API: routes and input validation.
- `lib/db.js` – database access through the libSQL client (local file or Turso).
- `local-server.js` – local server: serves `public/` and the API.
- `api/index.js` – Vercel function that runs the same API; `vercel.json` routes `/api/*` to it.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/items` | List all items |
| POST | `/api/items` | Add an item |
| PUT | `/api/items/:id` | Update an item |
| PATCH | `/api/items/:id/quantity` | Change quantity by `{ "delta": n }` |
| DELETE | `/api/items/:id` | Delete an item |
| POST | `/api/sample` | Load sample items into an empty inventory |
