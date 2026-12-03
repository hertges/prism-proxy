# Custom domain behind Cloudflare (censored networks)

For the decision order — what to test first, what to do when Cloudflare itself is
blocked, and how to plan for the hostname dying — read
[`censored-networks.md`](censored-networks.md) first. This page is the mechanics of
one domain.

If `something.botkeep.cloud` is blocked from your country, the fix is not to move
the app — it is to change the **name and the IP the browser talks to**. Put your own
domain in front of the same Botkeep server, proxied through Cloudflare.

You do **not** need the Pages split from [`cloudflare.md`](cloudflare.md) for this.
This repo serves the UI and the tunnel on one port, so one hostname is enough:
same-origin, no `config.json` change, no cookie problem.

```
prism.yourdomain.com  --CNAME-->  <botkeep host>   (proxied, orange cloud)
```

The browser only ever sees Cloudflare's IPs and your hostname. `botkeep.cloud` never
appears in DNS or in TLS SNI, which is what the block keys on.

## Will it work?

Usually, yes — if the block is on the `botkeep.cloud` name. Not guaranteed: some
networks also throttle Cloudflare ranges. Check before buying anything:

```bash
# 1. does the name resolve at all?  (no answer = DNS block)
nslookup <your-botkeep-domain>

# 2. does TLS to Cloudflare itself work?
curl -sI https://cloudflare.com | head -1
```

If (2) fails, Cloudflare is blocked wholesale and this will not help. If (1) fails or
returns junk but (2) works, this is exactly the fix.

## Steps

1. **Get a domain.** Any registrar, ~$10/year. Cloudflare Registrar sells at cost.
   Free subdomain services exist but they are often already on blocklists.

2. **Add the site to Cloudflare.** Dashboard → Add a site → enter the domain → Free
   plan. Cloudflare gives you two nameservers; set them at your registrar. Wait for
   "Active" (minutes to a few hours).

3. **Add the domain in Botkeep first.** Panel → your server → **Domains** → add
   `prism.yourdomain.com`. Botkeep will show the target to point at and will request
   a certificate for the name. Do this before touching DNS.

4. **Add the DNS record in Cloudflare.** DNS → Records → Add:

   | Type | Name | Content | Proxy |
   |---|---|---|---|
   | CNAME | `prism` | the target Botkeep gave you | **Proxied (orange)** |

5. **SSL/TLS → Overview → set to `Full`** (not Flexible, not Full-strict yet).
   Full-strict fails while Botkeep has no certificate for the new name yet.

6. **Wait for Botkeep's certificate**, then switch SSL/TLS to **Full (strict)**.

7. **SSL/TLS → Edge Certificates → Always Use HTTPS: on.**
   The app marks its login cookie `Secure` in production, so plain HTTP would drop it.

7b. **Set `TRUST_PROXY=1` in the server's environment** and restart it. Cloudflare
   connects to your origin from its own IPs, so without this the login lockout sees
   one client for the whole internet: five wrong passwords from anyone locks out
   every visitor for a minute.

8. **All proxied WebSocket traffic must survive Cloudflare.** Nothing extra is
   needed: the Worker / origin-forwarding path passes the `Upgrade` header, and a
   plain CNAME passes everything. If pages load but hang, that is a cookie problem,
   not a Cloudflare one — see "If pages load but hang" below.

9. **Test without a VPN:**

   ```bash
   curl -sI https://prism.yourdomain.com/__auth | head -1     # 200
   curl -s  https://prism.yourdomain.com/ | head -c 100       # the shell HTML
   ```

   Then open it in a browser and load a page through the omnibox.

## Nothing else to change

`public/config.json` stays `{"wisp": ""}` — empty means same-origin, and the shell
and tunnel are on the same hostname. `PROXY_PASSWORD` and `PROXY_SECRET` keep
working because the cookie is first-party.

## If pages load but hang

- **Console shows `401` on `/wisp/`** — the cookie is not being sent. Confirm you did
  not split the app across two different domains.
- **WebSocket closes after roughly a minute of idle** — some proxies drop idle
  WebSocket connections. Proxied pages reconnect on the next navigation, so this is
  cosmetic; if it annoys you, keep a tab busy.
- **`522` / `524` from Cloudflare** — Cloudflare cannot reach the Botkeep host.
  Check the CNAME target and that the server is running.
- **Redirect loop** — SSL/TLS is set to `Flexible` while the origin also redirects.
  Use `Full`.
