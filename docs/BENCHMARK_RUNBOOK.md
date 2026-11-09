# Benchmark operator runbook

The harness is ready for data collection; realistic ten-user acceptance is **NOT RUN**. B04/B05 require ten independent physical computers and representative users, a deployed HTTPS/WSS/TURN stack, a transfer budget, and a controller off the SFU host. Ten contexts on one machine only test functional admission/forwarding. B05 is blocked until B04 quality evidence supports enabling adaptation; the shipped configuration is single representation with adaptation disabled.

## Prepare and calibrate

1. Archive the historical artifact at `fe28be6b9fa30f60b8cc3bcb3da6b8fa5df0b512` and its eight-person limit. Record deployment region, public path, server hardware, image digests, browser versions, OS, CPU/GPU/drivers, display resolution/scaling/refresh, power mode, thermal state and network type/RTT for every device. Do not put room links or credentials in the manifest.
2. On the controller: `npm ci`, `npm run benchmark:prepare -- --scenario B04 --dir benchmark-results/<run-id>`. All B01–B09 procedures are versioned in `tools/benchmark/scenarios/scenarios.json`; run `npm run benchmark:run -- --help`. Prepare separate manifests for topology stages, profile/browser/surface cases, repeats and AB/BA comparisons. Record comparison type (released product defaults or matched architecture), actual unmatched variables and artifact identifiers.
3. Fill inventory, transfer budget and evidence fields in `manifest.json`. At 360 Mbps, one hour is approximately 162 GB, before warm-up, audio, repair and overhead; B04+B05 can exceed 324 GB. Conduct short shakedowns before long sessions. Do not shorten a required run and report full acceptance.
4. Serve the displayed fixture locally, for example `python3 -m http.server 3200 --directory test/fixtures/screenshare`. Open `http://localhost:3200/?seed=42&offset=137&mode=motion` as the source window. Use deterministic per-device offsets from the manifest. `mode=text` provides fixed known text; moving frame IDs and flashes support timing. Capture the real fixture window with the ordinary picker. This fixture does not publish media. Test an actual intended game/application as well. Run mixed workloads (four games, four moving sources, two text) and a separate all-motion session; include a separate synchronized scene-change burst case.
5. Establish an unshaped reference first. Record actual usable uplink/downlink and shared household/Wi-Fi constraints. Verify capture settings, actual layers and the selected protocol/candidate type from diagnostics; unknown values stay unavailable. No minimum bitrate is expected for still content. Warm-up failures and missing publications remain recorded failures.
6. Calibrate screen-to-screen timing: film source and receiver displays together using an external >=120 fps camera where available. Record camera period, display refresh/scan uncertainty and at least 100 identifiable transitions per condition. For remote devices, measure clock offset/drift and report its uncertainty; NTP enabled alone is insufficient. Never subtract unrelated monotonic clocks or substitute RTT/2. Report p50/p95/p99/max/count and uncertainty; limit the conclusion to instrumented paths.

## Collect real sessions

On each physical endpoint, install Node/dependencies and Playwright Chromium (`npx playwright install --with-deps chromium`). Use a matching browser build/recorded executable class; the default runner uses Playwright Chromium, so ordinary installed Chrome/Edge/Firefox/Safari runs require manual interaction/export and independently configured collection. The headed runner uses real `getDisplayMedia`; there are no fake capture flags or production telemetry endpoints.

Distribute the same manifest and fixture to each endpoint. Set a common future `measurementStartUtc` long enough for every participant to enter, approve capture and finish the specified warm-up (B04: five minutes). Confirm intended publications/subscriptions before that time. If they are missing at the scheduled start, keep the failure evidence, create a new run for a rescheduled attempt and do not silently trim intervals.

```sh
# Enter the room URL privately in the local environment, not in a shared command log.
read -r BENCHMARK_ROOM_URL
export BENCHMARK_ROOM_URL
npm run benchmark:run -- --dir benchmark-results/<run-id> --alias p1
```

