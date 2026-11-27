# Prism

A self-hosted web proxy. Type any address, get the real site, from a network that
normally blocks it. Built on [Scramjet](https://github.com/MercuryWorkshop/scramjet).

HTTPS stays **end to end**: the TLS handshake happens inside your browser (libcurl
compiled to WebAssembly), and this server only relays encrypted TCP bytes. It never
sees passwords or page contents, and there is no certificate to install.

## Run it

```bash
npm install
npm start                 # http://localhost:8080
```

Docker:

```bash
docker build -t prism .
docker run -p 8080:8080 -e PROXY_PASSWORD=yourpassword prism
```

or `docker compose up -d`.

**HTTPS is required in production.** Service workers only register on a secure
origin. On a VPS, put Caddy in front — it gets the certificate and forwards
WebSockets with no extra config:

```
proxy.example.com {
    reverse_proxy localhost:8080
}
```

nginx equivalent:

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

server {
    server_name proxy.example.com;
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

Raise file descriptors: a busy page holds dozens of sockets.
`LimitNOFILE=65535` in the systemd unit, or the `ulimits` block in `docker-compose.yml`.

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `PORT` | `8080` | Listen port. `SERVER_PORT` is read when `PORT` is unset (Botkeep, some PaaS) |
| `PROXY_PASSWORD` | unset | Enables a login gate. Unset = open to anyone |
| `PROXY_SECRET` | random | Signs the session cookie. Fix it so logins survive restarts |
| `WISP_DNS` | system | Comma-separated resolvers, e.g. `1.1.1.1,8.8.8.8` |
| `NODE_ENV` | `production` | `production` marks the cookie `Secure` |

## What you get

- Tabbed browser shell: address bar that searches or navigates, back/forward/reload
- Shortcuts grid, history, bookmarks, dark/light theme — all in `localStorage`
- Session restore: reopening the site brings back your tabs
- Five search engines
- Keyboard: `Ctrl+T` new tab, `Ctrl+W` close, `Ctrl+L` address bar, `Ctrl+R` reload,
  `Alt+←/→` history, `Esc` close menu
- Optional password gate with HMAC-signed cookie, constant-time compare
- Mobile layout with the same features

## Hosting panels (Botkeep, Pterodactyl-style)

Botkeep deploys through its panel, not a public REST API. Two ways in:

**GitHub** — connect `hertges/prism-proxy`, revision `main`, runtime Node.js,
start command `npm start`, port `SERVER_PORT`. The repo has no secrets and
`package-lock.json` is committed, so the build is reproducible.

**ZIP** — upload `prism-botkeep.zip` (29 files, no `node_modules`, no `.git`).
Start command `npm start`. The app already reads `SERVER_PORT` when `PORT` is
unset, which is what the panel injects.

Set `PROXY_PASSWORD` in Environment, not in the repo. Then add a Domain in the
panel so you get HTTPS — the service worker will not register on plain HTTP.

## Cloudflare

Cloudflare cannot host the tunnel — Workers cap outbound TCP at 6 connections per
request and a real page opens 20-60. So Pages hosts the UI, and the tunnel stays on
any Node host. **Full step-by-step: [`docs/cloudflare.md`](docs/cloudflare.md).**

Short version — the two pieces must share a registrable domain or the login cookie
won't reach the WebSocket:

```
prism.example.com   → Cloudflare Pages (dist/)
tunnel.example.com  → your Node host (this repo, `npm start`)
```

```bash
# 1. tunnel host: run it with HTTPS in front (Caddy: reverse_proxy localhost:8080)
#    and a fixed secret, or every restart logs everyone out
docker run -d -p 8080:8080 -e PROXY_PASSWORD=... -e PROXY_SECRET=$(openssl rand -hex 32) prism

# 2. point the shell at it, then build
echo '{"wisp":"wss://tunnel.example.com/wisp/"}' > public/config.json
npm run cf:build          # writes dist/

# 3. deploy
npx wrangler pages deploy dist --project-name prism
```

`dist/_headers` already sets COOP/COEP (required for `SharedArrayBuffer`), the wasm
MIME type, and `no-cache` on `sw.js`. `dist/_redirects` sends unknown paths to the
shell.

To test the split locally without Cloudflare, `node test/static.mjs` serves `dist/`
exactly as Pages does; point `public/config.json` at a second instance's `/wisp/`
and run `node test/e2e.mjs http://127.0.0.1:8124`. That path is verified: 13/13.

## Layout

```
server.js            express + wisp on one port, static assets, optional auth
public/index.html    shell markup
public/style.css     theme
public/app.js        tabs, omnibox, shortcuts, history, bookmarks
public/sw.js         service worker: hands fetches to the Scramjet controller
public/config.json   {"wisp": ""} — remote backend URL for static hosting
cf/build.mjs         assembles dist/ for Pages/Netlify
docs/cloudflare.md   full Cloudflare Pages + tunnel walkthrough
docs/domains.md      custom domain in front of a blocked host (censored networks)
test/e2e.mjs         headless-Chrome end-to-end check
test/static.mjs      serves dist/ the way Pages does (local two-tier test)
```

Engine bundles are served from `node_modules` at `/scram/*`, so `npm update` is the
only way to upgrade the proxy core.

## Tests

```bash
npm start &
node test/e2e.mjs                            # loads the UI, proxies example.com
TARGET=https://en.wikipedia.org node test/e2e.mjs
```

Checks: bundles load, service worker activates, `crossOriginIsolated` is true, a real
proxied page renders inside the frame, tab/omnibox labels track the URL, reload works,
no uncaught exceptions. Needs a Chrome/Chromium binary; set `CHROME=/path/to/chrome`.

## Notes

- Datacenter IPs get CAPTCHAs on Google, Cloudflare and YouTube. Residential or a
  WireGuard egress helps; nothing in the code fixes that.
- Tested working from a datacenter IP: Wikipedia, Google Search, YouTube, Instagram,
  Hacker News, GitHub, example.com. Blocked by IP reputation, not by the proxy:
  Reddit ("blocked by network security"), ChatGPT (Cloudflare challenge), x.com.
- Heavy video will eat your bandwidth — every byte crosses the server twice.
- Public unblockers get blocked and sometimes taken down. Expect to swap domains.
- Licence: AGPL-3.0, inherited from Scramjet. If you host a modified version publicly,
  publish your changes.
