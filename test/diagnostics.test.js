import test from 'node:test';
import assert from 'node:assert/strict';
import { Diagnostics } from '../public/media/diagnostics.js';
test('stats use elapsed deltas, detect resets, bound memory and redact addresses', async () => {
  let bytes = 100, timestamp = 1000;
  const publication = { trackSid: 'publication', track: { mediaStreamTrack: { readyState: 'live' }, getRTCStatsReport: async () => new Map([['r', { id: 'r', type: 'inbound-rtp', bytesReceived: bytes, timestamp, address: 'secret', token: 'secret' }]]) } };
  const stats = new Diagnostics({ publications: () => [{ publication, alias: 'p1', direction: 'inbound' }], limit: 2 });
  await stats.poll(); bytes = 300; timestamp = 2000; await stats.poll(); assert.equal(stats.samples.at(-1).bitrate, 1600);
  bytes = 1; timestamp = 3000; await stats.poll(); assert.equal(stats.samples.length, 2); assert.equal(stats.samples.at(-1).bitrate, 'unavailable'); assert.ok(!JSON.stringify(stats.samples).includes('secret'));
});
test('asynchronous polls never overlap', async () => {
  let finish; let calls = 0;
  const publication = { trackSid: 'sid', track: { mediaStreamTrack: { readyState: 'live' }, getRTCStatsReport: () => { calls++; return new Promise(r => { finish = r; }); } } };
  const stats = new Diagnostics({ publications: () => [{ publication, direction: 'inbound' }] });
  const first = stats.poll(); await stats.poll(); assert.equal(calls, 1); finish(); await first;
});
