export const PROFILES = Object.freeze({
  balanced: { label: 'Equilibrado · 1080p30', width: 1920, height: 1080, fps: 30, hint: 'detail', degradation: 'balanced' },
  text: { label: 'Texto · 1080p15', width: 1920, height: 1080, fps: 15, hint: 'text', degradation: 'maintain-resolution' },
  motion: { label: 'Movimento · 720p60', width: 1280, height: 720, fps: 60, hint: 'motion', degradation: 'maintain-framerate' },
});
export function captureConstraints(key) {
  const p = PROFILES[key];
  return { width: { ideal: p.width, max: p.width }, height: { ideal: p.height, max: p.height }, frameRate: { ideal: p.fps, max: p.fps } };
}
export function publishOptions(key, codec = 'h264', adaptive = false) {
  const p = PROFILES[key];
  return { videoCodec: codec, backupCodec: false, simulcast: adaptive,
    screenShareEncoding: { maxBitrate: 4000000, maxFramerate: p.fps }, degradationPreference: p.degradation };
}
