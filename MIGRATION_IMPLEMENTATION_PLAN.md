# Implementation Plan: WebRTC Mesh to Self-Hosted LiveKit SFU

Date: 2026-11-06. Updated: 2026-11-07 with a realistic benchmark strategy. Status: proposed implementation plan; migration and benchmarks have not been implemented or run.

Audience: an AI coding agent executing the migration in this repository.

Read [ARCHITECTURE_ASSESSMENT.md](ARCHITECTURE_ASSESSMENT.md) first. This plan defines implementation decisions, dependencies, deliverables, and acceptance checks. It also addresses the reported extremely low resolution and bitrate. An SFU is not sufficient evidence that this quality problem is fixed.

## 1. Objective and execution rules

Deliver a browser screen-sharing application where ten participants can simultaneously publish one screen each and view the other nine, using one self-hosted LiveKit SFU. Keep the existing Portuguese interface, room-link workflow, layouts, fullscreen controls, participant names, optional screen audio, and per-participant volume controls.

The browser must encode media; the SFU must forward encoded media without decoding, mixing, recording, or transcoding. The initial deployment target is one Linux VPS with 4 vCPUs, 8 GB RAM, and a nominal 1-Gbps interface. These resources are a benchmark candidate, not a verified capacity guarantee.

Instructions for the executing agent:

1. Inspect current repository instructions and worktree state before editing. Preserve unrelated user changes, including the existing assessment. Source line references in this document describe the pre-migration revision and will move.
2. Work through the phases below in dependency order. Produce reviewable changes per phase. Do not create a second long-lived mesh implementation or a generic transport framework.
3. During implementation, dependency and configuration changes are expected. Pin compatible package/container versions and record them; this planning task itself installs nothing.
4. Use documented APIs for the selected SDK version. Verify signatures against installed types/source before implementation. Never copy guessed method names or reach into private SDK peer-connection internals to tune media.
5. Capture real results for each gate. Mark tests requiring unavailable browsers, users, credentials, or infrastructure as **NOT RUN**, with the exact missing input. Continue independent implementation work, but do not claim quality/capacity acceptance without measurements.
6. Actual VPS provisioning, DNS changes, paid load tests, and production cutover require authorization within the implementation task. Prepare complete artifacts and commands when those actions are outside that task's scope.
7. Retain the historical assessment as a baseline. Record new behavior and measurements in separate implementation/validation documentation.

Out of scope: accounts, chat, microphone/camera calling, recording, MCU processing, Kubernetes, multi-region routing, and a general observability platform. Application-level E2EE is a separate product decision; ordinary SFU transport encryption terminates at the SFU, which changes the existing media trust boundary.

## 2. Target decisions

| Concern | Decision |
|---|---|
| Frontend | Retain vanilla JavaScript, HTML, and CSS. Add the LiveKit browser SDK through a small local build. No UI-framework rewrite. |
| Application server | Retain Node's HTTP server for static assets, join-token issuance, and health endpoints. |
| Media/signaling | LiveKit SDK owns WebRTC negotiation, ICE, publication, subscription, and media reconnection. Remove custom `/ws` signaling after integration. |
| Capture | Retain direct `getDisplayMedia()` so existing capture hints and screen-audio behavior can be preserved and tested. Publish captured tracks through LiveKit. |
| Media server | One pinned LiveKit server image. No Ingress, Egress, recording, transcoding, or Redis for the initial single-node deployment. |
| Connectivity | Direct WebRTC UDP preferred; ICE/TCP and integrated TURN/TLS fallback. Validate fallback rather than assuming all WebRTC uses UDP. |
| Authentication | Preserve anonymous secret-room-link access; backend issues short-lived, room-scoped tokens with server-generated participant identities. |
| Capacity | Ten participants, enforced by LiveKit. Token issuance is not a reservation of a room slot. |
| Initial quality | Explicit 1080p30, 4-Mbps video ceiling for the baseline; one representation until quality is proven. Optional text and motion profiles. |
| Adaptation | Add a measured lower simulcast layer and visibility-based subscription adaptation after the full-quality baseline passes. |
| Rollback | Redeploy the recorded pre-migration artifact. Rollback is a coordinated room restart, not transparent interoperability between mesh and SFU clients. |

Do not equate a publication with one physical encoder in all cases. Simulcast and backup codecs can add encodings and bandwidth. The test suite must inspect the representations actually published.

### Target flow

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as Node application
    participant L as LiveKit SFU
    participant V as Other browsers
    B->>A: Load application; POST /api/join with roomId and name
    A-->>B: Short-lived room-scoped token and public WSS URL
    B->>L: SDK connects and receives room state
    V->>L: SDK connects to the same room
    B->>B: User gesture -> getDisplayMedia
    B->>L: Publish screen video and optional screen audio
    L->>V: Forward subscribed encoded tracks
    V->>V: Attach tracks, decode, render
    Note over B,V: ICE selects direct SFU connectivity or TURN fallback
    B->>L: Unpublish when sharing stops
    L-->>V: Publication removed
    B->>B: Release capture tracks
