// Test-only, read-only Linux host/process sampler. Stream output to an ignored run artifact.
import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
const pid = process.argv[2];
if (!pid || !/^\d+$/.test(pid)) { console.error('Usage: node tools/benchmark/host-sampler.js PID > server-resources.ndjson'); process.exit(1); }
let running = true;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { running = false; });
while (running) {
  const result = { utcTimestamp: new Date().toISOString(), monotonicTimestamp: performance.now(), pid, availability: {} };
  for (const [field, file] of Object.entries({ cpu: '/proc/stat', memory: '/proc/meminfo', network: '/proc/net/dev', processStat: `/proc/${pid}/stat`, processStatus: `/proc/${pid}/status`, pressure: '/proc/pressure/cpu' })) {
    try { result[field] = await readFile(file, 'utf8'); result.availability[field] = 'available'; }
    catch { result.availability[field] = 'unavailable'; }
  }
  result.gpu = 'unavailable; collect with vendor tooling if available';
  process.stdout.write(JSON.stringify(result) + '\n'); await setTimeout(2000);
}
