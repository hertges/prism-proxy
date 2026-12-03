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
apply. Not verified here: the WebSocket hop through a real Cloudflare edge.

## Steps

You need two things, and neither comes from this repo:

- **`ORIGIN`** — the address of your running Prism app. On Botkeep: panel → your
  server → **Network** or **Domains** tab. It looks like
  `https://something.botkeep.cloud`. It is the same address you open today (with a
  VPN). Copy it exactly, including `https://`, no trailing slash.
- **A Cloudflare account** — free. The Worker URL comes from your account, so you
  don't choose it in advance.

### Path A — dashboard, no terminal (recommended)

1. **Get the origin URL.** Open your Botkeep panel, copy the server's address.

2. **Create the Worker.** [dash.cloudflare.com](https://dash.cloudflare.com) →
   **Workers & Pages** → **Create** → **Worker** → give it a name, e.g. `prism` →
   **Deploy**.

3. **Paste the code.** Click **Edit code**, delete everything in the editor, paste the
   contents of [`cf/worker.mjs`](../cf/worker.mjs), then **Deploy**.

4. **Set the variable.** Worker → **Settings** → **Variables and Secrets** → **Add**:
   - Type: **Text**
   - Name: `ORIGIN`
   - Value: the URL from step 1

   Save and deploy.

5. **Open your Worker.** The URL is shown at the top of the Worker page:
   `https://prism.<your-subdomain>.workers.dev`. The `<your-subdomain>` part is your
   Cloudflare account's workers.dev name, not something you type.

6. **Log in.** You should get the Prism sign-in page. Enter `PROXY_PASSWORD`.

### Path B — CLI

Run these on a computer with Node.js installed, inside a copy of this repo:

```bash
npx wrangler login      # opens a browser, authorises wrangler
npx wrangler deploy     # reads wrangler.toml, prints the workers.dev URL
```

Set `ORIGIN` in `wrangler.toml` first:

```toml
[vars]
ORIGIN = "https://your-prism-host.example"
```

## Before you deploy

Set `PROXY_PASSWORD` and `PROXY_SECRET` on the **origin** (Botkeep → Environment).
With a Worker in front, the password is the only thing between strangers and an open
proxy. `PROXY_SECRET` must be fixed or every restart logs everyone out.

Set `TRUST_PROXY=1` too. Every request reaches the origin from Cloudflare's address,
so without it the login lockout counts all visitors as one client and five bad
passwords — from anyone — lock out everybody.

## Test locally first

```bash
node test/worker.mjs                        # 5/5 against a local origin
npx wrangler dev cf/worker.mjs --port 8787 \
  --var ORIGIN:http://127.0.0.1:8080 --local
```

`test/worker.mjs` imports `cf/worker.mjs` and drives it with real `Request` objects
against a running Prism: it checks that the shell forwards, that a nested asset path
survives, that the login `POST` body and `Cookie` header arrive intact, and that
`ORIGIN` pointing at the Worker returns 500 instead of recursing. Pass `PW=...` when
the origin has a password set — otherwise every response is the login page and the
test is measuring the gate instead of the Worker.

## Limits, stated plainly

For the wider picture — what to test to know whether a Worker will help at all —
see [`censored-networks.md`](censored-networks.md).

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
