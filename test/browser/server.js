import http from 'node:http';
import { build } from 'esbuild';
import { createApp } from '../../server.js';
import { loadConfig } from '../../lib/config.js';
const result = await build({ stdin: { contents: "import * as sdk from 'livekit-client';window.testSDK=sdk;", resolveDir: process.cwd() }, bundle: true, write: false, format: 'iife' });
const config = loadConfig({ ...process.env, APP_ORIGIN: 'http://127.0.0.1:3100', PORT: '3100', HOST: '127.0.0.1', LIVEKIT_URL: process.env.LIVEKIT_URL || 'ws://127.0.0.1:7880', LIVEKIT_INTERNAL_URL: process.env.LIVEKIT_INTERNAL_URL || 'http://127.0.0.1:7880', LIVEKIT_API_KEY: process.env.LIVEKIT_API_KEY || 'devkey', LIVEKIT_API_SECRET: process.env.LIVEKIT_API_SECRET || 'development-only-secret-at-least-32-characters' });
const app = createApp(config, { limiter: () => true });
const server = http.createServer((req, res) => {
  if (req.url === '/test/sdk.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(result.outputFiles[0].contents); }
  if (req.url === '/test/fixture') { res.setHeader('Content-Type', 'text/html'); return res.end('<script src="/test/sdk.js"></script>'); }
  app.emit('request', req, res);
});
server.listen(config.port, config.host);