```

LiveKit supports a single-node SFU deployment, and the SDK supplies the media lifecycle. Its exact connection count is version/configuration-dependent; acceptance is that publisher transport count does not grow per viewer. References: [SFU architecture](https://docs.livekit.io/reference/internals/livekit-sfu/) and [client protocol](https://docs.livekit.io/reference/internals/client-protocol/).

## 3. Existing code map and proposed files

| Existing area | Migration action |
|---|---|
| `server.js:23` — `iceConfig()` and `server.js:58` — `/config` | Replace credential-bearing configuration with the join API. Retire public static TURN credentials. |
| `server.js:73` onward — room maps, `/ws`, forwarding, heartbeat | Remove once LiveKit integration passes. LiveKit becomes room membership authority. |
| `public/app.js:18` — random room IDs | Preserve the random-link workflow and identifier validation. |
| `public/app.js:42` onward — sidebar, layouts, selection | Preserve; connect layout events to SDK-aware rendering/adaptation. |
| `public/app.js:162` — names | Preserve local preferences; synchronize names through participant metadata APIs. |
| `public/app.js:216–377` — WebSocket, peers, perfect negotiation | Replace with one room-session module using the SDK. |
| `public/app.js:379–504` — receive/render/tiles | Adapt to separate audio/video publications and SDK attach/detach lifecycle. |
| `public/app.js:531–672` — capture and quality | Separate capture ownership from publishing; replace per-peer sender tuning with explicit publish options. |
| `public/app.js:674` onward — statistics | Replace with per-publication diagnostics; retain useful user-facing statistics. |
| `public/index.html`, `public/style.css` | Preserve layout/appearance; update bundle loading, quality controls, and connection/error states. |
| `render.yaml` | Update build command/environment for application-only hosting if retained; document that the SFU runs on the VPS. |

Proposed files, allowing minor consolidation when it improves clarity:

```text
server.js                         HTTP routing/static serving; import server helpers
lib/config.js                     Validate server configuration
lib/join.js                       Join validation and token creation
public/app.js                     Existing UI entry and orchestration
public/media/room-session.js      LiveKit room and publication lifecycle
public/media/capture.js           Capture ownership and share state machine
public/media/quality.js           Explicit capture/publish profiles
public/media/diagnostics.js       Bounded statistics collection/export
public/assets/app.js              Generated browser bundle; ignored by Git
test/*.test.js                    Focused Node tests
test/integration/*.test.js        Real local LiveKit API/room tests
test/browser/                    Browser integration fixtures/tests
Dockerfile                       Reproducible application build/runtime
compose.dev.yaml                  Local application/SFU setup
deploy/compose.yaml              Single-VPS production stack
deploy/livekit.yaml.template      LiveKit configuration without real secrets
deploy/proxy/                    Generated/adapted TLS routing configuration
deploy/.env.example               Documented deployment inputs, placeholders only
.env.example                     Local application inputs, placeholders only
docs/DEPLOYMENT.md                Deployment, firewall, certificates, rollback
docs/VALIDATION.md                Test conditions, commands, evidence and limitations
tools/benchmark/                  Test-only scenarios, browser orchestration, analysis
test/fixtures/screenshare/        Repeatable displayed workloads and timing markers
docs/BENCHMARK_RUNBOOK.md          Physical-device setup and exact benchmark procedures
benchmark-results/               Ignored raw run artifacts; sanitized summaries in docs
```

Do not introduce a new database or durable room registry merely to preserve the existing anonymous workflow.

## 4. Phase 0 — Baseline and version selection

**Dependencies:** none. **Deliverable:** reproducible baseline and selected integration versions.

Tasks:

- [ ] Record the starting commit, relevant worktree changes, browser/OS/GPU information, and current deployment topology where available.
- [ ] Inspect `ARCHITECTURE_ASSESSMENT.md`, `server.js`, `public/app.js`, manifest, lockfile, and deployment files.
- [ ] Reproduce the reported low-quality behavior with one publisher/one viewer, then additional viewers up to the current eight-person room limit. Use the same source content and machines across comparisons.
- [ ] Observe the selected capture surface, track settings, encoded dimensions, received dimensions, frame rate, bitrate, codec, encoder information if exposed, quality-limitation reason, loss, RTT, and direct/relay protocol.
- [ ] Use scrolling text, a repeatable moving test scene, and an actual intended game/application. A static desktop alone is not a meaningful minimum-bitrate test.
- [ ] Capture console failures from `applyConstraints()` and `setParameters()`. The current code can fall back after these fail; requested settings are not evidence of applied settings.
- [ ] Use browser diagnostics first. If a small diagnostic helper is needed, make it reusable in Phase 5 rather than creating throwaway mesh features.
- [ ] Select compatible stable `livekit-client`, `livekit-server-sdk`, LiveKit server, Node runtime, and build-tool versions. Verify supported Node engines, SDK types, screen-share publish options, stats APIs, and server configuration for those versions.
- [ ] Record exact versions/image digests and the pre-migration release identifier in `docs/VALIDATION.md`. Do not use floating `latest` image tags.

Diagnosis guide:

| Observation | Investigation |
|---|---|
| Capture track is already small | Capture constraints, chosen surface, browser scaling |
| Capture is large; encoded output becomes small | Encoder adaptation, CPU limitation, sender policy, bandwidth |
| One-viewer quality is good; adding viewers degrades it | Mesh upload fan-out and endpoint processing |
| Sender output is good; receiver playback is poor | Received dimensions, loss, decode/render overload, CSS scaling |
| Low bitrate with sharp static content | Likely efficient encoding; do not force unnecessary traffic |

**Gate:** baseline conditions and findings are written down, or explicitly marked unavailable. Missing access to the affected browser does not block code work; it does block claiming the original symptom was reproduced or fixed.

## 5. Phase 1 — Build and local SFU foundation

**Dependencies:** Phase 0 version selection. **Deliverable:** repeatable local application + SFU environment.

- [ ] Add pinned `livekit-client` and `livekit-server-sdk` dependencies; add a minimal bundler such as `esbuild` as a development dependency. Commit the lockfile changes.
- [ ] Keep `public/app.js` as the source entry. Bundle it to `public/assets/app.js`; update HTML to load the bundle as a module. Exclude generated output from Git and include it in the production image.
- [ ] Add scripts with clear responsibilities: `build`, `start`, `test`, `test:integration`, and `test:browser`. Use Node's native test runner for server/pure-logic tests; add a browser runner only for meaningful integration scenarios.
- [ ] Preserve legacy `ws` only while incremental development still uses it; remove it in Phase 6.
- [ ] Create `compose.dev.yaml` for a locally reachable SFU. Keep development-only credentials and local addressing clearly separate from production settings.
- [ ] Document that localhost capture is supported, whereas testing from another physical device requires a suitable HTTPS origin and reachable SFU candidates. Do not advertise `localhost` as the SFU address to other machines.
- [ ] Create a multi-stage application Dockerfile: install from lockfile, build the browser bundle, install/copy production runtime dependencies, and run the application as a non-root user.
- [ ] Ensure the server fails clearly when the bundle or required runtime configuration is missing.

**Gate:** clean install/build succeeds, static pages load without unresolved browser imports, local LiveKit starts with the intended configuration, and a minimal SDK connection can be established. No secrets appear in browser assets.

## 6. Phase 2 — Join API, room access, and capacity enforcement

**Dependencies:** Phase 1. **Deliverable:** tested room-scoped token endpoint.

### API contract

Implement `POST /api/join` with JSON body:

```json
{ "roomId": "the-existing-random-room-id", "name": "display name" }
```

Return:

```json
{
  "url": "wss://rtc.example.com",
  "token": "short-lived-room-scoped-jwt",
  "identity": "server-generated-opaque-id",
  "roomName": "the-existing-random-room-id"
}
```

Decisions and tasks:

- [ ] Preserve the current room ID syntax (`[A-Za-z0-9_-]{16,64}`) and random 16-byte room-link generation. Treat possession of the link as access, as today. Do not claim this provides account authentication or prevents link sharing.
- [ ] Generate a new opaque participant identity on the server for each fresh join. Never accept a client-selected identity or use the display name as identity. Separate tabs must not evict one another by sharing an identity.
- [ ] Normalize/control-limit the display name consistently; render all remote names with `textContent`. Handle remote names defensively even when updated through the SDK.
- [ ] Issue approximately ten-minute initial-join tokens, scoped to exactly one room, permitting subscription and screen-video/screen-audio publication. Deny room administration, recording, and unused data publication. Grant only the metadata permission required for user name updates.
- [ ] Use SDK grant enums/types for allowed screen sources. Source grants limit declared source categories; they are not proof of what a malicious client captured.
- [ ] Keep the token in application memory. Never put it in application URLs, localStorage, diagnostic exports, or application/proxy logs. Configure log redaction for SDK signaling URLs that may carry credentials.
- [ ] Apply `Cache-Control: no-store`, JSON content-type validation, a small request-body limit (e.g. 4 KiB), bounded join-rate limiting, and same-origin browser request checks. These are abuse controls, not substitutes for the room-link capability.
- [ ] Return structured errors for invalid input, unsupported method/content type, throttling, and unavailable configuration. Do not expose internal secrets or stack traces.
- [ ] Configure LiveKit's room default `max_participants: 10` using the selected release's schema. Verify it applies to automatically created rooms; explicitly created rooms must use the same limit.
- [ ] Do not implement a racy `listParticipants().length < 10` check as the capacity authority. Handle the SDK/server room-full result with a clear Portuguese message, without infinite reconnect attempts.
- [ ] Keep existing random-room creation lazy: LiveKit can create the room on first authorized connection. No application room map is needed.
- [ ] Add application liveness and readiness endpoints. Liveness reports the Node process; readiness validates configuration/bundle and performs a bounded, cached SDK service check against LiveKit. It must not claim media-path health from an HTTP check alone.

Configuration inputs:

| Variable | Purpose |
|---|---|
| `PORT`, `HOST` | Application binding; loopback where production host networking is used |
| `APP_ORIGIN` | Expected public application origin |
| `LIVEKIT_URL` | Public browser-reachable WSS URL |
| `LIVEKIT_INTERNAL_URL` | Server-to-SFU API address for service checks |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Server-only signing/service credentials |

Keep temporary disconnection/reconnection within the SDK session. Token expiry affects initial admission; do not disconnect a working room simply because the original token's timestamp passed. On a terminal session failure, offer a fresh join rather than spawning overlapping room instances. Reference: [tokens and grants](https://docs.livekit.io/frontends/reference/tokens-grants/).

**Gate:** verify token signature/grants/expiry in tests; test wrong-room and expired-token rejection against a real SFU; concurrent connection attempts admit at most ten ordinary participants. Verify that a departure frees capacity after the server observes it. References: [room API](https://docs.livekit.io/reference/other/roomservice-api/) and [server configuration](https://github.com/livekit/livekit/blob/master/config-sample.yaml) (use the selected release tag during implementation).

## 7. Phase 3 — Room connection, capture, and publication

**Dependencies:** Phase 2. **Deliverable:** one-to-one SFU screen sharing with correct ownership and cleanup.

### Room session

- [ ] Create one SDK `Room` per application session. Register listeners before connecting; then reconcile the initial participant/publication snapshot so existing shares are not missed.
- [ ] Use SDK events for participants, name changes, publications, subscriptions, reconnecting/reconnected, and disconnected state. Verify event signatures against the pinned SDK.
- [ ] Keep participant identity and publication SID distinct. Track a participant's screen video and screen audio independently.
- [ ] Disable the share action until room admission succeeds. A failed join must not start capture or publish into another room.
- [ ] Delegate SDP, ICE, media feedback, and reconnection to the SDK. Do not create manual peer connections or a second WebSocket signaling channel.

### Capture state machine

Use explicit states: `idle -> acquiring -> publishing -> sharing -> stopping -> idle`, plus recoverable error handling. Disable duplicate actions and use an operation generation/cancellation guard so delayed promises cannot resurrect a stopped share.

- [ ] Call `getDisplayMedia()` from the user's share-button gesture. Perform network joins beforehand so the capture call does not lose transient user activation while awaiting HTTP.
- [ ] Retain optional screen/system audio, self-surface exclusion, and surface switching where supported. Verify browser-specific hints; unsupported hints must not silently change the advertised quality.
- [ ] Handle capture cancellation as a normal return to idle. Show understandable errors for unsupported or failed capture. If falling back to video-only, apply the selected video profile and show that audio is absent.
- [ ] Publish video with source `ScreenShare` and audio with source `ScreenShareAudio`, using the SDK's actual enum names. Use the same stream grouping where supported for audio/video synchronization.
- [ ] Publish captured tracks through documented APIs. Maintain explicit ownership of raw capture tracks so unpublished tracks are stopped exactly once and republishing does not accidentally stop the source.
- [ ] If video publication fails, unpublish partial publications and stop all capture tracks. If only optional audio publication fails, retain working video, release the failed audio track, and show an audio-unavailable notice.
- [ ] Treat browser "Stop sharing", application Stop, room leave, and terminal disconnect as idempotent cleanup paths. Stop both video and screen audio, remove ended listeners, and clear the local tile and publishing state.
- [ ] During temporary SDK reconnection, retain capture and let the SDK restore publication. On terminal disconnect, stop capture and return to a visible disconnected state. Document this deliberate change from the current indefinite local-capture retention.
- [ ] Ensure surface switching and share/stop/restart do not create duplicate publications.

### Initial encoding baseline

Use H.264 when supported across the initial browser matrix, with a tested VP8 fallback. Do not enable AV1/VP9 or additional backup-codec encodings by default until interoperability and hardware performance have been measured.

Set the SDK's screen-specific `screenShareEncoding` and `degradationPreference` explicitly; do not assume camera `videoEncoding` defaults apply to screens. Set `simulcast: false` for the initial quality baseline and inspect the actual result. Do not preserve the old per-peer `tuneSender()` loop or force receiver jitter buffers to zero.

Reference: [TrackPublishOptions](https://docs.livekit.io/reference/client-sdk-js/interfaces/TrackPublishOptions.html). Verify the selected version's handling of user-provided tracks and screen-source options.

**Gate:** two browsers exchange screen video and supported screen audio through the SFU, including late join. Permission denial, partial publish failure, stop/restart, and terminal disconnect release resources without ghost shares. Publisher upload does not increase by one full stream when a second viewer joins.

## 8. Phase 4 — Receiving tracks, UI preservation, and quality profiles

**Dependencies:** Phase 3. **Deliverable:** multi-participant interface with correct media rendering and explicit quality policy.

### Playback and interface

- [ ] Preserve the sidebar, grid/spotlight/row/focus layouts, fullscreen, copy-link behavior, keyboard controls, local preferences, and mobile view-only behavior.
- [ ] Key tiles by participant identity. Create/update a screen tile based on the screen-video publication; handle audio-before-video and video-before-audio event ordering.
- [ ] Attach video with the SDK's `track.attach(videoElement)` API so the SDK can observe element visibility/dimensions. Detach before removal. Do not bypass attachment with raw `srcObject` assignment on remote adaptive tracks.
- [ ] Use a separate SDK-attached audio element per screen-audio publication. Route mute/volume controls to that element and retain user settings across track replacement. Never play local captured audio back to its publisher.
- [ ] Handle browser audio-unlock requirements with the SDK's supported audio-start mechanism and the existing click-to-enable experience. Hiding a video in focus mode must not unintentionally stop its audio.
- [ ] Base the participant "sharing" marker on publication state, not whether video is currently subscribed, visible, or paused by adaptation.
- [ ] Distinguish track unpublication from subscription suspension. Adaptive suspension must not delete the tile, reorder focus selection, or show a false "stopped sharing" state.
- [ ] Reconcile participants/publications after reconnection without duplicate tiles, audio playback, listeners, or timers.

Reference: [subscribing to tracks](https://docs.livekit.io/transport/media/subscribe/).

### Proposed profiles

These are engineering starting points for validation, not proven quality guarantees. Preserve aspect ratio; dimensions are bounds/targets and must not distort or upscale a smaller source.

| Profile | Capture target | Top video ceiling | Policy |
|---|---|---:|---|
| Balanced — initial default | Up to 1920×1080, 30 fps | 4 Mbps | Balanced degradation; a supported detail-oriented hint |
| Text | Up to 1920×1080, 15 fps | 4 Mbps | `maintain-resolution`; `text` hint when supported |
| Motion | Up to 1280×720, 60 fps | 4 Mbps | `maintain-framerate`; `motion` hint |

- [ ] Implement profiles in one module with explicit capture settings and publish options. Avoid two independent sources of defaults in the UI and SDK.
- [ ] Replace ambiguous Auto/high-ceiling settings with these named profiles initially. Keep a resolution choice only if it maps to a coherent tested profile; do not preserve a hidden 16–40-Mbps ceiling.
- [ ] Inspect actual track settings after capture. Show requested and actual dimensions/frame rate in diagnostics, and explain meaningful capture failures to the user.
- [ ] Permit profile changes while sharing using supported capture constraints and SDK APIs. If publishing parameters require unpublish/republish, preserve the capture track (`stopOnUnpublish = false` or the version-equivalent), serialize the transition, and avoid an extra capture prompt. Test failure recovery and the remote tile transition.
- [ ] If a browser cannot apply the change in place, require an explicit user restart with a clear message; never silently display a setting that did not take effect.
- [ ] Do not force a minimum bitrate or disable congestion control. Static content may need substantially less than 4 Mbps.
- [ ] Preserve optional screen audio with explicit reasonable audio settings, and account for its bitrate separately in load estimates.

The current quality problem is considered diagnosed only when capture, encoding, network, and reception measurements explain the observed degradation. Merely selecting 1080p in the UI is not acceptance evidence.

**Gate:** all existing layouts and controls work with at least three simultaneous sharers. A 1080p source retains intended detail in the controlled one-to-one test. Profile transitions, audio order, late subscription, and repeated share cycles behave correctly.

## 9. Phase 5 — Diagnostics and adaptive delivery

**Dependencies:** full-quality baseline from Phases 3–4. **Deliverable:** actionable diagnostics and measured adaptation.

### Diagnostics

- [ ] Gather statistics through public local/remote track stats APIs. Supported fields vary by browser; emit `unavailable` rather than fabricated zero values. References: [LocalVideoTrack](https://docs.livekit.io/reference/client-sdk-js/classes/LocalVideoTrack.html), [RemoteVideoTrack](https://docs.livekit.io/reference/client-sdk-js/classes/RemoteVideoTrack.html).
- [ ] Correlate statistics with current publication/track IDs and encoding RIDs/SSRCs. Exclude ended entries; aggregate active layers for total publisher upload without double-counting repair traffic.
- [ ] Collect capture/encoded/received dimensions, FPS, actual bitrate, codec, quality-limitation reason, frame drops/freezes, encode/decode timing where exposed, RTT, loss, and jitter-buffer delay. Inspect selected transport and relay protocol where accessible. Reference: [WebRTC statistics](https://www.w3.org/TR/webrtc-stats/).
- [ ] Label RTT as browser-to-SFU network RTT, not publisher-to-viewer video latency. Use a separate visual timing experiment for glass-to-glass latency.
- [ ] Poll without overlapping asynchronous runs; clear polling and listeners on room disposal. Keep a bounded ring buffer (for example five minutes at one-second intervals).
- [ ] In the dedicated benchmark harness, persist bounded telemetry chunks throughout the run as specified in Section 14. The production five-minute ring buffer alone cannot preserve a sixty-minute benchmark.
- [ ] Provide an explicit diagnostics export containing profile, browser/version, connection state, publication IDs, and metrics. Exclude tokens, credentials, raw SDP, candidate IP addresses, and room-link capabilities from shared exports.
- [ ] Keep the normal interface concise; detailed transport information belongs in an optional diagnostics view/export.

### Adaptive delivery

- [ ] Establish single-representation full-quality acceptance before enabling adaptation.
- [ ] Start with at most two simulcast representations: the chosen top profile and a thumbnail layer, initially around 960×540 at up to 15 fps and 0.6 Mbps. Treat this lower-layer choice as a trial; verify SDK support, actual layer count, and readability. For the text profile, a lower thumbnail frame rate may be suitable.
- [ ] Configure screen-specific simulcast layers rather than relying on camera defaults. Inspect actual outgoing encodings; a hidden extra layer or backup codec changes the bandwidth budget.
- [ ] Enable `adaptiveStream` and `dynacast` after verifying attachment and lifecycle behavior. Do not simultaneously add a competing manual layer controller.
- [ ] Test thumbnail -> spotlight -> fullscreen promotion. When capacity permits, the selected screen must promptly receive its higher-quality representation.
- [ ] Verify hidden video pauses/resumes without affecting publication state or screen audio. With all nine videos visible, all nine must continue to receive video.
- [ ] Provide a reproducible diagnostic/benchmark configuration with adaptation disabled and highest-quality delivery requested. Do not use thumbnail results to claim full-quality capacity.

Two layers make the illustrative publisher budget approximately 4.6 Mbps, not 4 Mbps. With ten publishers and all viewers on the top layer, media ingress is approximately 46 Mbps and egress remains approximately 360 Mbps, excluding audio/overhead/repair. Layer use, paused layers, and codec behavior change actual totals. References: [quality and simulcast](https://docs.livekit.io/transport/media/advanced/) and [RoomOptions](https://docs.livekit.io/reference/client-sdk-js/interfaces/RoomOptions.html).

**Gate:** diagnostics can distinguish capture limitation, encoder CPU limitation, bandwidth adaptation, and requested subscription quality where the browser exposes those data. Adaptive delivery reduces measured traffic in thumbnail/focus tests and restores detail on promotion; full-quality benchmark mode remains available to the test harness.

## 10. Phase 6 — Single-VPS deployment and mesh removal

**Dependencies:** Phases 1–5; infrastructure files can be prepared earlier. **Deliverable:** reproducible production stack and deployment runbook.

### Production topology

Use one VPS with application, LiveKit, and TLS routing containers. Prefer host networking for the SFU on Linux. Bind application/internal APIs to loopback or otherwise restrict them to the local stack. Do not assume Compose `ports` entries protect a service using host networking; verify listening addresses and both host/provider firewalls.

Use separate public names, for example:

- `share.example.com` — web application and join endpoint.
- `rtc.example.com` — LiveKit HTTPS/WSS signaling.
- `turn.example.com` — TURN/TLS.

For HTTPS and TURN/TLS on one public IPv4 address and TCP 443, use the official LiveKit VM generator's compatible Caddy/L4 routing arrangement, adapted to include the application host. Pin the required proxy build/modules and generated configuration. Standard HTTP reverse proxying alone cannot route TURN/TLS. Do not configure two processes to independently bind public TCP 443.

Start with the documented UDP range to reduce configuration novelty; UDP mux is an optional later simplification after testing.

| Public port | Purpose |
|---|---|
| TCP 80 | HTTP redirect/certificate issuance as configured |
| TCP 443 | Application HTTPS, LiveKit WSS, and TURN/TLS through the selected TLS routing topology |
| TCP 7881 | Direct ICE/TCP fallback |
| UDP 50000–60000 | Direct WebRTC media |
| UDP 3478 | Integrated TURN/UDP |

Internal application TCP 3000, LiveKit API TCP 7880, TURN TLS backend ports, and metrics endpoints must not accidentally become public. Advertise reachable public media addresses; handle public/private IP mappings according to the VPS provider.

Deployment references: [VM setup](https://docs.livekit.io/transport/self-hosting/vm/), [deployment](https://docs.livekit.io/transport/self-hosting/deployment/), and [ports/firewall](https://docs.livekit.io/transport/self-hosting/ports-firewall/). Verify configuration against pinned releases rather than blindly using current examples.

### Tasks

- [ ] Supply templates with placeholders, explicit secret-loading/rendering instructions, restrictive permissions for generated secret files, and certificate persistence/renewal behavior. Compose variable expansion does not automatically substitute variables inside mounted YAML files.
- [ ] Remove optional Redis/Ingress/Egress/SIP components if present in generated examples and not needed by this deployment.
- [ ] Set restart policies, bounded logs, graceful termination behavior, and health checks that distinguish process health from actual media connectivity.
- [ ] Enable private metrics/small operational summaries for CPU, memory, NIC traffic/drops, participants, publications, subscriptions, and connection failures. A full monitoring stack is optional.
- [ ] Verify the effective ten-participant default and supported codecs after configuration rendering.
- [ ] Document DNS, external IP, firewall, secrets, installation/build/start commands, health checks, log inspection, and certificate-renewal verification.
- [ ] Remove custom WebSocket signaling, in-memory peer room maps, `/config` TURN credentials, mesh SDP/ICE code, old stats selectors, and the direct `ws` dependency after the new path passes integration tests.
- [ ] Update README architecture, quality controls, bandwidth expectations, local startup, and deployment documentation. State the SFU trust boundary and remaining browser audio limitations.
- [ ] Update `render.yaml` for an application-only deployment with `npm ci && npm run build` and new server configuration if retaining this alternative. The default production runbook must use the single VPS; Render's existing web-service blueprint does not deploy the media server.

**Gate:** a fresh deployment can join/share across separate networks over UDP and through TURN/TLS with UDP blocked. Certificates are trusted, reconnect works, credentials stay server-side, and no old mesh path remains in the delivered application.

## 11. Phase 7 — Verification matrix and release gates

**Dependencies:** preceding phases. **Deliverable:** `docs/VALIDATION.md` with commands, results, artifacts, and remaining limitations.

Execute the realistic benchmark protocol in **Section 14** as part of this phase. It defines the physical setup, workloads, comparisons, measurement methods, evidence requirements, and limits on what synthetic tests can establish. Build the reusable harness alongside Phases 0 and 5 so baseline and SFU measurements use the same definitions.

### Automated checks

Implement tests that verify externally meaningful behavior:

| Area | Required checks |
|---|---|
| Join API | Invalid input, oversized body, wrong method/type, sanitized names, identity uniqueness, rate-limit expiry, token signature/expiry/grants, missing configuration |
| Actual SFU access | Wrong room, expired token, forbidden publish source, ordinary room joining; eleven concurrent joins admit no more than ten |
| Share lifecycle | Capture cancellation, duplicate click, stop during pending publish, ended track, audio-only failure, failed video publish, terminal disconnect, cleanup exactly once |
| Playback | Audio/video arrival order, late join, unpublish vs unsubscribe, name changes, no duplicate audio/tile after reconnect |
| Profiles | Effective capture/publish settings, supported/unsupported in-place changes, no accidental capture stop during republish |
| Diagnostics | Counter reset/track replacement, active-layer aggregation, bounded storage, no overlapping polls or leaked timers |
| Browser integration | Two or more actual SDK clients publish/receive moving test tracks through real LiveKit; assert received frames/dimensions, not merely DOM existence |

Use synthetic canvas/audio tracks in test-only fixtures for deterministic publication tests. Those tests do not prove `getDisplayMedia()`, system audio, browser permission behavior, hardware encoding, or real-device capacity. Test those manually with real capture. Keep test injection paths out of production behavior.

Example script contract to implement and document:

```sh
npm ci
npm run build
npm test
docker compose -f compose.dev.yaml up -d
npm run test:integration
npm run test:browser
```

The agent must provide exact prerequisites and commands that match the files it actually creates. CI should run fast deterministic tests/build; SFU integration tests may run in a suitable separate job. Avoid relying on a headless container to validate GPU or system-audio behavior.

### Manual and load scenarios

- [ ] One publisher/one viewer, then one publisher/nine viewers: compare actual sender upload and encoding load.
- [ ] Ten publishers/ten participants, each viewing nine remote screens, for at least 60 minutes on representative real devices.
- [ ] Repeat with adaptation disabled and highest-quality delivery requested; separately report ordinary adaptive-grid results.
- [ ] Exercise grid, spotlight, focus, fullscreen, all profile changes, local mute/volume, names, and mobile viewing.
- [ ] Test desktop Chrome/Edge screen capture and supported audio; Firefox/Safari receive/capture where available. Publish an explicit compatibility matrix rather than universal browser claims.
- [ ] Test UDP allowed, UDP blocked/TURN-TLS, added latency, controlled 1–3% loss, and bandwidth reduced below the selected profile. Record where impairment is introduced; test on dedicated environments.
- [ ] Test application-server restart, SFU restart, temporary Wi-Fi interruption, reconnect after the original token expiry, and terminal rejoin.
- [ ] Repeat 50 start/stop cycles and profile switches; inspect active track counts, audio elements, subscriptions, listeners, memory trend, and capture indicators.
- [ ] Confirm the eleventh participant receives a comprehensible room-full error and a vacated slot can be reused.
- [ ] Use the LiveKit load tool on separate load-generator hosts for server forwarding capacity. Verify its media profile and subscription behavior match the intended test; default synthetic presets are not equivalent to ten 1080p screen publishers.

Reference: [LiveKit benchmarking](https://docs.livekit.io/transport/self-hosting/benchmark/). Synthetic server tests and real-browser tests answer different questions. A ten-browser test on one laptop measures that laptop's contention rather than ten independent endpoint capacities.

### Provisional quantitative acceptance targets

These are proposed engineering gates, not measured facts or previously agreed service guarantees. Record any adjustments and their evidence; do not silently lower gates to obtain a pass.

Reference conditions: actual 1920×1080 source, Balanced profile, supported desktop browsers, client-to-SFU RTT at most 50 ms, no injected loss, and at least approximately 10 Mbps usable upload/50 Mbps download per client. Check shared household/Wi-Fi bottlenecks even when individual speed tests appear adequate.

| Gate | Proposed acceptance |
|---|---|
| Capture/quality baseline | After warm-up, the controlled moving 1080p30 scene is encoded/received at the intended dimensions without persistent unexplained downscaling; sustain at least 25 fps on the reference devices. Assess text readability separately. |
| End-to-end latency | Measure glass-to-glass latency with a shared visual timing reference or accounted clock synchronization; target p95 at or below 500 ms under reference conditions. RTT is not a substitute. |
| Full all-to-all load | Ten participants, ten publications, ninety remote video subscriptions, no unexpected disconnects or sustained freezes during the 60-minute test. All nine remote streams must be active per viewer. |
| Publisher fan-out | At fixed representation/profile with adaptive pausing disabled, upload stays approximately independent of viewer count, allowing repair/feedback variation. It must not grow by another full video bitrate per viewer. |
| Layer accounting | Active outgoing layers/codecs match configuration; total publisher bitrate is explained by those layers plus audio/overhead. |
| Server headroom | During target load, aim for sustained CPU below 70% of allocated capacity, memory below 6 GB, and each network direction below roughly 700 Mbps, with no sustained NIC drops. Inspect per-core saturation and vCPU steal as well. |
| Recovery | Recover from a brief network interruption within approximately 15 seconds after connectivity returns, without duplicate media; terminal failures produce an actionable state. |
| Layer promotion | Under adequate bandwidth, a selected/fullscreen video receives the higher representation within approximately 3 seconds. |
| Resource stability | No monotonic growth in active tracks, tiles, timers, or listeners over repeated cycles; investigate retained memory rather than assuming garbage collection is immediate. |

The one-representation mathematical reference remains 40 Mbps SFU ingress and 360 Mbps egress at 4 Mbps per source, before audio and overhead. A bitrate ceiling is not a minimum traffic expectation. Worst-case forwarding tests must use content/load that actually exercises the target rate.

At 360 Mbps egress, a one-hour run sends approximately 162 GB before overhead. Record provider transfer allowance and test duration. A good synthetic result is insufficient if real browsers fail the quality gate.

## 12. Phase 8 — Rollout, rollback, and completion

**Dependencies:** functional/security gates pass; release quality/capacity evidence is available or explicitly scoped as pending.

- [ ] Prepare a versioned application image, pinned SFU/proxy images, rendered configuration instructions, and the validation report.
- [ ] Deploy to a separate staging hostname first when deployment is authorized. Run the same reference content and browser matrix used for baseline.
- [ ] Keep the previous application release/configuration available. Record its eight-person limit and mesh bandwidth behavior as rollback limitations.
- [ ] Cut over during a room restart window. Existing mesh sessions cannot be transferred into an SFU room transparently. Have all participants reload the same application release.
- [ ] Prevent stale HTML/bundle mismatches with correct cache policy or versioned assets. Verify joins from a browser with the previous page cached.
- [ ] Observe join failures, reconnections, actual dimensions, freezes, endpoint load, and server/network headroom after cutover.
- [ ] Roll back on persistent join/capture failures, unresolved severe quality regression, or server saturation. Restore the previous artifact and configuration, restart rooms, and preserve redacted evidence for diagnosis. Do not operate mixed mesh/SFU clients under one room link.

Completion checklist:

- [ ] Ten-user admission and all-to-all SFU distribution are implemented and tested.
- [ ] No application-level mesh media distribution remains.
- [ ] Capture/audio/layout behavior is preserved or intentional differences are documented.
- [ ] Low-quality symptom has an evidence-backed diagnosis and before/after results, or is explicitly unresolved.
- [ ] Single-stream quality and ten-user capacity are both validated; adaptive thumbnail delivery is reported separately.
- [ ] Section 14's physical-device acceptance runs, per-stream results, measurement coverage, and uncertainty are included in the benchmark report; any missing runs are labeled NOT RUN.
- [ ] Dependencies, container versions, configuration, build scripts, tests, deployment, and rollback are reproducible.
- [ ] No committed secrets or credentials in browser bundles/diagnostic artifacts.
- [ ] Final handoff lists changed files, test commands/results, versions, deployment status, measurements, and remaining limitations.

## 13. Suggested execution order and checkpoints

| Checkpoint | Main change | Required evidence before proceeding to its dependent work |
|---|---|---|
| 1 | Baseline report and version choices | Observed baseline or explicit access limitations |
| 2 | Build, local LiveKit, join API | Reproducible build; valid scoped admission; enforced room cap |
| 3 | SDK room, capture, publishing/playback | Real two-browser video/audio through SFU; lifecycle cleanup |
| 4 | UI integration and quality profiles | Preserved controls; measured one-to-one quality |
| 5 | Diagnostics and adaptive delivery | Actual layer/bitrate accounting; fullscreen promotion |
| 6 | Production packaging and mesh removal | Fresh-deployment connectivity including TURN/TLS |
| 7 | Load/compatibility validation | Section 14 physical-device runs, matched comparisons, per-stream quality/latency results, and independent server-capacity evidence |
| 8 | Authorized cutover and handoff | Observed release health; usable rollback procedure |

Start implementation at Phase 0. Do not spend time optimizing mesh negotiation or building a new signaling service that LiveKit will replace. When a gate fails, fix the observed problem or document the unavailable prerequisite; never present an unmeasured quality improvement as a completed outcome.

## 14. Benchmark strategy: reproduce real screen-sharing sessions

**Objective:** establish that the deployed application works for ten people simultaneously capturing real applications and watching nine remote screens, including on ordinary consumer hardware and networks. Demonstrate that the reported low-quality behavior improved with observable evidence, and identify the conditions under which quality still degrades.

This section adds executable benchmark requirements to Phase 7. It does not authorize infrastructure purchases or run tests as part of writing this plan. Use available equipment first and list missing prerequisites explicitly. The final physical-device run is required before claiming realistic ten-user validation; fewer devices or synthetic replacements produce a partial result.

### 14.1 Evidence levels and what each proves

| Level | Setup | What it establishes | What it cannot establish |
|---|---|---|---|
| 1 — SFU forwarding | LiveKit load tool or equivalent, generators on machines separate from the VPS | Server packet/crypto/forwarding capacity, ingress/egress and connection behavior | Browser capture, real encoder/decoder load, audio fidelity, or visible quality |
| 2 — Repeatable browser lab | Headed browsers rendering actual source windows and using `getDisplayMedia()`; independent machines preferred | Repeatable full browser pipeline, lifecycle, profiles, layer selection, regressions | Real-user hardware/network coverage if using VMs, shared hosts, automated picker flags, or synthetic content |
| 3 — Physical acceptance | Ten separate representative computers, normal browser builds, real capture picker, real applications, deployed HTTPS/WSS/TURN | End-user quality, actual encoding/decoding, thermal effects, network and audio behavior at target scale | Conditions and devices outside the recorded matrix |

Passing Level 1 cannot substitute for Levels 2–3. Ten tabs, browser contexts, containers, or VMs on one workstation are not ten independent client devices. GPUs, CPU, memory, uplink, and browser process resources may be shared even when identities differ.

Inspect the selected load tool's actual participant identities and subscriptions. Flags for ten publishers and ten subscribers may create twenty separate participants rather than ten simultaneous publish/subscribe clients. Do not relax the room limit or accept that topology as the required workload. Use a combined-role generator if available; otherwise label the tool run as an isolated server-capacity experiment and validate the exact topology with browsers. LiveKit's documented sample load uses 720p clips, simulcast, and synthetic audio; record any mismatch with the target. Reference: [LiveKit benchmarking](https://docs.livekit.io/transport/self-hosting/benchmark/).

### 14.2 Physical setup and run manifest

- [ ] Use the intended VPS provider, region, instance type, CPU allocation, public IP, Docker networking, certificates, proxy, and TURN configuration. Do not replace it with a faster LAN server for release acceptance.
- [ ] Prefer the actual ten participants' machines. If unavailable, select a documented mix: for example three lower-powered/integrated-GPU laptops, five typical laptops/desktops, and two higher-powered systems. These counts are a fallback sampling choice, not a claim about the user population.
- [ ] Run one participating browser session per physical computer for Level 3. Each of the ten must both publish a screen and render nine remote videos. Extra mobile receive-only tests replace a participant and are reported as a separate topology, not ten concurrent screen publishers.
- [ ] Include wired and ordinary Wi-Fi clients across at least three independent Internet access links where feasible, with the actual users' locations preferred. A shared Wi-Fi lab run is useful but must be labeled; all clients sharing one uplink can become a different bottleneck.
- [ ] Record CPU, GPU/driver, RAM, OS, browser/version, hardware-acceleration setting, exposed encoder/decoder implementation, monitor resolution/refresh rate, OS display scaling, browser zoom, viewport, power mode, and whether the device is on mains or battery. Do not assume hardware acceleration just because it is enabled.
- [ ] Use normal foreground rendering with windows open and visible. Record tab visibility, minimized windows, screen lock, and sleep events. Avoid remote-desktop sessions that change the GPU/display path unless that is the explicit test case.
- [ ] Separate the captured source from the viewing application. Prefer an application window/tab or a second monitor for source content, so whole-screen capture does not recursively include the nine remote tiles. Include a deliberate whole-monitor test for platforms where system audio depends on that capture mode.
- [ ] Verify source resolution and cadence before sharing. A source application producing 15 fps cannot validate a 60-fps capture target. Record application/game frame rate and settings with sharing off and on.
- [ ] Use the existing join endpoint, normal room admission, actual share button, and browser picker. Do not inject tracks or bypass tokens in Level 3. The browser's capture workflow requires user participation/activation; pause the harness at that step and resume once the selected surface is verified. Reference: [Screen Capture specification](https://www.w3.org/TR/screen-capture/).

Store one immutable manifest per run: run ID; UTC date; application commit/build; SDK/server/proxy versions; sanitized configuration hash; scenario/seed; participant aliases and device/network groups; source fixture IDs/hashes; capture type; requested and actual capture/publish settings; active layers/codecs; layout/visibility; warm-up and measured intervals; and known deviations. Keep credentials and real room-link capabilities out of the manifest.

### 14.3 Workloads: real capture of representative content

Build a lightweight source page/window under `test/fixtures/screenshare/` with deterministic content and frame/event identifiers. Display that source, then capture it through the application's real `getDisplayMedia()` path. Generating the source with HTML/canvas is acceptable; publishing `canvas.captureStream()` directly bypasses capture and remains a lower-level integration test.

| Workload | Source and behavior | Quality question |
|---|---|---|
| Static detail | Editor/document with known 12/16/24-pixel text, thin lines, diagrams, and light/dark regions; fixed zoom | Are details readable without unnecessarily high bitrate? |
| Desktop interaction | Repeatable scrolling, selection, cursor movement, dragging/resizing windows, and slide changes | Does text recover quickly after movement? Is interaction responsive? |
| High motion | Actual intended game with repeatable replay/benchmark, plus a documented licensed/local video clip as a repeatable alternative | Can capture and encoding coexist with real GPU/CPU demand? Are motion and fine detail usable? |
| Bursts | Transitions from still content to motion, scene changes, and window/fullscreen switches | How do keyframes, bandwidth estimation, and layer changes affect stalls and recovery? |
| Screen audio | Non-silent local audio with periodic identifiable clicks and synchronized visual flashes | Is audio present once, free of feedback/duplication, and synchronized acceptably? |

Use both a mixed session (for example six game/motion sources, two browser/video sources, two text sources) and an all-motion stress session. Use deterministic staggered playback offsets so ten identical simultaneous scene cuts do not accidentally become the only workload. Run a separate synchronized-start/scene-change case to expose bursts.

For the physical mixed session, each participant should perform ordinary interactions while the nine-video grid remains visible, then rotate through spotlight/focus/fullscreen. Document what is genuinely feasible on single-monitor devices. Capture real user impressions alongside metrics using a short rubric: text legibility, motion smoothness, perceived delay, freezes, audio, and impact on the shared application.

At least one run must include all ten publishers with available screen audio. Test listening controls and audio capture isolation, especially whole-monitor/system audio: mute/solo playback during listening checks while keeping required media delivery active. If the browser cannot exclude application playback from captured audio, document the limitation and use a suitable source/audio routing configuration; do not allow an unnoticed feedback loop to define the benchmark.

### 14.4 Fair before/after comparisons

Run two kinds of comparison and keep their conclusions separate:

1. **Product outcome:** current released mesh defaults versus proposed SFU defaults, using the same machines/content. This answers whether the user experience improved, including the new quality policies.
2. **Architecture isolation:** mesh and SFU with matched capture resolution, frame rate, codec where possible, and per-stream bitrate ceiling, with single representations and adaptation disabled. If the mesh UI cannot express the matched profile, use a clearly labeled benchmark-only configuration on an isolated baseline build; do not change the historical production release. Document any unmatched factors.

Compare participant counts supported by both systems: two, five, and eight. The current eight-person cap must remain visible in the report; the ten-person SFU test has no unchanged-mesh equivalent. One-to-one results isolate the current quality problem; one-to-many results expose publisher fan-out; all-to-all results expose combined encode/decode load.

For matched short runs, alternate AB/BA order, use fresh room sessions, reset source playback, and repeat at least three times. Record thermal state, background activity, and changing network conditions. Compare delivered quality alongside bitrate: lower upload achieved by sending blurry video is not a successful bandwidth improvement.

### 14.5 Required scenario schedule

Prepare scenario definitions in the harness; these are test procedures to implement, not existing commands.

| ID | Scenario | Minimum execution and evidence |
|---|---|---|
| B01 | One publisher/one viewer, moving detail and text | Two-minute warm-up, ten-minute measurement, three matched repeats; reproduce/diagnose low resolution |
| B02 | One publisher with 1, 4, 7 viewers; SFU also 9 | Hold each stage at least five minutes after stabilization; measure upload and source encode load; repeat key endpoints three times |
| B03 | All-to-all at 2, 5, 8 participants | Ten measured minutes per topology after warm-up; matched baseline/SFU comparisons; three short-run repeats |
| B04 | Ten publishers, nine remote videos each, full-quality delivery | Five-minute warm-up, sixty uninterrupted measured minutes on ten real devices; single representation/adaptation disabled; moving content and supported audio |
| B05 | Ten publishers, production adaptive configuration | Five-minute warm-up, sixty measured minutes; include grid, spotlight, focus, fullscreen and ordinary source interaction; inspect all ninety subscriptions during all-visible grid segments |
| B06 | Codec/profile/capture compatibility | Balanced, Text, Motion; tab/window/monitor where supported; targeted ten-minute runs; test actual capture audio and fallback behavior |
| B07 | Connectivity and network impairment | Normal UDP, ICE/TCP, TURN/TLS; the matrix below; clear before/during/after event intervals |
| B08 | Lifecycle and recovery | Join burst, late join, eleventh join, leave/rejoin, 50 start/stop/profile cycles, app/SFU restart, brief client-network outage |
| B09 | Server forwarding limit | Independent generators; exact measured traffic/layers; ensure generators have headroom and are not using the SFU host |

Repeat B04/B05 for material changes to media configuration, SDK/server version, or bottleneck fixes. For release confidence, perform a second physical acceptance session at a different time/day if equipment and transfer budget permit; explicitly record whether this repeat occurred. Avoid running the full Cartesian product of every browser/profile/network setting: use B01/B06 for broad compatibility, then the representative target mix for long acceptance runs.

Measure warm-up separately rather than discarding join/publish/startup failures. Start the steady-state clock only when all intended publications and subscriptions exist, but record every failure to reach that point. Unplanned disconnects and missing intervals remain failures/gaps, not reasons to shorten the measured window silently.

### 14.6 Network realism and controlled impairment

Collect an unshaped real-network run first. Apply reproducible impairment on a dedicated client/gateway/network namespace with an explicit restore procedure, outside production users' traffic. Never apply a global VPS shaping rule that also disrupts unrelated services or the test controller. Distinguish added one-way delay from total RTT and validate the effective bandwidth/delay/loss rather than trusting configuration alone.

| Case | Procedure | Expected observation |
|---|---|---|
| Reference | Unshaped adequate links, recorded RTT/jitter | Full-quality gate under its stated reference conditions |
| Constrained publisher | Reduce one client's total media uplink from 10 to 5 to 2 Mbps, then restore; hold each step about three minutes | Adaptation and recovery; impact on all viewers of that publisher |
| Constrained receiver | Cap one participant's aggregate downstream at 15 then 5 Mbps, then restore | That viewer's subscriptions adapt; other viewers should retain available quality |
| Delay/jitter | Add 50 ms per direction, then a documented jitter distribution, in separate runs | Queueing/latency changes with the added RTT accounted for |
| Loss | Independent random 1%, then 3% loss; separately a documented short burst-loss pattern | Repair overhead, freezes, audio continuity, and recovery |
| ICE/TCP | Block relevant media UDP while allowing direct SFU TCP | Selected TCP path verified; UDP blocking alone does not prove TURN/TLS |
| TURN/TLS | Prevent direct UDP and ICE/TCP media paths while permitting signaling and the configured TURN/TLS route | Actual relay/TLS path confirmed by candidate statistics and/or server evidence |
| Real Wi-Fi/shared access | Ordinary wireless users, optionally ordinary concurrent browsing/downloads with recorded timing | Behavior under realistic contention and asymmetry |
| Outage | Five-second client connectivity loss, then restore | Recovery time, publication restoration, no duplicated audio/tiles |

Apply caps to total client traffic for the scenario, not independently to each of the nine streams. Begin with one impaired client; add a separate multi-client impairment case after diagnosis. Do not combine all impairments at once and then attribute the outcome to one cause.

Below-capacity cases are adaptation tests: the 1080p30 full-quality target is not required when a receiver has only 5 Mbps for nine streams. Report readability, stalls, quality recovery, and whether one poor subscriber unnecessarily degrades healthy subscribers. Verify direct/relay protocol for every scenario; do not infer it from firewall intent or the UI's generic "relay" label.

### 14.7 Measurement methods and artifact contract

Implement the harness incrementally:

- `tools/benchmark/scenarios/`: versioned scenario definitions, content seeds, timing, participant roles, requested layers and network conditions.
- `tools/benchmark/`: runner/collector and offline report generation using simple scripts and existing test infrastructure. Keep control/collection off the media VPS where feasible. The harness may automate UI clicks and timed layout changes after capture approval; it must not replace the application media path.
- `test/fixtures/screenshare/`: displayed source workloads with frame/event IDs and known text, not a separate streaming implementation.
- `docs/BENCHMARK_RUNBOOK.md`: exact setup, picker steps, role assignment, measurement calibration, commands, artifact import and teardown.
- `benchmark-results/<run-id>/`: manifest, per-device compact NDJSON metrics, events, server metrics, selected source/receiver samples, and machine-readable plus Markdown summaries. Ignore raw runs in Git; retain small sanitized summary evidence in documentation.

Provide script entry points such as `benchmark:prepare`, `benchmark:run`, and `benchmark:report`, with help and schema validation. These are proposed names; document the implemented command syntax and required environment. A missing participant, fixture, metric file, or verified scenario condition must be surfaced as incomplete evidence.

**Telemetry:** collect roughly one-second deltas for media/network statistics and one-to-five-second endpoint/server resource measurements. Persist chunks throughout the run using a test-only collector or per-device storage/export; preserve the entire measured interval without an unbounded in-memory array. Record missing chunks, dropped samples, clock jumps, and collector disconnections. Do not add a public production telemetry-upload endpoint merely for this benchmark.

Use a common sample envelope:

```text
runId, scenarioId, participantAlias, sourceAlias, publicationId, encodingId
monotonicTimestamp, utcTimestamp, intervalMs, event/phase, visibility, requestedLayer
captureSize/fps, encodedSize/fps, receivedSize/fps, codec
mediaBytesDelta, repairBytesDeltaIfSeparate, packetLossDelta, RTT/jitter
qualityLimitation, freeze/pauseCounters, renderedFrameCounter, audioConcealment
metricAvailability, connection/transportState
```

Map the selected browser/SDK's counters carefully: some totals already include retransmissions. Do not add a subset counter twice. Use deltas with actual elapsed time and handle track/SSRC replacement. Keep browser media-byte rates, SFU transport rates, host NIC rates, and billed transfer separate. Reconcile discrepancies using audio, layers, repair, headers, and relay topology; do not expect exact equality.

Collect per-device browser/process CPU, memory, GPU encode/decode utilization where tools expose it, temperatures/throttling where available, and source-application performance. On the VPS, collect total/per-core CPU, steal time, memory, network bytes/packets/drops and relevant LiveKit room/track metrics. Record unavailable GPU metrics rather than treating them as zero.

Measure instrumentation overhead using a short run with collection enabled/disabled. Avoid full-frame screenshot capture or extra local video recording on all clients throughout the load test; that can introduce another encoder/GPU workload and change the result. Use brief samples or external cameras for visual evidence.

### 14.8 Latency, freezes, and visible quality

**Screen-to-screen latency:** use a source with a changing frame/event identifier. For a calibrated sample, film the source display and receiving display together with one external camera, preferably at 120 fps or faster when available. Two separate client computers can be co-located for this measurement while their media still traverses the real public SFU; record that network arrangement. Count camera frames between the same visual transition on both displays, and report camera frame period, display refresh rate, rolling-scan ambiguity, and sample count. Include different source/receiver device classes and both UDP and TURN paths.

For geographically separate devices, use embedded source timestamps/frame IDs with a documented clock-offset/drift calibration and uncertainty bound. NTP being enabled does not establish sufficient clock accuracy by itself. Do not subtract unrelated `performance.now()` values between machines or use RTT/2 as a screen-to-screen measurement. If clock uncertainty is too large, mark absolute latency unavailable for that pair and retain other quality evidence.

Collect at least 100 identifiable transition samples per latency test condition across its measured period where practical. Report p50/p95/p99, maximum, sample count, and uncertainty; a p99 from a small sample is descriptive, not a reliable population guarantee. Document which source/viewer pairs were actually instrumented; do not imply all ninety paths had physical latency measurements.

Browser frame callbacks can support frame-progress and composition-time measurements, but they are not proof of the moment pixels appear on the physical monitor. Treat browser-estimated capture timestamps as estimates and calibrate against the external method. Reference: [video frame callback specification](https://wicg.github.io/video-rvfc/).

**Freeze detection:** combine browser freeze/pause counters, frame progression, and the known moving source. An unchanged source image is not a freeze. A source that continues advancing while a visible receiver stops advancing is a potential stall. Separate intentional hidden-video suspension from unwanted stalls. Detect a stream that never resumes through a live watchdog; do not rely exclusively on counters that update after the next rendered frame. Use the browser's defined metrics as available and label any custom stall threshold separately. Reference: [WebRTC statistics](https://www.w3.org/TR/webrtc-stats/).

**Resolution and readability:** compare source/capture dimensions, encoded dimensions, received dimensions, and displayed tile size. A high-resolution stream reduced to a small grid tile is not the same defect as a low-resolution encoded stream. For text checks, use known fixture text and aligned source/received samples at native scale and intended fullscreen size; record whether the same text is legible. OCR character error against the known text can supplement human assessment, with font size, scaling, and OCR method recorded. Do not stretch screenshots and call the result codec degradation.

**Motion quality:** compare short aligned excerpts/frame samples of the repeatable moving source. Optional SSIM/VMAF-style offline scoring requires matching frames, scale, and color handling; it does not replace latency, freeze, or readability measurements. These metrics and local test artifacts do not require deploying a server recording/transcoding service.

**Audio:** use synchronized visual flashes/clicks and brief receiver recordings or an external camera/microphone to check relative A/V timing. Report whether audio was actually captured, subscribed, played, muted, duplicated, or concealed. Silence packets from a load generator are not proof of working screen-audio capture/playback.

### 14.9 Per-stream reporting and decision rules

Produce a ten-by-ten source/viewer matrix with the diagonal excluded. For each of the ninety intended video deliveries, report availability, active duration, actual resolution distribution, frame progress/FPS, bitrate, freezes/stalls, selected quality and measurement gaps. Show receiver and publisher totals plus the worst affected devices/pairs; a room-wide average must not conceal one unusable participant.

For reference full-quality runs, add these provisional operational definitions to the earlier gates:

- All ten clients must maintain their intended publication and nine active remote videos during the steady-state window. Validate both SFU subscription state and advancing received/rendered content; connection counts alone are insufficient.
- For a verified 1080p30 moving source under reference conditions, target intended received resolution and at least 25 fps in at least 95% of valid five-second windows **per path**. Use a separate profile-specific target for Text/Motion; exclude intentional source stillness only when documented, not by discarding poor results.
- Define an unwanted sustained stall for the moving fixture as at least one second without expected frame progress while the source advances. Target zero such stalls in the unimpaired reference run and report shorter/browser-defined freezes as well. Explain any measurement uncertainty or source-side stall.
- Preserve the p95 <= 500-ms latency target for actually measured reference paths, with uncertainty visible. A measurement whose uncertainty crosses the limit is inconclusive rather than an automatic pass.
- Require at least 99% expected one-second telemetry coverage per instrumented stream, with no unexplained gap longer than five seconds. Missing data is not zero loss or perfect quality. Reconstruct from independent evidence where possible; otherwise mark the affected gate inconclusive.
- Apply full-quality gates to the full-quality configuration; evaluate adaptive grids against their requested layers and promotion/recovery gates. Lower thumbnail resolution can be correct behavior.

These numerical thresholds are proposed test gates, not proven performance or promises across all networks. Report per-run results from repeats, variation, and outliers. Do not treat millions of correlated one-second samples as independent experimental repetitions or average per-stream percentiles into a purported global percentile.

For each failure, record the first limiting stage supported by evidence: source rendering, capture, encoder CPU, publisher uplink, SFU CPU/network, subscriber link, decoder, display/UI, or unknown. Fix one material variable and rerun the failed scenario plus any affected acceptance run. Do not raise the bitrate ceiling without showing that bandwidth/encoding can sustain it.

### 14.10 Cost control, completion, and handoff

Estimate transfer before scheduling the physical sessions. At a sustained 360 Mbps video egress, each measured hour is approximately 162 GB; B04 plus B05 could approach 324 GB before warm-up, audio, overhead, repair, repeats, or savings from adaptation. Calculate from actual configured/observed layers, establish the available transfer budget, and use short shakedown tests before long runs. Do not silently reduce active viewers or measured duration to fit a budget and still report full acceptance.

Required benchmark handoff:

- [ ] Reproducible harness, displayed fixtures, versioned scenario manifests, and the physical-device runbook.
- [ ] Baseline versus SFU product-outcome and matched-condition reports with unavailable comparisons clearly identified.
- [ ] Full-quality and adaptive ten-device session results, each with actual ninety-path coverage, hardware/network inventory, server headroom and endpoint impact.
- [ ] Calibrated latency evidence, readable source/receiver comparisons, motion/audio findings, and instrumentation/clock uncertainty.
- [ ] Network impairment and TURN-path verification, lifecycle/recovery results, resource trends, and transfer consumed.
- [ ] Per-gate PASS, FAIL, INCONCLUSIVE, or NOT RUN status, with raw artifact references and concise diagnosis.
- [ ] A deployment decision limited to the measured envelope: supported profiles, device/browser classes, typical links, room size, and known limitations.

If ten suitable devices or representative users are unavailable, finish the harness and lower-level tests, provide a precise operator checklist for the remaining session, and state **realistic ten-user acceptance NOT RUN**. Do not replace physical acceptance with a successful synthetic server benchmark.
