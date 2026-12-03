# Reaching Prism from a censored network

The short version: **the app is not what gets blocked — the hostname and the IP do.**
So there is nothing to fix inside Prism. You change what the browser talks to, and
you keep a second name ready for when the first one dies.

Read [`domains.md`](domains.md) for the mechanics of one domain. This page is about
the order to do things in, what actually works, and what is a dead end.

## 1. First, find out what is blocked

Run these **from the censored network**, not from the server:

```bash
# a) does DNS answer for the host you have now?
nslookup prism.example.com

# b) does TLS to Cloudflare work at all?
curl -sI https://cloudflare.com | head -1

# c) does the host's IP answer directly?
curl -sI https://<server-ip> -k | head -1

# d) is the whole domain name poisoned (wrong IP)?
curl -s https://<your-domain>/__auth
```

| Result | What it means | Fix |
|---|---|---|
| (a) no answer, (b) works | DNS block on that name only | put your own domain in front (step 2) |
| (a) answers with a wrong IP | DNS poisoning | same as above, plus DNSSEC where available |
| (b) fails | Cloudflare itself is blocked | you need a non-Cloudflare CDN or a direct IP (step 4) |
| (a) and (b) fine, page still fails | the IP is filtered on connect | different host / different IP (step 4) |
| login page loads, pages hang | cookie or WebSocket problem, not censorship | see `domains.md` "If pages load but hang" |

Do not guess. A DNS block and an IP block look identical in the browser and have
completely different fixes.

## 2. One hostname in front of the server (the setup that works)

The server serves the UI **and** the tunnel on one port, so one hostname is enough.
That matters: the login cookie is `SameSite=Lax`, so if you split the UI and the
tunnel across two different domains the cookie is dropped and every proxied page
fails with `401`. Keep it on one name.

```
prism.yourdomain.com --CNAME(proxied)--> <your host>
```

Your DNS never mentions `botkeep.cloud`, and TLS SNI only ever shows your own name.
Blocks that key on the hosting provider's name stop applying.

Cost: one domain, roughly $10/year. Free subdomain services mostly sit on blocklists
already — check before you rely on one.

## 3. `workers.dev` and why it is not a plan

A Worker in front of the origin (`docs/worker.md`) hides the origin IP and is a good
second line of defence, but:

- `*.workers.dev` has been blocked outright in Iran. If your ISP blocks it, the
  Worker URL is useless without a custom domain — and then step 2 was the answer
  anyway.
- Free plan: 100k requests/day. One proxied page pulls dozens of assets, so heavy
  browsing reaches it, and Cloudflare returns `1027`.
- The Worker does **not** run the tunnel. `cloudflare:sockets` caps outbound TCP at
  6 per request and a real page opens 20-60. Forwarding the `/wisp/` WebSocket with
  `fetch()` is fine; running wisp inside a Worker is not.

Use a Worker when the origin hostname is blocked but you cannot buy a domain. If you
can buy a domain, skip it — one hostname on one port is simpler and the cookie
behaves.

## 4. If Cloudflare itself is blocked

Then Cloudflare Pages, Workers and the orange cloud are all out. Options, in order:

1. **A different CDN in front of the same Node host.** Any provider that gives you a
   hostname and terminates TLS works, because Prism only needs HTTPS plus WebSocket
   upgrade. Set the CDN's origin to your Node port, enable WebSocket support, and
   raise the read timeout to an hour. The app needs nothing changed.
2. **A different hosting IP.** Datacenter ranges get filtered by reputation. Moving
   the same container to a provider whose ranges are not filtered is often the whole
   fix, and costs nothing to try.
3. **Residential or WireGuard egress** for the *outbound* side. This does not help
   the inbound block; it fixes CAPTCHAs on Google, Cloudflare and YouTube once the
   page loads, because those sites judge the IP the request comes from.
4. **A domain you already have** pointing straight at the IP, no proxy in the middle.
   Least resilient — one IP to filter — but it bypasses CDN-level blocking.

## 5. Expect the name to die, and plan for it

Public unblockers get blocked. Assume the hostname has a lifetime and keep the cost
of swapping it near zero:

- **Own the domain.** A subdomain of someone else's service is the thing that gets
  blocked. Your own registrable domain survives a host change; you only edit a CNAME.
- **Keep two names warm.** Add a second hostname (another subdomain or a second
  provider) and point it at the same server. When one dies, hand out the other.
  Nothing in the app needs to know.
- **Do not put the domain in the page.** No visible hostname, no "share this link"
  text inside the UI. A name that is never written down is a name that is harder to
  enumerate.
- **Nothing about the block is in the code.** If you find yourself editing
  `server.js` to get around a block, stop — that is not where the problem is.

## 6. Non-negotiable: set a password

```bash
PROXY_PASSWORD=<long random string>
PROXY_SECRET=<64 hex chars, fixed>
TRUST_PROXY=1        # required whenever a CDN, Caddy or nginx sits in front
```

An open proxy on a public URL is found by scanners in hours. It gets abused, and
then the host, the IP and the domain all get blocked — which is exactly the failure
you are trying to avoid. This version **refuses to start** in production without
`PROXY_PASSWORD` unless you set `PROXY_ALLOW_OPEN=1` on purpose.

`PROXY_SECRET` fixed, or every restart invents a new one and logs everyone out.

`TRUST_PROXY=1` when anything proxies to the app. The login gate locks an IP after
five wrong passwords, and behind a proxy every request looks like the proxy's IP —
so without it, one person guessing passwords locks out all your users.

## 7. Check it end to end, without a VPN

```bash
curl -sI https://prism.yourdomain.com/__auth | head -1     # 200
curl -s  https://prism.yourdomain.com/ | head -c 80        # shell HTML
```

Then in the browser: log in, load `example.com`, confirm a page renders and not a
spinner. In DevTools Console, `crossOriginIsolated` must be `true` — if it is not,
the service worker registered but isolation headers are missing, and the tunnel will
not work.

## 8. What still will not work, honestly

- **Google, Cloudflare, YouTube CAPTCHAs.** Datacenter IP reputation, not the proxy.
  Residential or WireGuard egress helps; no code change does.
- **Reddit, ChatGPT, x.com** are commonly blocked on IP reputation even when the
  proxy itself is fine.
- **DRM video** (Netflix, and YouTube in some paths) needs Widevine inside the
  browser; the iframe now permits it, but a bare WebView still will not have it.
- **Sites that refuse to be framed** cannot be forced through an iframe by any proxy.
- **Byte cost.** Every byte crosses the server twice. Video will eat the bandwidth
  allowance of a cheap host.
