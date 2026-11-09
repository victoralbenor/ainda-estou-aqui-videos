import { test, expect } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
const key = process.env.LIVEKIT_API_KEY || 'devkey';
const secret = process.env.LIVEKIT_API_SECRET || 'development-only-secret-at-least-32-characters';
const api = new RoomServiceClient(process.env.LIVEKIT_INTERNAL_URL || 'http://127.0.0.1:7880', key, secret);
const url = process.env.LIVEKIT_URL || 'ws://127.0.0.1:7880';
const roomId = () => randomBytes(16).toString('hex');
async function join(page, room, name) {
  await page.goto('/r/' + room); await page.locator('#who-name').fill(name); await page.locator('#who button').click();
  await expect(page.locator('#status')).toHaveText('Conectado', { timeout: 30000 });
}
async function installCapture(page) {
  await page.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas'); canvas.width = 1920; canvas.height = 1080;
      const ctx = canvas.getContext('2d'); let frame = 0;
      const timer = setInterval(() => { ctx.fillStyle = frame++ % 2 ? '#abcdef' : '#123456'; ctx.fillRect(0, 0, 1920, 1080); ctx.fillStyle = 'white'; ctx.font = '80px monospace'; ctx.fillText(String(frame), 100, 100); }, 33);
      const stream = canvas.captureStream(30); stream.getVideoTracks()[0].addEventListener('ended', () => clearInterval(timer));
      const audio = new AudioContext(); const oscillator = audio.createOscillator(); const destination = audio.createMediaStreamDestination(); oscillator.connect(destination); oscillator.start(); stream.addTrack(destination.stream.getAudioTracks()[0]);
      return stream;
    };
  });
}
test('application sends moving video and audio through SFU, supports late join and cleanup', async ({ browser }) => {
  const room = roomId(); const context = await browser.newContext(); const publisher = await context.newPage();
  // Test-only substitution at browser boundary; production has no synthetic capture path.
  await installCapture(publisher);
  await join(publisher, room, 'Fonte'); await publisher.locator('#share').click();
  await expect(publisher.locator('#share')).toHaveClass(/live/);
  const viewer = await context.newPage(); await installCapture(viewer); await join(viewer, room, 'Espectador');
  const video = viewer.locator('.tile video'); await expect(video).toHaveCount(1);
  await expect.poll(() => video.evaluate(v => v.videoWidth)).toBe(1920);
  await expect.poll(() => video.evaluate(v => v.getVideoPlaybackQuality().totalVideoFrames)).toBeGreaterThan(20);
  await expect(viewer.locator('audio')).toHaveCount(1);
  await publisher.locator('#name').fill('Novo nome'); await publisher.locator('#name').dispatchEvent('change');
  await expect(viewer.locator('.tile .label')).toHaveText('Novo nome');
  await publisher.locator('#share').click(); await expect(viewer.locator('.tile')).toHaveCount(0); await expect(viewer.locator('audio')).toHaveCount(0);
  const third = await context.newPage(); await installCapture(third); await join(third, room, 'Terceiro');
  await Promise.all([publisher, viewer, third].map(p => p.locator('#share').click()));
  for (const p of [publisher, viewer, third]) { await expect(p.locator('.tile')).toHaveCount(3); await expect(p.locator('audio')).toHaveCount(2); }
  for (const layout of ['spotlight', 'focus', 'row', 'grid']) {
    await viewer.locator(`[data-layout="${layout}"]`).click(); await expect(viewer.locator('#grid')).toHaveClass(new RegExp('layout-' + layout));
    await expect(viewer.locator('.tile')).toHaveCount(3);
  }
  await viewer.locator('.tile:not(:has(.label:text-is("Espectador (você)")))').first().locator('.bar button').first().click();
  await context.close(); await api.deleteRoom(room);
});
test('server enforces room/source/expiry access and concurrent capacity with slot reuse', async ({ page }) => {
  await page.goto('/test/fixture');
  const room = roomId();
  const tokens = await Promise.all(Array.from({ length: 11 }, async (_, i) => {
    const token = new AccessToken(key, secret, { identity: `client-${i}`, ttl: '10m' }); token.addGrant({ roomJoin: true, room, canPublish: true, canPublishSources: [3, 4], canSubscribe: true }); return token.toJwt();
  }));
  const results = await page.evaluate(async ({ tokens, url }) => {
    window.rooms = [];
    return Promise.all(tokens.map(async token => { const r = new testSDK.Room(); window.rooms.push(r); try { await r.connect(url, token); return true; } catch { return false; } }));
  }, { tokens, url });
  expect(results.filter(Boolean)).toHaveLength(10);
  const admitted = await api.listParticipants(room); expect(admitted).toHaveLength(10);
  await page.evaluate(async () => { const live = window.rooms.find(r => r.state === 'connected'); await live.disconnect(); });
  await expect.poll(async () => (await api.listParticipants(room)).length).toBe(9);
  const retryToken = new AccessToken(key, secret, { identity: 'replacement', ttl: '10m' }); retryToken.addGrant({ roomJoin: true, room });
  expect(await page.evaluate(async ({ url, token }) => { const r = new testSDK.Room(); window.rooms.push(r); try { await r.connect(url, token); return true; } catch { return false; } }, { url, token: await retryToken.toJwt() })).toBe(true);
  await page.evaluate(async () => Promise.all(window.rooms.map(r => r.disconnect()))); await api.deleteRoom(room);
});
test('room-scoped tokens cannot select another room; expired admission and camera source are rejected', async ({ page }) => {
  await page.goto('/test/fixture'); const room = roomId(); const other = roomId();
  const scoped = new AccessToken(key, secret, { identity: 'scoped', ttl: '10m' }); scoped.addGrant({ roomJoin: true, room, canPublish: true, canPublishSources: [3, 4] });
  await page.evaluate(async ({ url, token, other }) => { window.scoped = new testSDK.Room(); await window.scoped.connect(url + '?room=' + other, token); }, { url, token: await scoped.toJwt(), other });
  expect(await api.listParticipants(room)).toHaveLength(1); expect(await api.listRooms([other])).toHaveLength(0);
  const denied = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); const track = canvas.captureStream(5).getVideoTracks()[0];
    try { await window.scoped.localParticipant.publishTrack(track, { source: testSDK.Track.Source.Camera }); return false; }
    catch { return true; } finally { track.stop(); }
  }); expect(denied).toBe(true);
  await page.evaluate(() => window.scoped.disconnect()); await api.deleteRoom(room);
  const expired = new AccessToken(key, secret, { identity: 'expired', ttl: -120 }); expired.addGrant({ roomJoin: true, room });
  expect(await page.evaluate(async ({ url, token }) => { const r = new testSDK.Room(); try { await r.connect(url, token); return false; } catch { return true; } finally { await r.disconnect(); } }, { url, token: await expired.toJwt() })).toBe(true);
});