Use the normal name dialog, click Share and choose the correct tab/window/monitor. The collector reads the same redacted diagnostics export every five seconds and persists deduplicated one-second samples to `p1.ndjson`, plus events to `p1-events.ndjson`; it syncs chunks throughout the run. It preserves warm-up and measured phases separately. Keep all browser windows visible, prevent device sleep, and record ordinary source interactions, layout/fullscreen transitions and failures with UTC timestamps. Single-monitor participants must describe which simultaneous source/viewer arrangement was feasible. The app's bounded buffer is about five minutes at twenty single-layer tracks; collector outages can lose data and are marked in events. Raw artifacts are ignored by Git. Copy each device's files into the controller run directory with matching aliases.

Collect resource trends independently (Linux example):

```sh
node tools/benchmark/host-sampler.js <livekit-pid> > benchmark-results/<run-id>/server-resources.ndjson
# The same read-only sampler can record a Linux browser process; include its subprocesses separately.
```

Use platform/vendor tools for Windows/macOS/browser-process CPU/RSS, GPU encode/decode, temperature/throttling and game/application frame timing. Record unavailable counters explicitly. On the server, retain per-core/total CPU, steal, memory, NIC bytes/packets/drops and private room/publication/subscription evidence. Browser samples provide actual publication IDs and incoming subscriptions; the HTTP healthcheck does not. Measure collection overhead with a short enabled/disabled pair. Avoid continuous screenshots/recordings on all clients; extra encoding can change capacity.

All ten publishers must capture available screen audio in at least one run. Check actual capture/subscription/playback, mute/volume, duplicates and A/V flash/click timing. With whole-monitor/system audio, verify own-playback exclusion; if unsupported use suitable isolated routing/source audio. Listening checks can mute/solo playback while media delivery stays active. Do not allow feedback to define the benchmark.

B01 uses 2-minute warm-up and 10-minute measurements, three matched repeats. B02 holds 1/4/7/9 viewers at least five minutes per stage; compare mesh only through seven viewers. B03 compares 2/5/8 all-to-all, 10 measured minutes per topology, three repeats alternating AB/BA. B04 uses ten devices, five-minute warm-up and sixty uninterrupted measured minutes, nine advancing remote videos each. B05 repeats at sixty minutes after adaptation is validated, with grid/spotlight/focus/fullscreen and ninety active paths in all-visible grid intervals. B06 covers all profiles and supported picker surfaces/audio. B08 includes eleventh join, slot reuse, late join, 50 share/profile cycles, application/SFU restart, five-second client outage and rejoin after token expiry. Repeat physical acceptance on a second day when possible and record whether that happened.

