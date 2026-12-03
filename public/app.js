"use strict";

// Ad and tracker blocking. Runs before any network call, so a blocked request
// costs nothing on the wire.
const adblock = (() => {
	// Requests of these destinations are dropped in data-saver mode.
	const HEAVY = new Set(["image", "media", "font"]);
	const state = { list: null, blocked: 0, adblock: true, dataSaver: false };

	const blockedHost = (host) => {
		if (!state.list || !host) return false;
		let h = host.toLowerCase();
		for (;;) {
			if (state.list.has(h)) return true;
			const dot = h.indexOf(".");
			if (dot < 0) return false;
			h = h.slice(dot + 1);
		}
	};

	// Empty 204. No Content-Type, so a blank script is not executed as code.
	const empty = () => {
		const headers = new window.$scramjet.ScramjetHeaders();
		headers.set("content-length", "0");
		headers.set("cache-control", "no-store");
		return { body: "", headers, status: 204, statusText: "No Content" };
	};

	return {
		async load() {
			if (state.list) return;
			try {
				const res = await fetch("/adblock.txt.gz");
				if (!res.ok) throw new Error("HTTP " + res.status);
				const text = await new Response(
					res.body.pipeThrough(new DecompressionStream("gzip")),
				).text();
				state.list = new Set(text.split("\n").filter(Boolean));
			} catch (e) {
				// A missing list must not take the browser down.
				console.warn("adblock list unavailable:", e.message);
			}
		},
		install(frame) {
			const tap = frame.hooks.fetch.intercept;
			window.$scramjet.Tap.tap(tap, (ctx, props) => {
				const dest = ctx.request?.rawDestination;
				if (state.adblock && blockedHost(ctx.parsed?.url?.hostname)) {
					state.blocked++;
					props.response = empty();
					return;
				}
				if (state.dataSaver && HEAVY.has(dest)) {
					state.blocked++;
					props.response = empty();
				}
			});
		},
		get adblock() {
			return state.adblock;
		},
		get dataSaver() {
			return state.dataSaver;
		},
		toggle(which) {
			state[which] = !state[which];
			return state[which];
		},
		stats: () => ({ blocked: state.blocked, size: state.list?.size || 0 }),
	};
})();
adblock.load();

const $ = (s) => document.querySelector(s);
// Any string that came from a URL must be escaped before it reaches innerHTML.
// A link like https://x.com/"><img onerror=...> otherwise runs code in the shell
// origin, which owns the tunnel.
const esc = (s) =>
	String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const el = (tag, cls, html) => {
	const n = document.createElement(tag);
	if (cls) n.className = cls;
	if (html != null) n.innerHTML = html;
	return n;
};

const SEARCH = {
	google: "https://www.google.com/search?q=",
	ddg: "https://duckduckgo.com/?q=",
	bing: "https://www.bing.com/search?q=",
	brave: "https://search.brave.com/search?q=",
	startpage: "https://www.startpage.com/sp/search?query=",
};

const DEFAULTS = [
	["YouTube", "youtube.com"],
	["Reddit", "reddit.com"],
	["X", "x.com"],
	["Instagram", "instagram.com"],
	["Wikipedia", "wikipedia.org"],
	["GitHub", "github.com"],
	["ChatGPT", "chatgpt.com"],
	["Spotify", "open.spotify.com"],
];

/* ---------------- storage ---------------- */
const store = {
	get(k, d) {
		try {
			const v = localStorage.getItem("prism:" + k);
			return v == null ? d : JSON.parse(v);
		} catch {
			return d;
		}
	},
	set(k, v) {
		try {
			localStorage.setItem("prism:" + k, JSON.stringify(v));
		} catch {}
	},
};

let recents = store.get("recents", []);
let bookmarks = store.get("bookmarks", []);
let shortcuts = store.get("shortcuts", DEFAULTS.map(([name, host]) => ({ name, url: "https://" + host })));
let engine = store.get("engine", "google");

// Restore saved blocker toggles. Defaults are on/off, so only override when a value exists.
if (store.get("adblock", true) === false) adblock.toggle("adblock");
if (store.get("dataSaver", false) === true) adblock.toggle("dataSaver");

