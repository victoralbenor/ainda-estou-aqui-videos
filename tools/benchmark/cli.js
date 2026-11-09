import { readFile, writeFile, mkdir, open, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { chromium } from 'playwright';
const scenarios = JSON.parse(await readFile(new URL('./scenarios/scenarios.json', import.meta.url)));
const [command, ...args] = process.argv.slice(2);
function option(key, fallback) { const index = args.indexOf('--' + key); return index < 0 ? fallback : args[index + 1]; }
function check(value, message) { if (!value) throw new Error(message); }
const directory = option('dir');
async function manifest() {
  check(directory, 'Supply --dir benchmark-results/<run-id>');
  const m = JSON.parse(await readFile(path.join(directory, 'manifest.json')));
  check(m.schemaVersion === 1 && scenarios.some(s => s.id === m.scenario.id) && Array.isArray(m.participants) && m.participants.length > 0, 'Invalid manifest schema');
  check(new Set(m.participants.map(p => p.alias)).size === m.participants.length && m.participants.every(p => /^p\d+$/.test(p.alias)), 'Invalid/duplicate aliases');
  return m;
}
async function* rows(file) {
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) if (line) yield JSON.parse(line);
}
async function prepare() {
  const scenario = scenarios.find(s => s.id === option('scenario'));
  check(directory && scenario, 'Supply --scenario B01..B09 and --dir');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const m = { schemaVersion: 1, runId: path.basename(path.resolve(directory)), scenario, createdAt: new Date().toISOString(), seed: 42,
    measurementStartUtc: null, baselineRelease: 'fe28be6b9fa30f60b8cc3bcb3da6b8fa5df0b512', architecture: 'sfu-single-representation', comparison: null,
    transferBudgetGB: null, fixture: 'test/fixtures/screenshare/index.html', conditions: Object.fromEntries(scenario.conditions.map(c => [c, { verified: false, evidence: null }])),
    participants: Array.from({ length: scenario.participants }, (_, i) => ({ alias: `p${i + 1}`, physicalDevice: null, browser: null, os: null, cpu: null, gpu: null, network: null, profile: 'balanced', workload: i < 4 ? 'game' : i < 8 ? 'motion' : 'text', offsetMs: i * 137, publishes: i < scenario.publishers })),
    serverInventory: null, resourceEvidence: null, latencyEvidence: null, visualEvidence: null, audioEvidence: null,
  };
  await writeFile(path.join(directory, 'manifest.json'), JSON.stringify(m, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(`Prepared ${scenario.id}. Complete inventory, budget, evidence and a common measurementStartUtc before running.`);
}
async function run() {
  const m = await manifest(); const alias = option('alias');
  check(m.participants.some(p => p.alias === alias), 'Supply --alias p1..pN from manifest');
  check(!m.scenario.blockedBy || m.validatedBaselineEvidence && m.architecture === 'sfu-adaptive-candidate', m.scenario.blockedBy);
  check(m.measurementStartUtc && Number.isFinite(Date.parse(m.measurementStartUtc)), 'Set common measurementStartUtc after all clients are ready');
  check(process.env.BENCHMARK_ROOM_URL, 'Set BENCHMARK_ROOM_URL privately; capability URLs are never persisted');
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ acceptDownloads: true }); const page = await context.newPage();
  const metrics = await open(path.join(directory, `${alias}.ndjson`), 'wx', 0o600);
  const events = await open(path.join(directory, `${alias}-events.ndjson`), 'wx', 0o600);
  const seen = new Map();
  const event = (type, extra = {}) => events.write(JSON.stringify({ utcTimestamp: new Date().toISOString(), type, ...extra }) + '\n');
  try {
    await page.goto(process.env.BENCHMARK_ROOM_URL);
    console.log('Use the normal name dialog and screen picker. Collector starts when connected; keep this process running.');
    await page.waitForFunction(() => document.getElementById('status')?.textContent === 'Conectado', null, { timeout: 300000 });
    await event('connected', { browser: await browser.version() });
    const start = Date.parse(m.measurementStartUtc), end = start + m.scenario.measurementSeconds * 1000;
    check(end > Date.now(), 'Measured interval has already ended');
    let previousPoll = Date.now();
    while (Date.now() < end && !page.isClosed()) {
      try {
        const downloadPromise = page.waitForEvent('download', { timeout: 10000 });
        await page.locator('#diagnostics').click(); const download = await downloadPromise;
        const content = JSON.parse(await readFile(await download.path(), 'utf8')); await download.delete();
        let added = 0;
        for (const sample of content.samples || []) {
          const key = `${sample.publicationId}:${sample.encodingId}`;
          if (sample.monotonicTimestamp <= (seen.get(key) ?? -1)) continue;
          seen.set(key, sample.monotonicTimestamp); added++;
          const utc = Date.parse(sample.utcTimestamp);
          await metrics.write(JSON.stringify({ ...sample, runId: m.runId, scenarioId: m.scenario.id, deviceAlias: alias, phase: utc < start ? 'warmup' : utc < end ? 'measurement' : 'after' }) + '\n');
        }
        if (!added) await event('missing-samples');
        if (Date.now() - previousPoll > 10000) await event('collector-gap', { durationMs: Date.now() - previousPoll });
        previousPoll = Date.now(); await metrics.sync();
      } catch { await event('collector-error'); }
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
    await event('collector-ended', { expectedEnd: new Date(end).toISOString() });
  } finally { await metrics.close(); await events.close(); await context.close(); await browser.close(); }
}
async function report() {
  const m = await manifest(); const files = (await readdir(directory)).filter(f => /^p\d+\.ndjson$/.test(f));
  const source = new Map();
  for (const file of files) for await (const row of rows(path.join(directory, file))) if (row.direction === 'outbound' && (row.codec?.startsWith('video/') || row.metrics?.kind === 'video')) source.set(row.publicationId, row.deviceAlias);
  const matrix = [];
  for (const viewer of m.participants) for (const publisher of m.participants.filter(p => p.publishes && p.alias !== viewer.alias)) matrix.push({ source: publisher.alias, viewer: viewer.alias, seconds: new Set(), windows: new Map(), samples: 0, fullQuality: 0, freezesMax: null, dimensions: {}, lastFrames: null, stalls: 0, bytes: 0, unavailable: 0, lastUtc: null, maxGapSeconds: 0 });
  const pairs = new Map(matrix.map(p => [`${p.source}:${p.viewer}`, p]));
  for (const file of files) for await (const row of rows(path.join(directory, file))) {
    if (row.phase !== 'measurement' || row.direction !== 'inbound') continue;
    const pair = pairs.get(`${source.get(row.publicationId)}:${row.deviceAlias}`); if (!pair) continue;
    const time = Date.parse(row.utcTimestamp), start = Date.parse(m.measurementStartUtc);
    if (!Number.isFinite(time) || time < start || time >= start + m.scenario.measurementSeconds * 1000) continue;
    pair.seconds.add(Math.floor((time - start) / 1000)); pair.samples++;
    const windowId = Math.floor((time - start) / 5000);
    let window = pair.windows.get(windowId);
    if (!window) pair.windows.set(windowId, window = { seconds: new Set(), samples: 0, fpsTotal: 0, fpsAvailable: 0, resolutionCorrect: true });
    window.seconds.add(Math.floor((time - start) / 1000)); window.samples++;
    const profile = m.participants.find(p => p.alias === pair.source)?.profile || 'balanced';
    const target = profile === 'motion' ? { width: 1280, height: 720, fps: 50 } : { width: 1920, height: 1080, fps: profile === 'text' ? 12 : 25 };
    if (Number.isFinite(row.metrics?.framesPerSecond)) { window.fpsTotal += row.metrics.framesPerSecond; window.fpsAvailable++; }
    window.resolutionCorrect &&= row.metrics?.frameWidth === target.width && row.metrics?.frameHeight === target.height;
    window.targetFps = target.fps;
    const stats = row.metrics || {}, size = `${stats.frameWidth}x${stats.frameHeight}`; pair.dimensions[size] = (pair.dimensions[size] || 0) + 1;
    if (stats.frameWidth === 1920 && stats.frameHeight === 1080 && stats.framesPerSecond >= 25) pair.fullQuality++;
    if (Number.isFinite(row.mediaBytesDelta)) pair.bytes += row.mediaBytesDelta; else pair.unavailable++;
    if (pair.lastUtc !== null) pair.maxGapSeconds = Math.max(pair.maxGapSeconds, (time - pair.lastUtc) / 1000);
    pair.lastUtc = time;
    if (Number.isFinite(stats.freezeCount)) pair.freezesMax = Math.max(pair.freezesMax || 0, stats.freezeCount);
    if (Number.isFinite(row.renderedFrameCounter)) { if (row.renderedFrameCounter === pair.lastFrames) pair.stalls++; pair.lastFrames = row.renderedFrameCounter; }
  }
  const missing = m.participants.filter(p => !files.includes(`${p.alias}.ndjson`)).map(p => p.alias);
  const incomplete = [!m.measurementStartUtc && 'measurementStartUtc', missing.length && `missing devices: ${missing.join(', ')}`, !m.serverInventory && 'server inventory', !m.resourceEvidence && 'endpoint/server resource evidence', !m.latencyEvidence && 'calibrated latency', !m.visualEvidence && 'visual quality', !m.audioEvidence && 'audio evidence', ...Object.entries(m.conditions).filter(([, c]) => !c.verified || !c.evidence).map(([k]) => k)].filter(Boolean);
  const results = matrix.map(p => { const coverage = p.seconds.size / m.scenario.measurementSeconds; const { seconds, windows, lastFrames, lastUtc, ...rest } = p; const validWindows = [...windows.values()].filter(w => w.seconds.size === 5 && w.fpsAvailable === w.samples); const passingWindows = validWindows.filter(w => w.resolutionCorrect && w.fpsTotal / w.fpsAvailable >= w.targetFps); return { ...rest, validFiveSecondWindows: validWindows.length, expectedFiveSecondWindows: Math.floor(m.scenario.measurementSeconds / 5), qualityFiveSecondFraction: validWindows.length ? passingWindows.length / validWindows.length : null, telemetryCoverage: coverage, measuredResolutionFpsFraction: p.samples ? p.fullQuality / p.samples : null, status: !p.samples ? 'NOT RUN' : coverage < .99 || p.maxGapSeconds > 5 ? 'INCONCLUSIVE' : 'REVIEW', note: 'Browser sample windows; source-motion, latency, visual and resource evidence still require review' }; });
  const output = { schemaVersion: 1, runId: m.runId, scenarioId: m.scenario.id, status: !files.length ? 'NOT RUN' : 'INCONCLUSIVE', incomplete, paths: results, note: 'No automatic quality/capacity PASS; counters and manifest claims require independent evidence review.' };
  await writeFile(path.join(directory, 'summary.json'), JSON.stringify(output, null, 2));
  await writeFile(path.join(directory, 'summary.md'), `# ${m.runId}: ${output.status}\n\nMissing evidence: ${incomplete.join('; ') || 'review supporting artifacts'}\n\n|Source|Viewer|Coverage|Largest gap (s)|Samples|Status|\n|---|---|---:|---:|---:|---|\n` + results.map(p => `|${p.source}|${p.viewer}|${(100*p.telemetryCoverage).toFixed(1)}%|${p.maxGapSeconds.toFixed(1)}|${p.samples}|${p.status}|`).join('\n') + '\n');
  console.log(`${output.status}; ${results.length} expected paths; ${incomplete.length} evidence gaps. See summary.json and summary.md.`);
}
if (args.includes('--help') || !command) console.log('prepare --scenario B01..B09 --dir PATH\nrun --dir PATH --alias p1 (private BENCHMARK_ROOM_URL required; headed browser)\nreport --dir PATH\nRaw telemetry stays in ignored benchmark-results/. Run one collector per physical device; import pN.ndjson and event files before reporting.');
else try { if (command === 'prepare') await prepare(); else if (command === 'run') await run(); else if (command === 'report') await report(); else throw new Error('Unknown command; use --help'); }
catch (error) { console.error(error.message); process.exitCode = 1; }
