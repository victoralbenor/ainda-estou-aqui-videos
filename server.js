import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const ROOM_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_PEERS = 8;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function iceConfig() {
  const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  const { TURN_URLS, TURN_USERNAME, TURN_CREDENTIAL } = process.env;
  if (TURN_URLS && TURN_USERNAME && TURN_CREDENTIAL) {
    iceServers.push({
      urls: TURN_URLS.split(',').map((s) => s.trim()).filter(Boolean),
      username: TURN_USERNAME,
      credential: TURN_CREDENTIAL,
    });
  }
  return { iceServers };
}

async function sendFile(res, file) {
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}

const server = http.createServer((req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400);
    return res.end('Bad request');
  }
  if (pathname === '/config') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(iceConfig()));
  }
  if (pathname === '/' || pathname.startsWith('/r/')) {
    return sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
  }
  const file = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  sendFile(res, file);
});

// rooms: Map<roomId, Map<peerId, ws>>
const rooms = new Map();
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 256 * 1024 });

const cleanName = (n) => String(n ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 32) || 'guest';

function broadcast(room, msg, exceptId) {
  const data = JSON.stringify(msg);
  for (const [id, peer] of room) {
    if (id !== exceptId && peer.readyState === 1) peer.send(data);
  }
}

wss.on('connection', (ws, req) => {
  const params = new URL(req.url, 'http://localhost').searchParams;
  const roomId = params.get('room') || '';
  if (!ROOM_RE.test(roomId)) return ws.close(4000, 'bad room');

  let room = rooms.get(roomId);
  if (!room) rooms.set(roomId, (room = new Map()));
  if (room.size >= MAX_PEERS) return ws.close(4001, 'room full');

  const id = randomBytes(6).toString('hex');
  ws.name = cleanName(params.get('name'));
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));

  const others = [...room].map(([pid, p]) => ({ id: pid, name: p.name }));
  room.set(id, ws);
  ws.send(JSON.stringify({ type: 'welcome', id, peers: others }));
  broadcast(room, { type: 'peer-joined', id, name: ws.name }, id);

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === 'name') {
      ws.name = cleanName(msg.name);
      broadcast(room, { type: 'name', id, name: ws.name }, id);
    } else if (msg.type === 'signal') {
      const target = room.get(msg.to);
      if (target && target !== ws && target.readyState === 1) {
        target.send(JSON.stringify({ type: 'signal', from: id, data: msg.data }));
      }
    }
  });

  ws.on('close', () => {
    if (room.get(id) === ws) room.delete(id);
    if (room.size === 0) rooms.delete(roomId);
    else broadcast(room, { type: 'peer-left', id });
  });
  ws.on('error', () => ws.terminate());
});

// Drop dead sockets; also keeps proxies (e.g. Render) from idling out connections.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

server.listen(PORT, () => console.log(`ainda-estou-aqui-videos listening on :${PORT}`));