/* ---------------- url helpers ---------------- */
function resolve(input) {
	const s = String(input || "").trim();
	if (!s) return null;
	const scheme = (s.match(/^([a-z][a-z0-9+.-]*):/i) || [])[1]?.toLowerCase();
	// Only http(s) load as a page, plus about:/blob: which are harmless.
	if (scheme === "http" || scheme === "https") return s;
	if (scheme === "about" || scheme === "blob") return s;
	// A real host, with or without something scheme-like in front (localhost:8080).
	if (/^[\w-]+(\.[\w-]+)+(\/|$|:|\?|#)/.test(s) || /^localhost(:\d+)?(\/|$)/.test(s))
		return "https://" + s.replace(/^\/+/, "");
	// Anything else with a scheme — javascript:, data:, file:, vbscript: — is not an
	// address. Handing it to the frame runs code in the shell origin, which owns the
	// tunnel, so a pasted link would be able to act as the user.
	if (scheme) return null;
	if (/\s/.test(s) || !s.includes(".")) return SEARCH[engine] + encodeURIComponent(s);
	return "https://" + s.replace(/^\/+/, "");
}

const hostOf = (u) => {
	try {
		return new URL(u).hostname.replace(/^www\./, "");
	} catch {
		return "";
	}
};

const delta = (a, b) => {
	try {
		const A = new URL(a);
		const B = new URL(b);
		return A.pathname !== B.pathname || A.search !== B.search || A.host !== B.host;
	} catch {
		return true;
	}
};

/* ---------------- boot ---------------- */
const HOME = $("#home");
const TABS = $("#tabs");
const FRAMES = $("#frames");
const OMNI = $("#omni-input");
const LOCK = $("#omni-lock");
const toastEl = $("#toast");

let toastTimer;
function toast(msg) {
	toastEl.textContent = msg;
	toastEl.classList.add("show");
	clearTimeout(toastTimer);
	toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2200);
}

if (store.get("theme", "dark") === "light") document.documentElement.classList.add("light");

const { Controller, config } = window.$scramjetController;
config.prefix = "/~/sj/";
config.scramjetPath = "/scram/scramjet.js";
config.injectPath = "/scram/controller.inject.js";
config.wasmPath = "/scram/scramjet.wasm";

// Where the wisp tunnel lives. Empty = same origin. Set a wss:// URL to point
// the shell at a remote backend (e.g. static shell on Cloudflare Pages).
let wispEndpoint = "";
const wispUrl = () =>
	wispEndpoint || (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/wisp/";

let controller = null;
const tabs = [];
let activeId = null;

async function boot() {
	if (!("serviceWorker" in navigator)) {
		toast("This browser has no service worker support.");
		return;
	}
	let reg;
	try {
		reg = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
		await navigator.serviceWorker.ready;
	} catch (err) {
		toast("Service worker blocked. HTTPS is required.");
		console.error(err);
		return;
	}

	const sw = navigator.serviceWorker.controller || reg.active;
	const transport = new window.LibcurlTransport.LibcurlClient({ wisp: wispUrl() });
	controller = new Controller({ serviceworker: sw, transport });
	await controller.wait();

	restoreTabs();
}

/* ---------------- tabs ---------------- */
function newTab(url, focus = true) {
	const tab = { id: "t" + Math.random().toString(36).slice(2, 9), iframe: null, frame: null, url: null, last: null };
	const iframe = el("iframe");
	iframe.title = "Proxy frame";
	// Without these, video players cannot go fullscreen and autoplay/EME are denied.
	// `fullscreen` is the Permissions-Policy name; allowfullscreen is the legacy
	// attribute Safari and older Android WebView still read.
	iframe.allowFullscreen = true;
	iframe.setAttribute("allowfullscreen", "");
	iframe.setAttribute(
		"allow",
		"fullscreen; autoplay; encrypted-media; picture-in-picture; clipboard-write; gamepad; web-share",
	);
	FRAMES.appendChild(iframe);
	tab.iframe = iframe;
	tabs.push(tab);
	if (focus) activate(tab.id);
	renderTabs();
	if (url) go(tab, url);
	return tab;
}

function activate(id) {
	activeId = id;
	// An iframe with no url yet paints an opaque white sheet over the home screen.
	for (const t of tabs) t.iframe.classList.toggle("active", t.id === id && !!t.url);
	const tab = tabs.find((t) => t.id === id);
	HOME.classList.toggle("hidden", !!tab?.url);
	LOCK.classList.toggle("on", !!tab?.url);
	OMNI.value = tab?.url || "";
	renderTabs();
}

function closeTab(id) {
	const i = tabs.findIndex((t) => t.id === id);
	if (i < 0) return;
	tabs[i].iframe.remove();
	tabs.splice(i, 1);
	if (!tabs.length) return newTab(null, true);
	if (activeId === id) activate(tabs[Math.min(i, tabs.length - 1)].id);
	else renderTabs();
}

function renderTabs() {
	TABS.textContent = "";
	for (const t of tabs) {
		const node = el("button", "tab" + (t.id === activeId ? " active" : ""));
		node.setAttribute("role", "tab");
		const host = hostOf(t.url);
		// No url yet → no favicon box, or the empty rounded square reads as a hole.
		const fav = host ? `<span class="fav">${esc(host[0].toUpperCase())}</span>` : "";
		node.innerHTML = `${fav}
			<span class="label">${esc(host || "New tab")}</span>
			<span class="close"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></span>`;
		node.onclick = (e) => {
			if (e.target.closest(".close")) return closeTab(t.id);
			activate(t.id);
		};
		node.onauxclick = (e) => {
			if (e.button === 1) closeTab(t.id);
		};
		TABS.appendChild(node);
	}
}

function ensureFrame(tab) {
	if (tab.frame) return tab.frame;
	const frame = controller.createFrame(tab.iframe, {
		plugins: [
			new window.$scramjetUtils.UrlWatcherPlugin((url) => onUrl(tab, url)),
			new window.$scramjetUtils.CatchEscapedLinksPlugin((url) => {
				// Runs in the proxy shell: open the escaped URL in a real proxied tab.
				const target = url.href;
				setTimeout(() => newTab(target, true), 0);
				return location.origin + "/";
			}),
		],
	});
	// frame.hooks.error is a plain Tap with no .on(); leave error logging to the console
	adblock.install(frame);
	trackLoad(tab, frame);
	tab.frame = frame;
	return frame;
}

// Scramjet has no load event, so progress is derived from the frame's own requests:
// a spinner while any document is in flight, then a short settle before "done".
function trackLoad(tab, frame) {
	const bar = $("#loadbar");
	let inFlight = 0;
	let settle = null;
	let hardStop = null;
	const paint = (busy) => {
		if (tab.id !== activeId) return;
		bar.classList.toggle("busy", busy);
	};
	const done = () => {
		clearTimeout(settle);
		inFlight = 0;
		paint(false);
	};
	window.$scramjet.Tap.tap(frame.hooks.fetch.request, () => {
		inFlight++;
		clearTimeout(settle);
		// A request that never returns must not leave the bar stuck forever.
		if (!hardStop) hardStop = setTimeout(done, 15000);
		paint(true);
	});
	const finish = () => {
		inFlight = Math.max(0, inFlight - 1);
		if (inFlight === 0) {
			// Pages fire requests in waves; a 400ms gap means the burst finished.
			settle = setTimeout(done, 400);
		}
	};
	window.$scramjet.Tap.tap(frame.hooks.fetch.response, finish);
	// Failed requests skip the response hook. Same-origin frames expose error taps;
	// where they are missing, the hardStop above is the backstop.
	if (frame.hooks.error && frame.hooks.error.request) {
		window.$scramjet.Tap.tap(frame.hooks.error.request, finish);
	}
}

function go(tab, url) {
	const frame = ensureFrame(tab);
	tab.last = tab.url;
	tab.url = url;
	if (tab.id === activeId) {
		HOME.classList.add("hidden");
		OMNI.value = url;
		tab.iframe.classList.add("active");
	}
	frame.go(url);
	renderTabs();
	pushRecent(url);
}

function onUrl(tab, url) {
	if (!delta(tab.url, url)) return;
	tab.last = tab.url;
	tab.url = url;
	if (tab.id === activeId) OMNI.value = url;
	LOCK.classList.toggle("on", !!url);
	renderTabs();
	pushRecent(url);
}

function pushRecent(url) {
	if (!/^https?:/.test(url)) return;
	recents = recents.filter((r) => r !== url);
	recents.unshift(url);
	recents = recents.slice(0, 24);
	store.set("recents", recents);
	renderHome();
}

/* ---------------- home ---------------- */
function renderHome() {
	const grid = $("#shortcuts");
	grid.textContent = "";
	for (const s of shortcuts) {
		const tile = el("div", "tile");
		tile.innerHTML = `<span class="ico">${esc((s.name || hostOf(s.url) || "?")[0].toUpperCase())}</span>
			<span class="name">${esc(s.name || hostOf(s.url) || "")}</span>
			<button class="x" title="Remove"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
		tile.onclick = (e) => {
			if (e.target.closest(".x")) {
				shortcuts = shortcuts.filter((x) => x !== s);
				store.set("shortcuts", shortcuts);
				return renderHome();
			}
			openUrl(s.url);
		};
		grid.appendChild(tile);
	}
	const add = el("div", "tile add");
	add.innerHTML = `<span class="ico">+</span><span class="name">Add</span>`;
	add.onclick = () => {
		const v = prompt("Site address (e.g. example.com)");
		if (!v) return;
		const url = resolve(v);
		shortcuts.push({ name: hostOf(url) || v, url });
		store.set("shortcuts", shortcuts);
		renderHome();
	};
	grid.appendChild(add);

	const box = $("#recents");
	box.textContent = "";
	if (!recents.length) return;
	const head = el("div", "h", "<span>Recent</span>");
	const clear = el("button", null, "Clear");
	clear.onclick = () => {
		recents = [];
		store.set("recents", recents);
		renderHome();
	};
	head.appendChild(clear);
	box.appendChild(head);
	for (const url of recents.slice(0, 8)) {
		const row = el("button", "recent", `<span class="u">${esc(hostOf(url))}</span><span class="t">${esc(url)}</span>`);
		row.onclick = () => openUrl(url);
		box.appendChild(row);
	}
}

function openUrl(url) {
	const tab = tabs.find((t) => t.id === activeId);
	if (!tab) return go(newTab(null, true), url);
	return go(tab, url);
}

/* ---------------- navigation ---------------- */
$("#home-form").addEventListener("submit", (e) => {
	e.preventDefault();
	const url = resolve($("#home-input").value);
	if (url) openUrl(url);
});

$("#engine").addEventListener("change", (e) => {
	engine = e.target.value;
	store.set("engine", engine);
});
$("#engine").value = engine;

$("#omni").addEventListener("submit", (e) => {
	e.preventDefault();
	const url = resolve(OMNI.value);
	if (url) openUrl(url);
});

OMNI.addEventListener("focus", () => OMNI.select());

$("#bar").addEventListener("click", (e) => {
	const btn = e.target.closest("[data-act]");
	if (!btn) return;
	const tab = tabs.find((t) => t.id === activeId);
	const act = btn.dataset.act;
	if (act === "back") tab?.frame && tab.frame.back();
	if (act === "fwd") tab?.frame && tab.frame.forward();
	if (act === "reload") tab?.frame && tab.frame.reload();
	if (act === "bookmark") toggleBookmark();
	if (act === "menu") openMenu();
});

$("#new-tab").onclick = () => newTab(null, true);
$("#brand").onclick = () => newTab(null, true);

/* ---------------- bookmarks / menu ---------------- */
function toggleBookmark() {
	const tab = tabs.find((t) => t.id === activeId);
	if (!tab?.url) return;
	const i = bookmarks.indexOf(tab.url);
	if (i >= 0) {
		bookmarks.splice(i, 1);
		toast("Bookmark removed");
	} else {
		bookmarks.unshift(tab.url);
		toast("Bookmarked");
	}
	store.set("bookmarks", bookmarks);
}

const ICON = {
	plus: '<path d="M12 5v14M5 12h14"/>',
	theme: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18"/>',
	trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
	lock: '<rect x="4" y="10" width="16" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
	info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 8h.01"/>',
	star: '<path d="M6 3h12v18l-6-4.5L6 21V3Z"/>',
	logout: '<path d="M15 17l5-5-5-5M20 12H9M12 3H5v18h7"/>',
	grid: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/>',
	shield: '<path d="M12 3l8 3v6c0 4.5-3.2 7.9-8 9-4.8-1.1-8-4.5-8-9V6l8-3Z"/><path d="M9 12l2 2 4-4"/>',
	bolt: '<path d="M13 2L4 14h6l-1 8 9-12h-6l1-8Z"/>',
	check: '<path d="M20 6L9 17l-5-5"/>',
};

function item(label, icon, fn, key) {
	const b = el("button", "item", `<svg viewBox="0 0 24 24">${ICON[icon] || ""}</svg><span>${label}</span>${key ? `<span class="k">${key}</span>` : ""}`);
	b.onclick = () => {
		closePanels();
		fn();
	};
	return b;
}

const menu = $("#menu");
function openMenu() {
	menu.textContent = "";
	menu.appendChild(item("New tab", "plus", () => newTab(null, true), "⌘T"));
	menu.appendChild(item("Toggle theme", "theme", toggleTheme));

	const ab = adblock.stats();
	menu.appendChild(
		item(
			`Ad blocking: ${adblock.adblock ? "on" : "off"}${ab.blocked ? ` · ${ab.blocked} blocked` : ""}`,
			adblock.adblock ? "shield" : "check",
			() => {
				const on = adblock.toggle("adblock");
				store.set("adblock", on);
				toast(on ? "Ad blocking on" : "Ad blocking off");
			},
		),
	);
	menu.appendChild(
		item(`Data saver: ${adblock.dataSaver ? "on" : "off"}`, "bolt", () => {
			const on = adblock.toggle("dataSaver");
			store.set("dataSaver", on);
			toast(on ? "Data saver on — images, media and fonts skipped" : "Data saver off");
		}),
	);

	menu.appendChild(item("Clear history", "trash", () => {
		recents = [];
		store.set("recents", recents);
		renderHome();
		toast("History cleared");
	}));

	if (bookmarks.length) {
		menu.appendChild(el("div", "sep"));
		const h = el("div", "h", "<span>Bookmarks</span>");
		h.style.cssText = "color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.08em;padding:4px 10px";
		menu.appendChild(h);
		for (const url of bookmarks.slice(0, 8)) {
			const b = el("button", "item", `<svg viewBox="0 0 24 24">${ICON.star}</svg><span>${esc(hostOf(url))}</span><span class="k">↗</span>`);
			b.title = url;
			b.onclick = () => {
				closePanels();
				newTab(url, true);
			};
			menu.appendChild(b);
		}
	}

	menu.appendChild(el("div", "sep"));
	menu.appendChild(item("About Prism", "info", () =>
		toast("Scramjet engine. HTTPS is end-to-end: this server only relays encrypted TCP.")
	));
	fetch("/__auth", { method: "HEAD" }).then((r) => {
		if (r.headers.get("x-auth") !== "on") return;
		menu.appendChild(item("Sign out", "logout", () => (location.href = "/__logout")));
	}).catch(() => {});

	menu.hidden = false;
}

function closePanels() {
	menu.hidden = true;
}

function toggleTheme() {
	const light = document.documentElement.classList.toggle("light");
	store.set("theme", light ? "light" : "dark");
}

document.addEventListener("click", (e) => {
	if (!menu.hidden && !e.target.closest("#menu") && !e.target.closest('[data-act="menu"]')) closePanels();
});

/* ---------------- keyboard ---------------- */
document.addEventListener("keydown", (e) => {
	const mod = e.ctrlKey || e.metaKey;
	if (mod && e.key.toLowerCase() === "t") {
		e.preventDefault();
		newTab(null, true);
	} else if (mod && e.key.toLowerCase() === "w") {
		e.preventDefault();
		if (activeId) closeTab(activeId);
	} else if (mod && e.key.toLowerCase() === "l") {
		e.preventDefault();
		OMNI.focus();
	} else if (mod && e.key.toLowerCase() === "r") {
		e.preventDefault();
		const t = tabs.find((x) => x.id === activeId);
		t?.frame && t.frame.reload();
	} else if (e.altKey && e.key === "ArrowLeft") {
		const t = tabs.find((x) => x.id === activeId);
		t?.frame && t.frame.back();
	} else if (e.altKey && e.key === "ArrowRight") {
		const t = tabs.find((x) => x.id === activeId);
		t?.frame && t.frame.forward();
	} else if (e.key === "Escape") {
		closePanels();
	}
});

/* ---------------- session restore ---------------- */
function restoreTabs() {
	const saved = store.get("session", []);
	const urls = Array.isArray(saved) ? saved.filter((u) => typeof u === "string" && u.startsWith("http")) : [];
	if (!urls.length) return newTab(null, true);
	for (const url of urls.slice(0, 8)) newTab(url, false);
	activate(tabs[0].id);
	HOME.classList.add("hidden");
}

setInterval(() => {
	const urls = tabs.map((t) => t.url).filter(Boolean);
	if (urls.length) store.set("session", urls);
}, 4000);

window.addEventListener("beforeunload", () => {
	const urls = tabs.map((t) => t.url).filter(Boolean);
	if (urls.length) store.set("session", urls);
});

/* ---------------- go ---------------- */
renderHome();
// Optional remote backend for the static-shell deployment (config.json: {"wisp":"wss://host/wisp/"})
fetch("/config.json")
	.then((r) => (r.ok ? r.json() : null))
	.then((c) => {
		if (c && typeof c.wisp === "string" && c.wisp) wispEndpoint = c.wisp;
	})
	.catch(() => {})
	.then(() =>
		boot().catch((err) => {
			console.error(err);
			toast("Proxy failed to start. Check the console.");
		}),
	);
