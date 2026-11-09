export function loadConfig(env = process.env) {
  const required = ['APP_ORIGIN', 'LIVEKIT_URL', 'LIVEKIT_INTERNAL_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET'];
  for (const key of required) if (!env[key]) throw new Error(`Missing ${key}`);
  const origin = new URL(env.APP_ORIGIN);
  const url = new URL(env.LIVEKIT_URL);
  const internal = new URL(env.LIVEKIT_INTERNAL_URL);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== env.APP_ORIGIN ||
      !['ws:', 'wss:'].includes(url.protocol) || !['http:', 'https:'].includes(internal.protocol) ||
      [origin, url, internal].some(u => u.username || u.password || u.search || u.hash)) throw new Error('Invalid service URLs');
  if ((origin.protocol !== 'https:' || url.protocol !== 'wss:') && !['localhost', '127.0.0.1'].includes(origin.hostname)) throw new Error('Public origins require HTTPS/WSS');
  if (env.LIVEKIT_API_SECRET.length < 32) throw new Error('LIVEKIT_API_SECRET must contain at least 32 characters');
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT');
  return { origin: origin.origin, url: url.href, internal: internal.href, key: env.LIVEKIT_API_KEY,
    secret: env.LIVEKIT_API_SECRET, port, host: env.HOST || '127.0.0.1' };
}