B09 uses independent LiveKit load generators off the VPS. Inspect generator headroom, exact codecs, layers, actual rate and subscriptions; default synthetic presets are not equivalent to ten real screens. Use the [official benchmarking guidance](https://docs.livekit.io/transport/self-hosting/benchmark/) and pin the actual tool version in each run. This harness collects browser sessions; it does not pretend to implement a replacement SFU load generator.

## Network cases and restoration

Apply shaping only on a dedicated test endpoint/gateway/network namespace with a verified restore command. Never shape the whole production VPS or controller. A dedicated Linux client NIC can use `tc qdisc replace dev <test-nic> root netem ...`; remove it with `tc qdisc del dev <test-nic> root`. Validate effective rates/delay/loss externally and record the exact commands/NIC/topology before running. Ingress shaping needs a dedicated gateway/IFB configuration; applying an egress rule alone does not test downstream.

Hold publisher total uplink at 10, 5, 2 Mbps for roughly three minutes each, then restore. Separately cap receiver aggregate download at 15, then 5 Mbps. Add 50 ms in each direction in a separate case, then documented jitter; random 1%/3% and burst loss are separate tests. Record before/during/after intervals and verify recovery. Below-capacity networks test adaptation/recovery, not guaranteed nine-stream 1080p.

To verify ICE/TCP, block the relevant direct media UDP while retaining SFU TCP 7881. For TURN/TLS, prevent direct media UDP and ICE/TCP while permitting signaling/TURN 443, and inspect candidate `relay` plus actual relay TLS protocol/server evidence. Firewall intent alone is insufficient. Also test real shared Wi-Fi and a five-second outage. Restore every rule and verify reference connectivity afterwards; add restore evidence to the manifest.

## Analyze and hand off

```sh
npm run benchmark:report -- --dir benchmark-results/<run-id>
```

The streaming report joins source publication IDs to local producer files, enumerates all intended source/viewer paths (ninety in B04/B05), reports dimensions, samples, byte deltas, frame-progress warnings, largest sample gaps and per-path coverage. Missing files/conditions are explicit. It deliberately returns NOT RUN/INCONCLUSIVE/REVIEW, never an automatic quality PASS from a manifest checkbox. It computes five-second windows only when all five second buckets and FPS counters exist; baseline thresholds are 1080p >=25 fps, Text 1080p >=12 fps and Motion 720p >=50 fps (the latter two remain provisional). It does not compute calibrated latency, OCR/VMAF, resource percentiles or human impressions; attach these analyses/evidence before assigning release gates. Imported NDJSON must use the sample schema produced by the collector, including `deviceAlias`, `phase`, timestamps and publication IDs.

For every path require >=99% one-second coverage with no unexplained >5-second gap; examine clock jumps, collector events, SSRC resets/replacements and missing chunks. Inspect active layers and codec separately; byte counters may already include retransmissions. Do not add repair subsets twice. Keep browser payload rates, SFU transport/NIC rates and billed transfer separate. Compare capture/encoded/received/displayed dimensions; evaluate known fixture text at native scale/fullscreen and aligned motion samples. An unchanged static source is not a freeze. A one-second frame-progress stall is only a potential unwanted stall until source advancement and visibility are confirmed.

Full-quality provisional gates: every moving 1080p30 path >=25 fps at intended resolution in >=95% valid five-second windows; no unwanted sustained stall; calibrated p95 latency <=500 ms with uncertainty; all ten clients/ninety paths for sixty minutes; server sustained CPU <70%, memory <6 GB, each NIC direction <700 Mbps with no sustained drops; recovery about <=15 seconds. Do not average percentiles or hide the worst device. Lower requested adaptive layers need their own promotion (~3 seconds) and visibility/audio checks. Run B04/B05 again after material media/version/bottleneck changes.

Assign PASS/FAIL/INCONCLUSIVE/NOT RUN to each plan gate, list first supported limiting stage (source, capture, encode, uplink, SFU, downstream, decode/render or unknown), and attach exact artifact references, per-device user rubric (legibility, smoothness, delay, freezes, audio, game impact), transfer consumed and missing comparisons. Sanitize small summaries for `docs/`; keep raw runs private. No realistic ten-user claim is justified until the physical sessions and supporting evidence exist.

The staged adaptive code is supplied but disabled in the default bundle. After recording acceptable full-quality evidence, build a separate candidate with `AEA_VALIDATED_ADAPTATION=1 npm run build`; inspect actual representations before testing B05. That candidate uses SDK `adaptiveStream`/`dynacast` and exactly one explicit trial thumbnail preset (960×540, <=15 fps, 600 kbps) plus the top screen layer; no competing manual controller. Browser/source scaling may change actual dimensions. Backup codecs remain disabled. To run its B05 collector, set manifest `architecture` to `sfu-adaptive-candidate` and `validatedBaselineEvidence` to the prior report artifact. This is an operator assertion requiring review, not an automatically verified quality gate. For full-quality comparisons rebuild without that variable; document the actual bundle hash. Never use adaptive thumbnail results for the full-quality gate.
