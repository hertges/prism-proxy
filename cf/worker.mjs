// Cloudflare Worker: reverse proxy to a Prism instance on a Node host.
//
// The Worker serves nothing itself. The shell, engine bundles, /wisp/ WebSocket and
// the login gate all come from the origin, so there is no second copy of the UI to
// drift and the session cookie stays first-party.
//
// Why this works where `connect()` does not: forwarding a WebSocket with fetch() is
// one proxied HTTP exchange, not a raw socket per stream, so the 6-socket cap on
// cloudflare:sockets does not apply.
export default {
	async fetch(request, env) {
		const origin = new URL(env.ORIGIN);
		const url = new URL(request.url);

		// Guard: ORIGIN pointing at this Worker loops forever.
		if (url.host === origin.host) {
			return new Response("ORIGIN points at this Worker. Set it to the Prism host.\n", { status: 500 });
		}

		url.protocol = origin.protocol;
		url.host = origin.host;

		// new Request(url, request) copies method, body and headers — including
		// `Upgrade: websocket`, which is what carries /wisp/ through the Worker.
		return fetch(new Request(url, request));
	},
};
