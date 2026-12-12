// Local JITRemote dev server: serves public/remotesession (at /remote and /remotesession/)
// and the signalling function with an in-memory store.
// Run with `node scripts/remote-session-dev.mjs`, then open http://127.0.0.1:8899/remote.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandler, iceServersFrom } from '../netlify/functions/remote-session.mjs';

const root = fileURLToPath(new URL('../public/', import.meta.url));
const port = Number(process.env.PORT || 8899);
const values = new Map();
let version = 0;
const store = {
  async setJSON(key, value, { onlyIfNew, onlyIfMatch } = {}) {
    const existing = values.get(key);
    if ((onlyIfNew && existing) || (onlyIfMatch && existing?.etag !== onlyIfMatch)) return { modified: false };
    const etag = `e${++version}`;
    values.set(key, { value: structuredClone(value), etag });
    return { modified: true, etag };
  },
  async get(key) { return structuredClone(values.get(key)?.value ?? null); },
  async getWithMetadata(key) {
    const entry = values.get(key);
    return entry ? { data: structuredClone(entry.value), etag: entry.etag, metadata: {} } : null;
  },
  async delete(key) { values.delete(key); },
};
const handle = createHandler(store, {
  getIceServers: iceServersFrom(process.env),
});
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const pageHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === '/api/remote-session') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(url, { method: req.method, headers: req.headers, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined });
    const response = await handle(request);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(await response.text());
    return;
  }
  if (url.pathname === '/remotesession') { res.writeHead(301, { Location: '/remotesession/' }); res.end(); return; }
  const mapped = url.pathname === '/remote' || url.pathname === '/remote/' ? '/remotesession/index.html' : url.pathname;
  const path = normalize(join(root, mapped.endsWith('/') ? `${mapped}index.html` : mapped));
  const allowed = path.startsWith(join(root, 'remotesession')) || path.startsWith(join(root, 'images'));
  if (!allowed) { res.writeHead(404); res.end('Not found'); return; }
  try {
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream', ...pageHeaders });
    res.end(body);
  } catch { res.writeHead(404); res.end('Not found'); }
}).listen(port, '127.0.0.1', () => console.log(`JITRemote at http://127.0.0.1:${port}/remote (public access, no key required)`));
