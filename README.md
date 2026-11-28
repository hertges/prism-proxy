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

Botkeep deploys through its panel, not a public REST API — the `bk_live_` key is
not accepted on any deploy route, so this part is clicks, not a script.

**In the panel**

1. **Create server** → **Node.js** → source **GitHub** or **ZIP**.
   - GitHub: repo `hertges/prism-proxy`, branch `main` (private repo → connect GitHub
     first).
   - ZIP: upload `prism-botkeep.zip`.
2. **Start command** `npm start`. The app reads `SERVER_PORT` when `PORT` is unset,
   which is what the panel injects — so the port matches without configuration.
3. **Environment** — add:
   - `PROXY_PASSWORD` = a long password you choose. Without it the proxy is open to
     anyone who finds the URL.
   - `PROXY_SECRET` = 64 random hex chars. Fixed, or every restart logs everyone out.
4. **Create**, then watch the console. You want:
   `proxy listening on http://0.0.0.0:<port> (password protected)`
5. **Domains** tab → add a domain → HTTPS. The service worker (which does the
   actual proxying) will not register on plain HTTP, so this step is required.
6. Open the domain, enter `PROXY_PASSWORD`, load a page.

`package-lock.json` is committed and `node_modules` is not, so the panel's
`npm install` reproduces the same 89 packages.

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
docs/worker.md       run behind a Cloudflare Worker when the host is blocked
cf/worker.mjs        Worker that forwards everything (incl. /wisp/) to an origin
wrangler.toml        Worker config — set ORIGIN
test/e2e.mjs         headless-Chrome end-to-end check
test/static.mjs      serves dist/ the way Pages does (local two-tier test)
test/worker.mjs      checks the Worker against a local origin
test/adblock.mjs     adblock matcher, live block, toggle, counter
test/menu.mjs        menu toggles, persistence, data-saver behaviour
test/mobile.mjs      iframe permissions, safe-area, load bar, fullscreen policy
test/rendered.mjs    reports what a proxied page actually rendered + screenshot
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
