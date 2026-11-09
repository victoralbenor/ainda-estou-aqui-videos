# Migration implementation and validation

Implementation date: 2026-11-08. This is a local implementation candidate, not a production acceptance claim. No push, provisioning, DNS changes, paid traffic tests or cutover were performed. The assessment and migration plan remain unchanged as the historical inputs.

Starting release: `fe28be6b9fa30f60b8cc3bcb3da6b8fa5df0b512`. Initial worktree contained only untracked `ARCHITECTURE_ASSESSMENT.md` and `MIGRATION_IMPLEMENTATION_PLAN.md`. The affected user's browser/OS/GPU, actual deployed topology, original visual symptom and before/after measurements were unavailable. The historical source is retained in Git; the mesh was not extended.

Selected versions: Node **22.22.1** (also the local runtime); livekit-client **2.23.0**; livekit-server-sdk **2.19.2**; esbuild **0.25.12**; Playwright **1.56.1**; LiveKit server **1.13.7**; production Caddy **2.11.4** with layer4 commit **1da0f2bd8fc82466b0a77656ac00c965b7a6bcb2**. npm **9.2.0** was used. Package versions are exact and dependencies are locked. Container registry digests are **NOT RUN** (Docker unavailable); resolve/archive them before deployment. Test Chromium is **141.0.7390.37**, Playwright build **1194**. The host is Ubuntu 26.04 x64; Playwright's Ubuntu 24.04 fallback build and three libraries extracted under `/tmp` were used, without installing system packages.

