import test from 'node:test';
import assert from 'node:assert/strict';
import { Capture } from '../public/media/capture.js';
import { publishOptions, captureConstraints } from '../public/media/quality.js';
function fixture() {
  const tracks = ['video', 'audio'].map(kind => Object.assign(new EventTarget(), { kind, readyState: 'live', stops: 0, stop() { this.stops++; this.readyState = 'ended'; } }));
  return { tracks, getTracks: () => tracks, getVideoTracks: () => tracks.filter(t => t.kind === 'video'), getAudioTracks: () => tracks.filter(t => t.kind === 'audio'), removeTrack: t => tracks.splice(tracks.indexOf(t), 1) };
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
test('duplicate start and stop during pending publish cannot resurrect sharing', async () => {
  const stream = fixture(); const gate = deferred(); let acquired = 0; let unpublished = 0;
  const capture = new Capture({ acquire: () => { acquired++; return Promise.resolve(stream); }, publish: () => gate.promise, unpublish: () => { unpublished++; } });
  const start = capture.start('balanced'); capture.start('balanced'); await Promise.resolve();
  const stop = capture.stop(); gate.resolve({ track: stream.tracks[0] }); await Promise.all([start, stop]);
  assert.equal(acquired, 1); assert.equal(unpublished, 1); assert.equal(capture.state, 'idle');
  assert.ok(stream.tracks.every(t => t.stops === 1)); await capture.stop(); assert.equal(unpublished, 1);
});
test('stopping while picker is pending releases eventual tracks', async () => {
  const gate = deferred(); const stream = fixture(); let count = 0;
  const capture = new Capture({ acquire: () => gate.promise, publish: () => { count++; }, unpublish: () => {} });
  capture.start('balanced'); const stopping = capture.stop(); gate.resolve(stream); await stopping;
  assert.equal(count, 0); assert.equal(capture.state, 'idle'); assert.ok(stream.tracks.every(t => t.stops === 1));
});
test('permission cancellation and failed video release resources', async () => {
  const cancel = new Capture({ acquire: async () => { throw Object.assign(new Error(), { name: 'NotAllowedError' }); } });
  await cancel.start('balanced'); assert.equal(cancel.state, 'idle');
  const stream = fixture(); const capture = new Capture({ acquire: async () => stream, publish: async () => { throw new Error('failed'); } });
  await capture.start('balanced'); assert.equal(capture.state, 'idle'); assert.ok(stream.tracks.every(t => t.stops === 1));
});
test('optional audio failure preserves video; browser ended cleans it', async () => {
  const stream = fixture(); const audio = stream.tracks[1]; let unpublished = 0;
  const capture = new Capture({ acquire: async () => stream, publish: async track => { if (track.kind === 'audio') throw new Error(); return { track }; }, unpublish: () => { unpublished++; } });
  await capture.start('text'); assert.equal(capture.state, 'sharing'); assert.equal(audio.stops, 1); assert.equal(stream.getVideoTracks()[0].stops, 0);
  stream.getVideoTracks()[0].dispatchEvent(new Event('ended')); await capture.stopping;
  assert.equal(capture.state, 'idle'); assert.equal(unpublished, 1);
});
test('profiles use bounded explicit screen encoding', () => {
  assert.equal(captureConstraints('balanced').frameRate.max, 30);
  assert.equal(publishOptions('motion').screenShareEncoding.maxBitrate, 4000000);
  assert.equal(publishOptions('text').degradationPreference, 'maintain-resolution');
  assert.equal(publishOptions('balanced').simulcast, false);
});
