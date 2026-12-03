# Prism

A self-hosted web proxy. Type any address, get the real site, from a network that
normally blocks it. Built on [Scramjet](https://github.com/MercuryWorkshop/scramjet).

HTTPS stays **end to end**: the TLS handshake happens inside your browser (libcurl
compiled to WebAssembly), and this server only relays encrypted TCP bytes. It never
sees passwords or page contents, and there is no certificate to install.

## Run it

```bash
npm install
PROXY_PASSWORD=choose-something-long npm start     # http://localhost:8080
```

Without `PROXY_PASSWORD` the server **refuses to start** in production, because an
open proxy is found by scanners within hours and gets the host, IP and domain
blocked — the exact failure this tool exists to avoid. `PROXY_ALLOW_OPEN=1` overrides
that on purpose.

Docker:

```bash
docker build -t prism .
docker run -p 8080:8080 -e PROXY_PASSWORD=yourpassword -e PROXY_SECRET=$(openssl rand -hex 32) prism
```

or put both values in a `.env` file and run `docker compose up -d`. The compose file
has no default password and will refuse to start until you set one.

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

Behind Caddy, nginx or Cloudflare, also set `TRUST_PROXY=1`, or every client looks
like the proxy's IP and five wrong passwords lock out everyone.

Raise file descriptors: a busy page holds dozens of sockets.
`LimitNOFILE=65535` in the systemd unit, or the `ulimits` block in `docker-compose.yml`.

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `PORT` | `8080` | Listen port. `SERVER_PORT` is read when `PORT` is unset (Botkeep, some PaaS) |
| `PROXY_PASSWORD` | unset | Enables the login gate. Required in production |
| `PROXY_SECRET` | random | Signs the session cookie. Fix it so logins survive restarts |
| `NODE_ENV` | `production` | `production` marks the cookie `Secure` and requires a password |
| `PROXY_ALLOW_OPEN` | unset | `1` allows starting with no password (dev only) |
| `TRUST_PROXY` | unset | `1` reads the client IP from `CF-Connecting-IP` / `X-Forwarded-For`. Set it behind any proxy |
| `WISP_DNS` | system | Comma-separated resolvers, e.g. `1.1.1.1,8.8.8.8` |
| `WISP_UDP` | on | `0` disables UDP relay (QUIC/HTTP3 then falls back to TCP) |

`WISP_DNS` switches the tunnel's resolver from the system one to DNS-over-UDP against
the servers you name, which is what you want on a host with a poisoned resolver.

## What you get

- Tabbed browser shell: address bar that searches or navigates, back/forward/reload
- Shortcuts grid, history, bookmarks, dark/light theme — all in `localStorage`
- Session restore: reopening the site brings back your tabs
- Five search engines
- Keyboard: `Ctrl+T` new tab, `Ctrl+W` close, `Ctrl+L` address bar, `Ctrl+R` reload,
  `Alt+←/→` history, `Esc` close menu
- Optional password gate with HMAC-signed cookie, constant-time compare, per-IP lockout
- Mobile layout with the same features

## Security

What the server does, and what it does not do:

- **HTTPS stays end to end.** The TLS handshake happens in the browser (libcurl in
  WebAssembly). The server relays encrypted TCP and never sees page contents or
  passwords. That is also why there is no certificate to install.
- **Private addresses are unreachable.** The tunnel refuses loopback, link-local
  (`169.254.169.254` cloud metadata included), RFC1918 and CGNAT space, in both IPv4
  and IPv4-mapped IPv6 form. This needs **wisp-js 0.5.x or newer**; 0.4.x let
  `::ffff:127.0.0.1` straight through, which is SSRF with extra steps. `server.js`
  checks the installed version at boot and exits on anything older, so a stale
  `node_modules` fails loudly instead of quietly exposing the host.
- **Mail, file-sharing and database ports are blocked** (25, 135-139, 445, 465, 587,
  1433, 3306, 5432, 6379, 11211, 27017). An open proxy that can reach SMTP is a spam
  relay; one that reaches Redis is a breach.
- **The password gate is HMAC-signed, compared in constant time, and rate limited**
  at five failures per IP per minute. The gate runs on the WebSocket upgrade path
  too, not just on HTTP routes. With `TRUST_PROXY=1` the client IP is taken from
  `CF-Connecting-IP`, or from the **last** `X-Forwarded-For` entry — the one the
  nearest proxy appended. The first entry is whatever the client sent, so trusting it
  would let anyone reset their own lockout.
- **The shell cannot be framed** (`X-Frame-Options: SAMEORIGIN`), so the omnibox and
  login form cannot be clickjacked from another site.
- **The address bar drops `javascript:`, `data:`, `file:` and other slashless
  schemes** instead of forwarding them. `https://javascript:alert(1)` leading to a
  same-origin frame would be script execution inside the shell origin.
- **`npm audit` reports no known vulnerabilities** in the production tree.

Known limits, stated plainly:

- Anyone with the password has an open proxy. Vary it, rotate it, do not share the
  URL, and check the host's abuse policy before running this in public.
- The proxy is one shared secret, not per-user accounts. There is no quota and no
  audit log.
- This is a censorship tool, not an anonymity tool. Traffic to the server is visible
  to whoever runs the network, and the server knows your IP.

## Tests

```bash
npm start &
node test/url.mjs                                    # address bar + escaping (no browser)
PRISM_PORT=8080 node test/ssrf.mjs                   # private IPs unreachable
PRISM_PORT=8080 PW=yourpassword node test/auth.mjs    # gate blocks /wisp/
node test/e2e.mjs                                    # loads the UI, proxies example.com
TARGET=https://en.wikipedia.org node test/e2e.mjs
```

`test/ssrf.mjs` is the one that matters. It starts its own listener on loopback,
tries every private form including `::ffff:127.0.0.1`, and fails if any bytes reach
it. It also probes `example.com` first: if the harness itself cannot reach a public
host, the run fails instead of reporting ten false passes. Add `PROXY_PASSWORD=` if
the gate is on — the test logs in before probing.

`test/e2e.mjs` drives a real headless Chrome through CDP: bundles load, the service
worker activates, `crossOriginIsolated` is true, a real page renders inside the frame,
tab and omnibox labels track it, reload keeps it, no uncaught exceptions. 14 checks.
Needs Chrome/Chromium; set `CHROME=/path/to/chrome`. Pass `PW=yourpassword` when the
instance is gated — it logs in through the real form first.

`test/worker.mjs` exercises the Cloudflare Worker against a local origin; pass
`PW=yourpassword` when that origin has a password set.

## Hosting panels (Botkeep, Pterodactyl-style)

Botkeep deploys through its panel, not a public REST API — the `bk_live_` key is
not accepted on any deploy route, so this part is clicks, not a script.

1. **Create server** → **Node.js** → source **GitHub** or **ZIP**.
   - GitHub: repo `hertges/prism-proxy`, branch `main` (private repo → connect GitHub
     first).
   - ZIP: upload the repo archive.
2. **Start command** `npm start`. The app reads `SERVER_PORT` when `PORT` is unset,
   which is what the panel injects — so the port matches without configuration.
3. **Environment** — add:
   - `PROXY_PASSWORD` = a long password you choose. Without it the app exits.
   - `PROXY_SECRET` = 64 random hex chars. Fixed, or every restart logs everyone out.
   - `TRUST_PROXY` = `1`.
4. **Create**, then watch the console. You want:
   `proxy listening on http://0.0.0.0:<port> (password protected)`
   followed by the `env:` line that confirms which variables the process actually
   received. If that line says `PROXY_PASSWORD NOT SET`, the variable is on a
   different server or a different environment.
5. **Domains** tab → add a domain → HTTPS. The service worker (which does the
   actual proxying) will not register on plain HTTP, so this step is required.
6. Open the domain, enter `PROXY_PASSWORD`, load a page.

## Censored networks

[`docs/censored-networks.md`](docs/censored-networks.md) is the operational guide:
how to tell a DNS block from an IP block from a CDN block, why one hostname on one
port is the setup that works, and why `*.workers.dev` is not a plan. Start there if
the app is deployed and you cannot reach it from the network you care about.

## Cloudflare

Three ways in, in order of how well they work. Cloudflare cannot host the tunnel
itself — Workers cap outbound TCP at 6 connections per request and a real page opens
20-60 — so in every case the tunnel stays on a Node host.

- **Custom domain in front of your host** (`docs/domains.md`) — best. One hostname,
  no split, password keeps working. Needs a domain you own.
- **Worker forwarding to your host** (`docs/worker.md`) — works when you cannot buy a
  domain. Hides the origin behind Cloudflare IPs; free tier capped at 100k req/day.
- **Pages for the UI + separate tunnel** (`docs/cloudflare.md`) — cheapest bandwidth,
  but the shell and tunnel must share a registrable domain or the login cookie is
  dropped and `/wisp/` returns 401.

## Ad blocking

Ads and trackers are dropped inside the browser, before any TCP connection opens —
the request never reaches wisp, so it costs nothing on the wire.

The mechanism is Scramjet's `fetch.intercept` hook: every subresource a page requests
passes through it, and returning a `204` there cancels the request. Matching is by
hostname suffix, so a list entry `ads.example.com` also covers
`x.ads.example.com`. That is why the shipped list carries only the shortest forms —
43,532 entries instead of the raw 81,680, and 300 KB gzipped instead of 572 KB.

Toggle it in the menu (shield icon). It also reports how many requests it blocked
this session. The setting persists in `localStorage` under `prism:adblock`.

**Data saver** (bolt icon) drops images, media and fonts. Scripts and documents are
never dropped — a page with no scripts is a blank page.

### Regenerating the list

```bash
curl -s https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts -o hosts.txt
python3 - <<'PY'
import re
S = set()
for line in open("hosts.txt", encoding="utf-8", errors="ignore"):
    p = line.split()
    if len(p) < 2 or p[0] not in ("0.0.0.0", "127.0.0.1", "::1", "::"):
        continue
    h = p[1].lower()
    if re.fullmatch(r"[a-z0-9.-]+\.[a-z]{2,}", h):
        S.add(h)
# drop entries whose parent is already listed; suffix matching covers them
keep = [d for d in S if not any(".".join(d.split(".")[i:]) in S for i in range(1, len(d.split(".")) - 1))]
open("public/adblock.txt", "w").write("\n".join(sorted(keep)) + "\n")
PY
gzip -9 -c public/adblock.txt > public/adblock.txt.gz && rm public/adblock.txt
```

The list is fetched once per page load and held in memory as a `Set`.

## Mobile and media

- **Fullscreen works.** Every proxied iframe gets `allowfullscreen` plus
  `allow="fullscreen; autoplay; encrypted-media; picture-in-picture; ..."`.
  Without those, browsers deny `requestFullscreen()` and DRM video silently.
- **Install as an app.** `manifest.webmanifest` + `mobile-web-app-capable` let Android
  install Prism as a standalone app — its own window, no browser address bar, so
  pages get the whole screen. This is the real fix for "doesn't go fullscreen".
- **Notch and gesture bar respected.** `viewport-fit=cover` with `env(safe-area-inset-*)`
  keeps the toolbar clear of the status bar and pages clear of the gesture bar.
- **Loading feedback.** A 2px bar under the toolbar sweeps while page requests are
  in flight. It has a 15s hard stop so a failed request can never leave it stuck,
  and respects `prefers-reduced-motion`.
- **`100dvh`** keeps the layout correct when the on-screen keyboard opens.

Why some videos still will not play: YouTube, Netflix and similar use DRM (Widevine
EME). The iframe now permits EME, but the browser still needs its own Widevine
component. On Android, use Chrome rather than a bare WebView. Sites that block
third-party embedding cannot be forced into an iframe by any proxy.

## Layout

```
server.js            express + wisp on one port, static assets, optional auth
public/index.html    shell markup
public/style.css     theme
public/app.js        tabs, omnibox, shortcuts, history, bookmarks, adblock
public/sw.js         service worker: hands fetches to the Scramjet controller
public/config.json   {"wisp": ""} — remote backend URL for static hosting
public/adblock.txt.gz  hostile-host list, 43,532 entries
cf/build.mjs         assembles dist/ for Pages/Netlify
cf/worker.mjs        Worker that forwards everything (incl. /wisp/) to an origin
docs/censored-networks.md  diagnosing and surviving blocks (read this first)
docs/domains.md      custom domain in front of a blocked host
docs/worker.md       run behind a Cloudflare Worker when the host is blocked
docs/cloudflare.md   Pages + separate tunnel walkthrough
wrangler.toml        Worker config — set ORIGIN
test/url.mjs         address-bar parsing and HTML escaping
test/ssrf.mjs        private/loopback/metadata addresses are refused
test/auth.mjs        the gate covers /wisp/ and stamps `Secure` in production
test/e2e.mjs         headless-Chrome end-to-end check
test/worker.mjs      the Worker against a local origin
```

Engine bundles are served from `node_modules` at `/scram/*`, so `npm update` is the
only way to upgrade the proxy core — and `wisp-js` must stay on 0.5.x or newer.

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
