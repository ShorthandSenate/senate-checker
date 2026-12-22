const http = require('http');
const fs = require('fs');
const path = require('path');
const { ROOT_DIR, PUBLIC_DATA_DIR, CONFIG_DIR, sleep } = require('../scripts/utils');
const { verifyWordLive, syncOrstVerified } = require('../scripts/verify_orst');
const { syncAll } = require('../scripts/sync_all');

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const WATCH_PATH = path.join(CONFIG_DIR, 'watch_words.txt');
const PORT = parseInt(process.env.PORT || '3000', 10);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function searchKitwutLocal(query) {
  const filePath = path.join(PUBLIC_DATA_DIR, 'kitwut_terms.txt');
  if (!fs.existsSync(filePath)) return [];
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  return lines
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('=') && l.toLowerCase().includes(q))
    .slice(0, 5);
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = decodeURIComponent(urlObj.pathname);

  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, mode: 'local_api' });
    }

    if (req.method === 'POST' && pathname === '/api/check-words') {
      const { words } = await readBody(req);
      const list = Array.isArray(words)
        ? words.map((w) => String(w).trim()).filter(Boolean)
        : String(words || '')
            .split(/\r?\n|,/)
            .map((w) => w.trim())
            .filter(Boolean);

      const results = [];
      for (let i = 0; i < list.length; i++) {
        const w = list[i];
        const orst = await verifyWordLive(w);
        const kitwutMatches = searchKitwutLocal(orst.thai || orst.english || w);
        results.push({ ...orst, kitwut_matches: kitwutMatches });
        if (i < list.length - 1) await sleep(1000);
      }
      return sendJson(res, 200, { ok: true, results });
    }

    if (req.method === 'POST' && pathname === '/api/save-watch-words') {
      const { entries } = await readBody(req);
      if (!Array.isArray(entries) || entries.length === 0) {
        return sendJson(res, 400, { ok: false, error: 'No entries provided' });
      }
      const existing = fs.existsSync(WATCH_PATH) ? fs.readFileSync(WATCH_PATH, 'utf8') : '';
      const existingLines = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
      const toAppend = [];
      for (const e of entries) {
        const line = e.thai && e.english ? `${e.thai} | ${e.english}` : e.thai || e.english || e.query;
        if (line && !existingLines.has(line.trim())) {
          toAppend.push(line.trim());
          existingLines.add(line.trim());
        }
      }
      if (toAppend.length > 0) {
        const sep = existing.endsWith('\n') || !existing ? '' : '\n';
        fs.appendFileSync(WATCH_PATH, sep + toAppend.join('\n') + '\n', 'utf8');
      }
      const rebuild = await syncOrstVerified();
      return sendJson(res, 200, { ok: true, added: toAppend.length, rebuild });
    }

    if (req.method === 'POST' && pathname === '/api/sync') {
      const summary = await syncAll();
      return sendJson(res, 200, { ok: true, summary });
    }

    // Static file serving from public/
    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const safePath = path.normalize(path.join(PUBLIC_DIR, relPath));
    if (!safePath.startsWith(PUBLIC_DIR) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(safePath).pipe(res);
  } catch (err) {
    console.error('[server]', err);
    sendJson(res, 500, { ok: false, error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`\n🚀 Thai Senate Knowledge Hub Dashboard running at: http://localhost:${PORT}`);
  console.log('   กด Ctrl+C เพื่อปิดเซิร์ฟเวอร์\n');
});
