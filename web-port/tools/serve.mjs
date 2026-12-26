// Local server for the browser build: the page (web/dist), the game module (out/fifastreet.wasm) and
// the player's game folder, read-only, for the page's workers (web/src/host/fs.ts). Cross-origin
// isolated (COOP/COEP): shared memory needs it. http://localhost is a secure context, so WebGPU and
// SharedArrayBuffer work without HTTPS. Saves never come here: they stay in the player's browser.
//
//   node tools/serve.mjs --game <dir> [--wasm FILE] [--port 8080] [--host 127.0.0.1]
//
// GET /fs/game/<path> (looked up case-insensitively, as on the console):
//   ?op=stat   {type, size, mtimeMs, ino} or 404
//   ?op=list   [{name, type, size}]
//   (Range: bytes=a-b)   the bytes
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def; };
const game = arg('--game');
const port = Number(arg('--port', 8080)), host = arg('--host', '127.0.0.1');
if (!game || !fs.existsSync(path.join(game, 'default.xex'))) {
  console.error('serve: --game must be the extracted game folder (with default.xex)');
  process.exit(2);
}
const roots = { game: { dir: path.resolve(game) } };
const wasm = path.resolve(arg('--wasm', path.join(ROOT, 'out', 'fifastreet.wasm')));
const DIST = path.join(ROOT, 'web', 'dist');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.map': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

const isolation = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-cache' };

// A path under a root, each component matched case-insensitively when it doesn't exist as spelled.
function resolve(rootDir, rel) {
  let cur = rootDir;
  for (const part of rel.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return null;
    let next = path.join(cur, part);
    if (!fs.existsSync(next)) {
      try { const hit = fs.readdirSync(cur).find(n => n.toLowerCase() === part.toLowerCase()); if (hit) next = path.join(cur, hit); } catch {}
    }
    cur = next;
  }
  return cur.startsWith(rootDir) ? cur : null;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...isolation, ...headers });
  res.end(body);
}
const json = (res, value) => send(res, 200, JSON.stringify(value), { 'Content-Type': 'application/json' });

async function fileApi(req, res, url) {
  const [, , rootName, ...rest] = url.pathname.split('/');
  const root = Object.hasOwn(roots, rootName) ? roots[rootName] : null;
  if (!root) return send(res, 404, 'no such root');
  const rel = decodeURIComponent(rest.join('/'));
  const p = resolve(root.dir, rel);
  if (!p) return send(res, 400, 'bad path');
  const op = url.searchParams.get('op');
  const code = e => e?.code === 'ENOENT' ? 404 : e?.code === 'EEXIST' ? 409 : e?.code === 'ENOTEMPTY' ? 409 : e?.code === 'EISDIR' ? 409 : 500;
  try {
    if (req.method === 'GET' && op === 'stat') {
      const st = fs.statSync(p);
      return json(res, { type: st.isDirectory() ? 'dir' : 'file', size: st.size, mtimeMs: st.mtimeMs, ino: st.ino });
    }
    if (req.method === 'GET' && op === 'list') {
      return json(res, fs.readdirSync(p, { withFileTypes: true }).map(d => {
        let size = 0; try { size = d.isFile() ? fs.statSync(path.join(p, d.name)).size : 0; } catch {}
        return { name: d.name, type: d.isDirectory() ? 'dir' : 'file', size };
      }));
    }
    if (req.method === 'GET') {
      const st = fs.statSync(p);
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
      if (!m) {
        // a whole file (the page's download): streamed, never held in memory
        res.writeHead(200, { ...isolation, 'Content-Type': 'application/octet-stream', 'Content-Length': st.size });
        fs.createReadStream(p).pipe(res);
        return;
      }
      const start = m ? Number(m[1]) : 0, end = m && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
      if (start >= st.size) return send(res, 206, Buffer.alloc(0), { 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes */${st.size}` });
      const len = end - start + 1, buf = Buffer.alloc(len), fd = fs.openSync(p, 'r');
      try { fs.readSync(fd, buf, 0, len, start); } finally { fs.closeSync(fd); }
      return send(res, m ? 206 : 200, buf, { 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes ${start}-${end}/${st.size}` });
    }
    return send(res, 405, 'method');
  } catch (e) {
    return send(res, code(e), String(e?.code ?? e));
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/fs/')) return fileApi(req, res, url);
  let file;
  if (url.pathname === '/fifastreet.wasm') file = wasm;
  else {
    file = path.join(DIST, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname));
    if (!file.startsWith(DIST)) return send(res, 400, 'bad path');
  }
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found');
    send(res, 200, data, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  });
});
server.listen(port, host, () => {
  console.log(`serve: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}/  (game ${roots.game.dir}, module ${wasm})`);
});