SDK signatures were checked against installed `options.d.ts`, Room/Participant event declarations, LocalParticipant publication/name APIs, track `attach`/`detach`/`getRTCStatsReport` declarations and screen encoding implementation. No private peer-connection APIs are used. Server schema follows [v1.13.7 config-sample.yaml](https://github.com/livekit/livekit/blob/v1.13.7/config-sample.yaml). Production TLS follows the [official VM generator routing shape](https://github.com/livekit/deploy/blob/main/generate/templates/caddy.go), adapted to include the application and PROXY v2 for TURN.

| Check | Result | Evidence / limits |
|---|---|---|
| Install/build | PASS | Exact dependencies installed; `npm run build` bundles local imports to ignored `public/assets/app.js`. Final `npm ci` succeeded with zero reported vulnerabilities. |
| Unit/HTTP tests | PASS | `npm test`: 12 tests. JWT signature/scope/expiry/grants, unique identities, invalid methods/types/origins/body, private-path denial, limiter bounds/expiry, config failure, capture races/cancellation/failures/ended cleanup, explicit profiles, stats resets/redaction/bounds/overlap and incomplete/measured benchmark reporting. HTTP tests need localhost bind permission. |
| Real SFU room API | PASS | `npm run test:integration`: 1 test against downloaded official LiveKit 1.13.7 binary, explicit ten-participant room creation/list/delete. |
| Browser media/access | PASS | `npm run test:browser`: actual local SFU forwarding and admission using synthetic tracks. Moving 1920×1080 canvas reaches viewer and advances received frames; separate audio element, late join, name update and stop cleanup. Eleven concurrent SDK joins admit ten, departure frees slot; wrong-room query cannot override JWT scope; expired admission and camera publication rejected. This is not ten-device media capacity. |
| Default media policy | Implemented | One representation, H.264 when advertised with VP8 capability fallback; backup codecs off, 4 Mbps screen ceiling, explicit degradation/profile. Actual hardware encoding and cross-browser fallback unmeasured. |
| Profiles/UI | Implemented, partially tested | Existing layouts and controls retained; three simultaneous sharers with separate remote audio elements and grid/spotlight/focus/row transitions passed in Chromium. Profile changes deliberately require stop/restart so displayed policy never silently disagrees with a failed in-place change. This avoids a republish lifecycle; changing profile requires another picker approval. |
| Diagnostics | Implemented | Public per-track stats; unavailable fields labeled; per-layer IDs/deltas, capture/encode/receive, rendered frames, freezes, codec/transport where exposed; bounded 6000-sample buffer with serialized polling and timer disposal. Exports omit token, room capability, SDP and IP addresses. Browser-to-SFU RTT is labeled separately from visual latency. |
| Adaptive delivery | Staged, DISABLED by default | SDK adaptiveStream/dynacast plus one explicit <=960×540/15fps/600kbps trial layer implemented behind build-time opt-in. Enable only after full-quality evidence review; actual layer count/promotion/hidden pause acceptance NOT RUN. No manual competing controller. |
| Production packaging | Prepared; NOT RUN | Multi-stage non-root application image, host-network Compose, explicit private rendering, pinned Caddy/L4 TLS routing and integrated TURN. Docker, public DNS/certificates, VPS and external networks unavailable. Validate the exact proxy build/config and actual listener exposure before deployment. |
| Benchmark harness | PASS for preparation/report smoke check | B01–B09 manifests, real displayed fixture, headed per-device capture/collector, streaming Linux resource sampler and offline per-path report. Empty B04 report produces 90 paths marked NOT RUN with evidence gaps. Long collection, resource/latency/visual/audio analyses need operator execution. |
| Original low-quality diagnosis | NOT RUN / UNRESOLVED | No affected browser, original media run or matched source/machines. Selecting a profile is not evidence the symptom is fixed. |
| Realistic ten-user acceptance | NOT RUN | Need ten suitable physical devices/users, representative games/audio sources, HTTPS/WSS/TURN staging VPS and transfer budget; B04/B05 each require sixty measured minutes and all ninety paths. |
| Latency / TURN / impairment / restart / endurance | NOT RUN | Need external timing/camera or calibrated clocks, dedicated shaping endpoint, UDP/TCP/relay verification, real audio, 50-cycle/reconnect/thermal sessions and resource inventory. No physical latency or capacity conclusions. |
| Rollout / rollback rehearsal | NOT RUN | Deployment not authorized/executed; prior artifact/config archival and coordinated room restart documented in DEPLOYMENT.md. |

Local SFU config explicitly enables loopback ICE candidates. Initial real-browser attempts failed with `could not establish pc connection` because loopback candidates were disabled; after enabling them, media/access tests passed. This setting is development-only and is not advertised for physical devices. A separate initial browser launch failed because host libraries were missing; rerun used extracted `/tmp` libraries.

Reproduce normal checks:

```sh
npm ci
npm run build
npm test
docker compose -f compose.dev.yaml up -d livekit
npm run test:integration
npx playwright install --with-deps chromium
npm run test:browser
```

In this workspace Docker was absent, so the official `livekit_1.13.7_linux_amd64.tar.gz` binary was downloaded to `/tmp` and started with `--config deploy/livekit.dev.yaml`. Tests ran with loopback networking permission outside the restrictive sandbox. Chromium used `PLAYWRIGHT_BROWSERS_PATH=/tmp/aea-playwright`, `PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64`, and `LD_LIBRARY_PATH=/tmp/aea-browser-deps/extracted/usr/lib/x86_64-linux-gnu`. These host accommodations are not product requirements.

Browser compatibility is a pending test matrix, not a universal claim:

| Browser / OS | Synthetic receive/publish | Real tab/window/monitor capture | Real system/tab audio | GPU / nine decoders |
|---|---|---|---|---|
| Test Chromium 141 / Linux | PASS, localhost | NOT RUN | NOT RUN | NOT RUN |
| Chrome / Windows | NOT RUN | NOT RUN | NOT RUN | NOT RUN |
| Edge / Windows | NOT RUN | NOT RUN | NOT RUN | NOT RUN |
| Firefox / supported desktop OS | NOT RUN | NOT RUN | NOT RUN | NOT RUN |
| Safari / macOS | NOT RUN | NOT RUN | NOT RUN | NOT RUN |
| Mobile view-only | NOT RUN | Not promised | NOT RUN | NOT RUN |

Release decision: **hold production quality/capacity acceptance**. Finish the exact operator checklist in BENCHMARK_RUNBOOK.md, including independent server load, physical sessions, calibrated latency, actual audio and resource evidence. No claims about resolving low resolution, meeting the 500-ms latency target, or supporting ten simultaneous real screen publishers are established yet.

Final verification: clean `npm ci`, build, 12 unit/HTTP/harness tests, 1 real SFU API test and 3 Chromium integration tests all passed. Browser suite completed in 5.8 seconds. `git diff --check` passed. SFU release archive SHA-256: `6634aeeb2fb1366b6723708ae4320b9d5408106a4c63457c5e845ae3979c90e2`. Default browser bundle SHA-256: `55e1b391f66e7e38f4677ec4a81f36a853bb5be08d6b62e5268d950f76f3399d`. These identify local artifacts, not registry container digests.

After the final diagnostics cadence/active-entry adjustment, the browser bundle rebuilt successfully and focused diagnostics tests passed. Full media/access checks preceded that polling-only adjustment.
