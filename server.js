import http from 'node:http';
import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoomServiceClient } from 'livekit-server-sdk';
import { loadConfig } from './lib/config.js';
import { ApiError, issueJoin, readBody, rateLimiter } from './lib/join.js';
const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
export function createApp(config, { service, limiter = rateLimiter(), publicDir = PUBLIC_DIR } = {}) {
  service ||= new RoomServiceClient(config.internal, config.key, config.secret, { requestTimeout: 3 });
  let cached = { until: 0, ok: false }; let pending;
  async function ready() {
    if (Date.now() < cached.until) return cached.ok;
    pending ||= (async () => {
      try {
        await access(path.join(publicDir, 'assets/app.js'));
        await service.listRooms(); // SDK requestTimeout bounds this check to three seconds.
        cached = { ok: true, until: Date.now() + 5000 };
      } catch { cached = { ok: false, until: Date.now() + 5000 }; }
      return cached.ok;
    })().finally(() => { pending = null; });
    return pending;
  }
  return http.createServer(async (req, res) => {
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    try {
      const pathname = decodeURIComponent(new URL(req.url, config.origin).pathname);
      if (pathname === '/health/live') return json(200, { live: true });
      if (pathname === '/health/ready') { const ok = await ready(); return json(ok ? 200 : 503, { ready: ok, scope: 'service-api-only' }); }
      if (pathname === '/api/join') {
        if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); throw new ApiError(405, 'method_not_allowed'); }
        if ((req.headers.origin && req.headers.origin !== config.origin) || (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site']))) throw new ApiError(403, 'origin_rejected');
        // Deliberately use socket address; do not trust spoofable forwarded headers.
        if (!limiter(req.socket.remoteAddress)) { res.setHeader('Retry-After', '60'); throw new ApiError(429, 'rate_limited'); }
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new ApiError(415, 'json_required');
        return json(200, await issueJoin(config, await readBody(req)));
      }
      if (!['GET', 'HEAD'].includes(req.method)) throw new ApiError(405, 'method_not_allowed');
      const asset = pathname === '/' || /^\/r\/[A-Za-z0-9_-]{16,64}\/?$/.test(pathname) ? 'index.html' : pathname.slice(1);
      // Serve only built public assets, never SDK source, configuration or dotfiles.
      if (!['index.html', 'style.css', 'assets/app.js', 'assets/app.js.map'].includes(asset)) throw new ApiError(404, 'not_found');
      const data = await readFile(path.join(publicDir, asset)).catch(() => { throw new ApiError(404, 'not_found'); });
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(asset)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch (error) { json(error.status || (error instanceof URIError ? 400 : 503), { error: { code: error.code || 'service_unavailable' } }); }
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const config = loadConfig();
    await access(path.join(PUBLIC_DIR, 'assets/app.js'));
    const server = createApp(config);
    server.listen(config.port, config.host, () => console.log(`Application listening on ${config.host}:${config.port}`));
    for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(1), 10000).unref(); });
  } catch (error) { console.error(`Startup failed: ${error.code === 'ENOENT' ? 'run npm run build first' : error.message}`); process.exitCode = 1; }
}
