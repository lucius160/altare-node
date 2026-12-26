<div align="center">

# 🚀 altare-node

**One file. Zero dependencies. A whole self-hosted node in a container that gives you almost nothing.**

[![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](#)
[![Single file](https://img.shields.io/badge/size-1%20file-blue)](#)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

</div>

---

Got a free container with no root, no SSH, no systemd, and exactly **one** public port?
Most node setups just give up there. altare-node doesn't. 🚪

It's a tiny Node.js front door that bootstraps everything itself, keeps itself
alive, heals its own tunnels, and hands you a ready-to-import subscription.
You run one command. It does the rest. ✨

## 🎁 What you get

- 🛰️ **VLESS + WebSocket node** — downloads and supervises [Xray](https://github.com/XTLS/Xray-core) at runtime, proxies WebSocket upgrades from your one public port straight to it
- 📋 **One-click Clash subscription** — a secret-path endpoint serving a ready-to-import Clash / Mihomo config that always reflects the current host, port, and tunnel. Refresh and go
- 🔐 **Dual entry points** — direct port *plus* a Cloudflare Tunnel TLS entry on 443, so if your network blocks one door, the other is already open
- 🐕 **Tunnel watchdog** — probes tunnel health every minute and resurrects `cloudflared` when it dies. Dead tunnel? It fixes itself before you notice
- 🌊 **Streaming reverse proxy** — secret-path, SSE-safe passthrough for reaching upstreams whose CDN doesn't like your exit IP. Token streams flow through untouched
- 🔀 **Fixed-address redirector** — a stable URL that 307-redirects to a rotating tunnel target, updatable at runtime through a secret-authenticated endpoint. Point clients at the stable address once, never again
- ♻️ **Self-healing supervision** — every child process restarts itself on exit. Containers reboot, processes crash, tunnels get reclaimed — the node just comes back
- 🆔 **Stable identity** — UUID and path secret are generated once and persisted, so your subscription survives restarts instead of breaking every time the platform hiccups
- 📦 **Actually zero dependencies** — no `npm install`, no build step, no config files to babysit. One `index.js`, Node 18+, done

## ⚡ Quick start

```bash
git clone https://github.com/lucius160/altare-node.git
cd altare-node
PUBLIC_HOST=<your-public-host> PUBLIC_PORT=<your-public-port> node index.js
```

First boot downloads Xray + cloudflared, generates its identity, and logs
your subscription URL. Paste that URL into Clash / Mihomo, pick the node,
and you're surfing. 🏄

Born on [Altare](https://altare.gg) containers, but there's nothing
Altare-specific in the code — anywhere that runs `node index.js` and exposes
one TCP port is home.

## 🎛️ Configuration

| Variable | Default | What it does |
| --- | --- | --- |
| `SERVER_PORT` / `PORT` | `8080` | Port the front door listens on |
| `PUBLIC_HOST` | _(empty)_ | Public hostname written into the subscription |
| `PUBLIC_PORT` | value of `PORT` | Public port written into the subscription |
| `DISABLE_TUNNEL` | _(unset)_ | Set to `1` to skip the Cloudflare quick tunnel |

## 🗺️ Endpoints

| Path | What's there |
| --- | --- |
| `/sub-<secret>` | 📋 Clash / Mihomo subscription |
| `/cdn-assets` | 🛰️ WebSocket path proxied to Xray (VLESS) |
| `/healthz` | 💓 Health check (the watchdog's heartbeat) |
| `/r-<secret>/...` | 🌊 Streaming reverse proxy |

## 🔒 A few honest notes

- `state.json` is a credential file (node UUID + path secret). It's
  gitignored — keep it that way, don't commit or share it.
- The direct entry is plaintext HTTP/WebSocket. The Cloudflare Tunnel
  entry gives you TLS — prefer it when your network allows.
- Built for one operator running their own node, not a multi-user panel.
  No accounts, no billing, no drama.

## 🌱 Status

Actively maintained and running in production every day on a Singapore
container node — this repo *is* the deployment source, so what's here is
what's live. Issues, ideas, and PRs welcome. If it saves your free
container from being a paperweight, a ⭐ is appreciated!

## 📄 License

[MIT](LICENSE) — take it, fork it, make it yours.
