# Cloudflare setup

Cloudflare cannot host the tunnel. It can host the UI. So a Cloudflare deployment
is two pieces:

| Piece | Where | Why |
|---|---|---|
| UI shell (HTML/CSS/JS/wasm) | **Cloudflare Pages** | static, free, unlimited bandwidth, HTTPS |
| Tunnel (`/wisp/` WebSocket) | **any Node host** | needs raw TCP to the open internet |
| Tunnel in a Worker | ✗ | Workers cap outbound TCP at 6 per request; a real page opens 20-60 |

The two pieces talk over one WebSocket. Nothing else crosses.

## 1. Run the tunnel on a Node host

Any host that gives you a port and HTTPS: Botkeep, Fly, Render, Railway, a VPS,
or Docker on your own box.

```bash
docker run -d --name prism \
  -p 8080:8080 \
  -e PROXY_PASSWORD='choose-something-long' \
  -e PROXY_SECRET="$(openssl rand -hex 32)" \
  prism
```

Put it behind HTTPS. The browser will not open a `ws://` tunnel from an `https://`
page, so `wss://` is mandatory. With Caddy it is two lines:

```
tunnel.example.com {
    reverse_proxy localhost:8080
}
```

Check it answers:

```bash
curl -i https://tunnel.example.com/__auth     # 200
```

`PROXY_SECRET` must be a fixed value. Leave it unset and every restart invents a
new one, which logs out every visitor.

Also set `TRUST_PROXY=1` on the origin. The login gate locks an IP after five wrong
passwords, and behind any proxy every request appears to come from the proxy's own
address — without `TRUST_PROXY` one attacker, or one fat-fingered visitor, locks out
everyone.

## 2. Point the shell at the tunnel

`public/config.json` is the only knob:

```json
{ "wisp": "wss://tunnel.example.com/wisp/" }
```

Then build:

```bash
npm run cf:build      # writes dist/
```

If `config.json` is left empty the shell assumes same-origin, which is correct for
the Docker/VPS path and wrong for Pages.

## 3. Deploy `dist/`

Dashboard: **Workers & Pages → Create → Pages → Upload assets**, drag the `dist`
folder, deploy. No build step, no framework preset.

Or from the CLI:

```bash
npx wrangler pages deploy dist --project-name prism
```

`dist/` is already correct for Pages:

- `_headers` sets `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`. Without those two the page is not
  cross-origin isolated, `SharedArrayBuffer` is unavailable, and the tunnel dies.
- `_headers` also sets `Content-Type: application/wasm` for `/scram/*.wasm`, and
  `Cache-Control: no-cache` for `/sw.js`.
- `_redirects` sends unknown paths back to the shell.

## 4. The cookie problem (read this before choosing domains)

The login cookie is `SameSite=Lax`. A WebSocket handshake is not a top-level
navigation, so a **cross-site** `wss://` request does **not** carry the cookie and
the tunnel gets `401`. Two ways out:

**Same registrable domain.** Put the shell and the tunnel under one domain:

```
prism.example.com   → Cloudflare Pages
tunnel.example.com  → your Node host
```

Same site (`example.com`), so `Lax` cookies are sent. This is the setup to use if
you want `PROXY_PASSWORD` to work.

**Or skip the password and use Cloudflare Access.** Pages and the tunnel both on
`*.pages.dev` / `*.example.com`, password unset, and a Zero Trust Access policy on
the tunnel hostname requiring email login. Access runs before the WebSocket
upgrade, so the tunnel is closed to strangers without touching the app.

Do not do "password on, different domains" — it fails silently: the UI loads, then
every page errors with 401 on the tunnel.

## 5. Verify

1. Open the Pages URL. The home screen should render.
2. Load `example.com` in the omnibox. A page should appear, not a spinner.
3. If it stays blank: DevTools → Console for `401` / `403`, and Network → WS to see
   whether the tunnel handshake was rejected.
4. Confirm isolation: in the Console, `crossOriginIsolated` must be `true`.

## Cost

Pages is free with unlimited bandwidth. The tunnel is one small Node process —
about 85 MB RSS idle, ~90 MB while proxying — so the cheapest tier on any Node
host is enough.
