'use strict';

// Grocery inventory – local server.
// Serves the page from public/ and the JSON API from lib/api.js.
// On Vercel this file is not used: public/ is served as static files and
// api/index.js runs the same API as a function.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const db = require('./lib/db');
const { handleApi, sendJson } = require('./lib/api');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');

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
    return sendJson(res, 400, { error: 'Bad request.' });
  }
  if (rel === '/') rel = '/index.html';
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 404, { error: 'Not found.' });

  fs.readFile(file, (err, data) => {
    if (err) return sendJson(res, 404, { error: 'Not found.' });
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, `http://${HOST}`);
  if (pathname.startsWith('/api/')) {
    handleApi(req, res);
  } else if (req.method === 'GET' || req.method === 'HEAD') {
    serveStatic(req, res, pathname);
  } else {
    sendJson(res, 405, { error: 'Method not allowed.' });
  }
});

db.init()
  .then(() => {
    server.listen(PORT, HOST, () => {
      console.log(`Grocery inventory is running at http://localhost:${PORT}`);
      console.log(`Database: ${db.describeLocation()}`);
    });
  })
  .catch((err) => {
    console.error("Couldn't open the database:", err.message);
    process.exit(1);
  });

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
