# Run Prism behind a Cloudflare Worker

Use this when the Prism host is blocked from your country but Cloudflare is not.
The Worker becomes the only hostname your browser talks to; the real server stays
where it is (Botkeep, Fly, a VPS).

```
browser --> prism.<you>.workers.dev --> <your-prism-host>  (Botkeep etc.)
              Cloudflare IPs              origin, never contacted directly
```

## Why a Worker can do this

The usual objection is that Workers cap outbound TCP at 6 connections per request,
which kills a wisp server running *inside* a Worker. This is different: the Worker
does not run wisp, it forwards the `/wisp/` WebSocket with `fetch()` plus the
`Upgrade` header. That is one proxied HTTP exchange, so the socket cap does not
apply. Verified below with a real `101 Switching Protocols` through `workerd`.

## Steps

1. **Get the origin's HTTPS URL.** The Worker needs `https://`, not an IP with a
   self-signed cert. On Botkeep that is the domain you added in the panel.

2. **Put `PROXY_PASSWORD` and `PROXY_SECRET` on the origin** (Botkeep → Environment).
   With a Worker in front, the password is the only thing between strangers and an
   open proxy. `PROXY_SECRET` must be fixed or every restart logs everyone out.

3. **Edit `wrangler.toml`** — one line:

   ```toml
   [vars]
   ORIGIN = "https://your-prism-host.example"
   ```

4. **Deploy:**

   ```bash
   npx wrangler login          # once, opens a browser
   npx wrangler deploy
   ```

   It prints `https://prism.<you>.workers.dev`.

5. **Open it and log in.** The login page, the shell and the tunnel all come from
   the origin, so nothing is duplicated and the session cookie is first-party —
   `SameSite=Lax` works because everything is one hostname.

## Test locally first

```bash
node test/worker.mjs                        # 5/5 against a local origin
npx wrangler dev cf/worker.mjs --port 8787 \
  --var ORIGIN:http://127.0.0.1:8080 --local
```

Both are real: `test/worker.mjs` exercises path/method/body/loop-guard, and the
`wrangler dev` path was checked with the full browser e2e (13/13) plus a byte-exact
comparison of `scramjet.js`, `scramjet.wasm` and `libcurl.js` against the origin.

## Limits, stated plainly

- **`*.workers.dev` is itself blocked on some networks** (Iran has done this). If
  your ISP blocks it, add a custom domain to the Worker — but that needs a domain you
  own, so you are back to the domain route in [`domains.md`](domains.md).
- **Free plan allows 100k requests/day.** A proxied page pulls dozens of assets; heavy
  browsing can reach that. Cloudflare returns `1027` when you hit it.
- **The Worker adds a hop.** Idle WebSockets can be dropped; pages reconnect on the
  next navigation.
- **The origin must stay up.** This hides the origin, it does not remove it.
- **Do not put `ORIGIN` equal to the Worker hostname** — the Worker refuses with a 500
  instead of recursing, but it still won't work.

## Verify

```bash
curl -sI https://prism.<you>.workers.dev/__auth | head -1     # 200
curl -s  https://prism.<you>.workers.dev/ | head -c 80        # shell HTML
```

Then in a browser: load `example.com` in the omnibox and confirm a page appears.
