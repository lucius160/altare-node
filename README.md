# altare-node

A single-file, zero-dependency Node.js front door for running a self-hosted
network node inside constrained container hosting (no root, no SSH, one
public port). It was built for Altare's container platform, but nothing in
the code is Altare-specific: any environment that can run `node index.js`
and expose one TCP port works.

## Why

Container platforms that only give you a web console and one public port make
it awkward to run a personal node: there is no systemd, no package manager
guarantees, and the process has to bring up its own dependencies, survive
restarts with stable credentials, and recover on its own when a tunnel or
child process dies. altare-node does all of that in one file with no npm
dependencies.

## Features

- **VLESS + WebSocket node** — downloads and supervises Xray at runtime,
  proxies WebSocket upgrades from the public port to Xray on localhost.
- **Clash subscription endpoint** — serves a ready-to-import Clash/Mihomo
  subscription at a secret path (`/sub-<secret>`), generated from the
  current public host/port and tunnel hostname, so clients just refresh.
- **Second TLS entry via Cloudflare Tunnel** — starts a `cloudflared` quick
  tunnel for a 443/HTTPS entry point in case the direct plaintext port is
  blocked by the client network.
- **Tunnel watchdog** — probes the tunnel health endpoint every minute and
  restarts `cloudflared` after repeated failures, so a dead tunnel heals
  itself without manual intervention.
- **Streaming reverse proxy** — a secret-path reverse proxy with SSE-safe
  streaming passthrough, for reaching an upstream API whose CDN blocks the
  client's exit IP.
- **Fixed-address redirector** — a stable URL that 307-redirects to a
  rotating tunnel target, with the target updatable at runtime through a
  secret-authenticated endpoint.
- **Self-healing supervision** — Xray and cloudflared are supervised child
  processes that restart automatically on exit.
- **Stable identity across restarts** — the node UUID and path secret are
  generated once and persisted in `state.json`, so subscriptions keep
  working after container restarts.

## Quick start

```bash
git clone https://github.com/lucius160/altare-node.git
cd altare-node
PUBLIC_HOST=<your-public-host> PUBLIC_PORT=<your-public-port> node index.js
```

On first start the process downloads Xray and cloudflared into its own
directory, generates `state.json`, and logs the subscription URL. Import
that URL into Clash/Mihomo (or any client that accepts Clash subscriptions)
and select the node.

Requirements: Node.js 18+ (uses the built-in `fetch` and `crypto.randomUUID`).
No npm install step.

## Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `SERVER_PORT` / `PORT` | `8080` | Public port the front door listens on |
| `PUBLIC_HOST` | _(empty)_ | Public hostname written into the subscription |
| `PUBLIC_PORT` | value of `PORT` | Public port written into the subscription |
| `DISABLE_TUNNEL` | _(unset)_ | Set to `1` to skip the Cloudflare quick tunnel |

## Endpoints

| Path | Purpose |
| --- | --- |
| `/sub-<secret>` | Clash/Mihomo subscription (secret generated in `state.json`) |
| `/cdn-assets` | WebSocket upgrade path proxied to Xray (VLESS) |
| `/healthz` | Health check used by the tunnel watchdog |
| `/r-<secret>/...` | Streaming reverse proxy to the configured upstream |

## Security notes

- Treat `state.json` as a credential file: it contains the node UUID and
  the secret used in subscription and proxy paths. Do not commit it.
- The direct entry is plaintext HTTP/WebSocket. Prefer the Cloudflare
  Tunnel TLS entry when the client network allows it.
- This project is intended for a single operator running their own node.
  It is not a multi-user panel and has no user management.

## Status

Actively maintained by its primary maintainer and used daily in production
on a Singapore container node. Issues and pull requests are welcome.

## License

[MIT](LICENSE)
