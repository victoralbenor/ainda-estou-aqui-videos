import test from 'node:test';
import assert from 'node:assert/strict';
import { TokenVerifier } from 'livekit-server-sdk';
import { issueJoin, rateLimiter } from '../lib/join.js';
import { loadConfig } from '../lib/config.js';
import { createApp } from '../server.js';
const env = { APP_ORIGIN: 'http://localhost:3000', LIVEKIT_URL: 'ws://localhost:7880', LIVEKIT_INTERNAL_URL: 'http://localhost:7880', LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'development-only-secret-at-least-32-characters' };
const config = loadConfig(env);
const body = { roomId: 'abcdefghijklmnop', name: '\u0000 Maria \n' };
test('join JWT has valid signature, isolated identity, expiry and minimal source grants', async () => {
  const a = await issueJoin(config, body); const b = await issueJoin(config, body);
  assert.notEqual(a.identity, b.identity);
  const claims = await new TokenVerifier(config.key, config.secret).verify(a.token);
  assert.equal(claims.name, 'Maria'); assert.equal(claims.sub, a.identity);
  assert.ok(claims.exp - claims.nbf <= 601);
  assert.deepEqual(claims.video.canPublishSources, ['screen_share', 'screen_share_audio']);
  assert.equal(claims.video.room, body.roomId); assert.equal(claims.video.canPublishData, false);
  assert.equal(claims.video.roomAdmin, false); assert.equal(claims.video.roomRecord, false);
});
test('configuration fails closed', () => {
  assert.throws(() => loadConfig({}), /Missing/);
  assert.throws(() => loadConfig({ ...env, APP_ORIGIN: 'http://public.example' }), /HTTPS/);
  assert.throws(() => loadConfig({ ...env, LIVEKIT_API_SECRET: 'short' }), /32/);
});
test('limiter bounds cardinality and expires', () => {
  let now = 0; const allow = rateLimiter({ limit: 2, windowMs: 10, maxKeys: 1, now: () => now });
  assert.equal(allow('a'), true); assert.equal(allow('a'), true); assert.equal(allow('a'), false); assert.equal(allow('b'), false);
  now = 11; assert.equal(allow('b'), true);
});
test('HTTP contract rejects invalid requests and protects private paths', async t => {
  const server = createApp(config, { service: { listRooms: async () => [] } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const send = (path, init) => fetch(url + path, init);
  const post = (data, headers = {}) => send('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof data === 'string' ? data : JSON.stringify(data) });
  assert.equal((await send('/api/join')).status, 405);
  assert.equal((await post(body, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post(body, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(body, { 'Sec-Fetch-Site': 'same-site' })).status, 403);
  assert.equal((await post('{')).status, 400);
  assert.equal((await post({ ...body, roomId: 'bad' })).status, 400);
  assert.equal((await post('x'.repeat(4097))).status, 413);
  const response = await post(body); assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  for (const path of ['/config', '/.env', '/media/room-session.js', '/ws']) assert.equal((await send(path)).status, 404);
  assert.equal((await send('/health/live')).status, 200); assert.equal((await send('/health/ready')).status, 200);
});
