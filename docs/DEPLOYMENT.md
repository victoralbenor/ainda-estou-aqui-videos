# Deployment and rollback

The production candidate is one Linux VPS (4 vCPU / 8 GB / nominal 1 Gbps), with Docker Engine and Compose v2. Capacity is unverified. No deployment, DNS modification, paid load test or cutover has been performed. Obtain authorization before provisioning or cutting over.

The application, LiveKit and Caddy use host networking. Caddy alone owns TCP 443. Its pinned layer4 module routes by TLS SNI, terminates TLS, forwards HTTP/1.1 application/signaling traffic to loopback 3000/7880, and forwards decrypted TURN with PROXY v2 to 5349. LiveKit trusts PROXY headers only from loopback. This adapts the [official VM routing template](https://github.com/livekit/deploy/blob/main/generate/templates/caddy.go); a normal HTTP proxy cannot serve TURN.

Use three DNS A records (share, rtc, turn) pointing to the VPS IPv4. Do not publish AAAA records unless IPv6 candidates/routing/firewalls are also validated. Set `PUBLIC_IP` to the externally reachable IPv4; this template disables STUN discovery. Providers with NAT must map this address correctly. Certificates use Caddy automation and persist in the named `certificates` volume. Keep TCP 80 reachable for ACME HTTP challenge and inspect renewal before release.

From the repository root, after installing Docker via the provider's supported procedure:

```sh
cp deploy/.env.example deploy/.env
chmod 600 deploy/.env
# Edit real domains/IP and independent random alphanumeric API key/secret.
# Example local generation: openssl rand -hex 32 (never paste secrets into logs).
node --env-file=deploy/.env deploy/render.js
docker compose -f deploy/compose.yaml config --quiet
docker compose -f deploy/compose.yaml build
# Validate the exact custom Caddy build before starting public listeners:
docker compose -f deploy/compose.yaml run --rm --no-deps proxy validate --config /etc/caddy/caddy.json
docker compose -f deploy/compose.yaml up -d
curl --fail http://127.0.0.1:3000/health/live
curl --fail http://127.0.0.1:3000/health/ready
docker compose -f deploy/compose.yaml ps
docker compose -f deploy/compose.yaml logs --tail 100
```

`render.js` substitutes mounted YAML explicitly; Compose does not expand its contents. Rendered secret files are ignored, created with mode 0600 in a 0700 directory, and must remain readable to the SFU container. The application receives environment values through Compose. Never commit `.env`, rendered YAML, tokens, raw SDK logs, room links or raw benchmark runs. Caddy access logging is disabled; LiveKit uses warning-level operational logs. Review/redact diagnostics before sharing. Upstream logs can contain room identifiers; they belong on the private host.

Pinning: Node image `22.22.1-bookworm-slim`, SFU `v1.13.7`, Caddy `2.11.4` plus layer4 commit `1da0f2bd8fc82466b0a77656ac00c965b7a6bcb2`. The proxy Dockerfile builds that module explicitly. Before production, record actual registry image digests with `docker image inspect` and archive the built application/proxy images with the validation report; tag pins alone do not guarantee immutable registry content. Container builds and public certificates have not been tested in this workspace (Docker unavailable).

Firewall policy must exist at both provider and host. Permit inbound TCP 80/443/7881, UDP 3478 and UDP 50000–60000, plus tightly scoped administration. Deny external TCP 3000/7880/5349 and all metrics ports. Host networking ignores Compose port mappings. Inspect `sudo ss -lntup` and externally scan the denied ports; `bind_addresses` protects the API but must not be assumed to restrict every TURN/media listener. TURN allocation/relay ports and internal media routing must remain reachable within the host. Follow the [pinned server configuration](https://github.com/livekit/livekit/blob/v1.13.7/config-sample.yaml) and [firewall documentation](https://docs.livekit.io/transport/self-hosting/ports-firewall/).

Liveness proves only that Node responds. Readiness is a cached, bounded LiveKit room-service check plus bundle access. Neither proves ICE, TURN, frame delivery or capacity. The SFU process has no synthetic media healthcheck; verify it through the API and browser tests. Restart policies, graceful stop and 10 MB × 3 bounded logs are configured. For operational resource collection, use the benchmark host sampler over SSH and private room API snapshots. Do not expose unauthenticated Prometheus publicly. Record CPU/per-core/steal, RSS/memory, NIC bytes/packets/drops, participant/publication/subscription counts and join failures.

Before cutover, deploy to separate staging DNS. Confirm trusted certificates for all three names, ten-participant admission, real screen/audio capture, UDP, ICE/TCP and actual TURN/TLS relay statistics. UDP blocking by itself is not proof of relay. Verify certificate renewal with the persisted volume and firewall. Run B01–B09 as applicable; adaptation remains a later gated change. Do not authorize release from a successful HTTP health response alone.

Rollback artifact: pre-migration commit `fe28be6b9fa30f60b8cc3bcb3da6b8fa5df0b512`. Build/archive the previous app and its private TURN configuration in an isolated checkout before release; do not overwrite this worktree. The historical mesh supports eight participants and publisher upload grows with viewer count. Rollback requires a room restart and all users reloading the same release. Stop the SFU application candidate, restore the old artifact/configuration/proxy target and restart rooms. Preserve sanitized failure evidence. Do not run mixed mesh/SFU clients under one room link. Application HTML and bundle responses use `no-store` to avoid stale deployment mismatches.

`render.yaml` remains an application-only alternative. It requires a separately reachable SFU/API; its health endpoint does not deploy or validate media hosting.
