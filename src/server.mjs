/* خادم مدار: واجهة React المبنية (public/) + /api/* + مسارات الصحة. عملية ويب واحدة بلا حالة محلية. */
import http from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname, sep } from 'node:path';
import { log } from './log.mjs';
import { createApi } from './api.mjs';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8' };
const SEC = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' };
const NOSTORE = { 'cache-control': 'no-store' };

export function createServer(cfg, db, content, publicDir = PUBLIC) {
  const handle = createApi({ cfg, db, content });
  let shuttingDown = false, inflight = 0;

  const send = (res, status, body, headers = {}) => { res.writeHead(status, { ...SEC, ...headers }); res.end(body); };
  const sendJson = (res, status, obj) => send(res, status, obj === null || obj === undefined ? '' : JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8', ...NOSTORE });

  function readBody(req, max = 200 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', c => { size += c.length; if (size > max) { reject(Object.assign(new Error('too large'), { code: 'E_BODY' })); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function fileStat(p) { try { const st = statSync(p); return st.isFile() ? st : null; } catch (e) { return null; } }

  function serveStatic(req, res, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed');
    let p;
    try { p = decodeURIComponent(pathname); } catch (e) { return send(res, 400, 'Bad Request'); }
    if (p.includes('\0')) return send(res, 400, 'Bad Request');
    let file = normalize(join(publicDir, p.endsWith('/') ? p + 'index.html' : p));
    if (file !== publicDir && !file.startsWith(publicDir + sep)) return send(res, 403, 'Forbidden');
    let st = fileStat(file);
    /* مسارات الواجهة (/screen و/admin و/screen.html و/admin.html) يوجّهها React داخل المتصفح */
    if (!st && (!extname(p) || p === '/screen.html' || p === '/admin.html')) { file = join(publicDir, 'index.html'); st = fileStat(file); }
    if (!st) return send(res, 404, 'Not Found');
    const ext = extname(file).toLowerCase();
    res.writeHead(200, { ...SEC, 'content-type': MIME[ext] || 'application/octet-stream', 'content-length': st.size, 'last-modified': st.mtime.toUTCString(),
      'cache-control': ext === '.html' ? 'no-store' : 'public, max-age=86400' });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }

  const clientIp = req => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';

  const server = http.createServer(async (req, res) => {
    const t0 = Date.now(); inflight++;
    res.on('close', () => { inflight--; });
    let pathname = '/';
    try {
      const url = new URL(req.url, 'http://localhost'); pathname = url.pathname;
      if (pathname === '/livez') return send(res, 200, 'ok', { 'content-type': 'text/plain', ...NOSTORE });
      if (pathname === '/readyz') {
        if (shuttingDown) return send(res, 503, 'shutting down', { 'content-type': 'text/plain', ...NOSTORE });
        try { await Promise.race([db.ping(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2000).unref())]); }
        catch (e) { return send(res, 503, 'database unavailable', { 'content-type': 'text/plain', ...NOSTORE }); }
        return send(res, 200, 'ok', { 'content-type': 'text/plain', ...NOSTORE });
      }
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        let body = null;
        if (req.method === 'POST' || req.method === 'PUT') { try { body = JSON.parse(await readBody(req)); } catch (e) { if (e.code === 'E_BODY') return sendJson(res, 413, { error: 'too large' }); body = null; } }
        const out = await handle({ method: req.method, path: pathname.replace(/^\/api/, '') || '/', query: Object.fromEntries(url.searchParams), body, pin: String(req.headers['x-admin-pin'] || ''), ip: clientIp(req) });
        if (out.csv !== undefined) return send(res, out.status, out.csv, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${out.filename}"`, ...NOSTORE });
        return sendJson(res, out.status, out.body);
      }
      return serveStatic(req, res, pathname);
    } catch (e) {
      log.error('request failed', { path: pathname, code: e.code || 'unknown', ...(cfg.debug ? { stack: String(e.stack) } : {}) });
      if (!res.headersSent) return sendJson(res, 500, { error: 'server' });
      res.destroy();
    } finally {
      if (pathname !== '/livez' && pathname !== '/readyz') log.info('request', { method: req.method, path: pathname, status: res.statusCode, ms: Date.now() - t0 });
    }
  });
  server.keepAliveTimeout = 65000; server.headersTimeout = 66000;

  /* إيقاف تدريجي: يفشل readyz، ثم يكمل الطلبات الجارية خلال مهلة، ثم يخرج */
  async function shutdown(signal) {
    if (shuttingDown) return; shuttingDown = true;
    log.info('shutdown started', { signal });
    const force = setTimeout(() => { log.warn('shutdown forced', { inflight }); process.exit(1); }, cfg.shutdownGraceMs); force.unref();
    server.close(async () => { try { await db.close(); } catch (e) { /* مغلق */ } log.info('shutdown complete'); clearTimeout(force); process.exit(0); });
    server.closeIdleConnections && server.closeIdleConnections();
  }
  return { server, shutdown, isShuttingDown: () => shuttingDown };
}
