import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomServiceClient } from 'livekit-server-sdk';
import { randomUUID } from 'node:crypto';
test('real SFU room API accepts explicit ten-person room configuration', async () => {
  const api = new RoomServiceClient(process.env.LIVEKIT_INTERNAL_URL || 'http://127.0.0.1:7880', process.env.LIVEKIT_API_KEY || 'devkey', process.env.LIVEKIT_API_SECRET || 'development-only-secret-at-least-32-characters', { requestTimeout: 3 });
  const name = 'integration-' + randomUUID();
  try { const room = await api.createRoom({ name, maxParticipants: 10 }); assert.equal(room.maxParticipants, 10); assert.ok((await api.listRooms([name])).some(r => r.name === name)); }
  finally { await api.deleteRoom(name); }
});
