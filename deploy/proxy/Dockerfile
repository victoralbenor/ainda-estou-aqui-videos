FROM caddy:2.11.4-builder AS builder
RUN xcaddy build v2.11.4 --with github.com/mholt/caddy-l4@1da0f2bd8fc82466b0a77656ac00c965b7a6bcb2
FROM caddy:2.11.4
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
