import { randomUUID } from 'node:crypto';
import { AccessToken, TrackSource } from 'livekit-server-sdk';
import { cleanName } from '../public/media/names.js';
export const ROOM_RE = /^[A-Za-z0-9_-]{16,64}$/;
export class ApiError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
export async function issueJoin(config, body) {
  if (!body || typeof body !== 'object' || (typeof body.roomId !== 'string' || !ROOM_RE.test(body.roomId)) || typeof body.name !== 'string' || body.name.length > 256) throw new ApiError(400, 'invalid_input');
  const identity = randomUUID();
  const token = new AccessToken(config.key, config.secret, { identity, name: cleanName(body.name), ttl: '10m' });
  token.addGrant({ roomJoin: true, room: body.roomId, canSubscribe: true, canPublish: true,
    canPublishSources: [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO],
    canPublishData: false, canUpdateOwnMetadata: true, roomAdmin: false, roomRecord: false });
  return { url: config.url, token: await token.toJwt(), identity, roomName: body.roomId };
}
export function rateLimiter({ limit = 30, windowMs = 60000, maxKeys = 4096, now = Date.now } = {}) {
  const clients = new Map();
  return key => {
    const time = now();
    for (const [k, entry] of clients) if (entry.until <= time) clients.delete(k);
    let entry = clients.get(key);
    if (!entry) {
      if (clients.size >= maxKeys) return false;
      clients.set(key, entry = { count: 0, until: time + windowMs });
    }
    return ++entry.count <= limit;
  };
}
export async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) throw new ApiError(413, 'body_too_large');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw new ApiError(400, 'invalid_json'); }
}
