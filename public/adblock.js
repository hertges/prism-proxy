// Ad and tracker blocking for proxied pages.
//
// Scramjet routes every subresource through the frame's fetch handler, and the
// `intercept` hook runs before any network call. Returning a response there means
// the request never reaches wisp, so the ad server sees nothing and we save the
// round trip too. This is where a real blocker sits.
//
// Matching is by hostname suffix: a list entry `ads.example.com` also covers
// `x.ads.example.com`, so the shipped list carries only the shortest forms.

const STATE = {
	list: null,
	loading: null,
	blocked: 0,
	adblock: true,
	dataSaver: false,
};

// Requests whose destination is one of these are dropped in data-saver mode.
const HEAVY = new Set(["image", "media", "font"]);

export async function load() {
	if (STATE.loading) return STATE.loading;
	STATE.loading = (async () => {
		const res = await fetch("/adblock.txt.gz");
		if (!res.ok) throw new Error("list " + res.status);
		const text = await new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).text();
		STATE.list = new Set(text.split("\n").filter(Boolean));
	})();
	return STATE.loading;
}

const blockedHost = (host) => {
	if (!STATE.list || !host) return false;
	let h = host.toLowerCase();
	for (;;) {
		if (STATE.list.has(h)) return true;
		const dot = h.indexOf(".");
		if (dot < 0) return false;
		h = h.slice(dot + 1);
	}
};

// An empty 204. Content-Length: 0 stops the rewriter from trying to parse a body
// that is not there, and no Content-Type keeps the page from executing a blank
// script as if it were code.
function empty() {
	const headers = new window.$scramjet.ScramjetHeaders();
	headers.set("content-length", "0");
	headers.set("cache-control", "no-store");
	return { body: "", headers, status: 204, statusText: "No Content" };
}

export function install(frame) {
	const tap = frame.hooks.fetch.intercept;
	window.$scramjet.Tap.tap(tap, (ctx, props) => {
		const dest = ctx.request?.rawDestination;
		const host = ctx.parsed?.url?.hostname;
		if (STATE.adblock && blockedHost(host)) {
			STATE.blocked++;
			props.response = empty();
			return;
		}
		if (STATE.dataSaver && HEAVY.has(dest)) {
			STATE.blocked++;
			props.response = empty();
		}
	});
}

export const stats = () => ({ blocked: STATE.blocked, ready: !!STATE.list, size: STATE.list?.size || 0 });

export const setAdblock = (on) => (STATE.adblock = !!on);
export const setDataSaver = (on) => (STATE.dataSaver = !!on);
export const isAdblock = () => STATE.adblock;
export const isDataSaver = () => STATE.dataSaver;
