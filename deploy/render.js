import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
const env = process.env;
for (const key of ['APP_DOMAIN', 'RTC_DOMAIN', 'TURN_DOMAIN']) {
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(env[key] || '') || env[key].endsWith('example.com')) throw new Error(`Set ${key} to a real DNS name`);
}
if (new Set([env.APP_DOMAIN, env.RTC_DOMAIN, env.TURN_DOMAIN]).size !== 3) throw new Error('Three distinct DNS names required');
if (isIP(env.PUBLIC_IP) !== 4 || env.PUBLIC_IP.startsWith('203.0.113.')) throw new Error('Set a reachable public IPv4 address');
for (const key of ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET']) if (!/^[A-Za-z0-9_-]{16,}$/.test(env[key] || '') || env[key].includes('replace') || key.endsWith('SECRET') && env[key].length < 32) throw new Error(`Set random ${key}`);
const directory = new URL('./generated/', import.meta.url); await mkdir(directory, { recursive: true, mode: 0o700 });
let livekit = await readFile(new URL('./livekit.yaml.template', import.meta.url), 'utf8');
for (const [name, value] of Object.entries({ PUBLIC_IP: env.PUBLIC_IP, TURN_DOMAIN: env.TURN_DOMAIN, API_KEY: env.LIVEKIT_API_KEY, API_SECRET: env.LIVEKIT_API_SECRET })) livekit = livekit.replaceAll(`__${name}__`, JSON.stringify(value));
const route = (host, port, turn = false) => ({ match: [{ tls: { sni: [host] } }], handle: [
  { handler: 'tls', ...(!turn ? { connection_policies: [{ alpn: ['http/1.1'] }] } : {}) },
  { handler: 'proxy', ...(turn ? { proxy_protocol: 'v2' } : {}), upstreams: [{ dial: [`127.0.0.1:${port}`] }] },
] });
const proxy = { logging: { logs: { default: { level: 'WARN' } } }, storage: { module: 'file_system', root: '/data' }, apps: {
  tls: { certificates: { automate: [env.APP_DOMAIN, env.RTC_DOMAIN, env.TURN_DOMAIN] } },
  layer4: { servers: { main: { listen: [':443'], routes: [route(env.TURN_DOMAIN, 5349, true), route(env.RTC_DOMAIN, 7880), route(env.APP_DOMAIN, 3000)] } } },
} };
const application = `HOST=127.0.0.1\nPORT=3000\nAPP_ORIGIN=https://${env.APP_DOMAIN}\nLIVEKIT_URL=wss://${env.RTC_DOMAIN}\nLIVEKIT_INTERNAL_URL=http://127.0.0.1:7880\nLIVEKIT_API_KEY=${env.LIVEKIT_API_KEY}\nLIVEKIT_API_SECRET=${env.LIVEKIT_API_SECRET}\n`;
for (const [name, content] of [['livekit.yaml', livekit], ['caddy.json', JSON.stringify(proxy, null, 2)], ['app.env', application]]) await writeFile(new URL(name, directory), content, { mode: 0o600 });
console.log('Rendered private files under deploy/generated. No deployment performed.');
