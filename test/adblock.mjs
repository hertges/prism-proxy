// Adblock correctness. Tests the matcher, then blocks a real ad request by
// dispatching through the frame's own hook — the same path a page's subresource
// takes. A fetch() from the shell page would never enter the frame's tap, so
// testing it that way proves nothing.
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME =
	process.env.CHROME ||
	"/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BASE = process.env.BASE || "http://127.0.0.1:8125";
const PORT = 9388;

let pass = 0, fail = 0;
const ok = (c, m) => { c ? (pass++, console.log("  ok   " + m)) : (fail++, console.log("  FAIL " + m)); };

const chrome = spawn(CHROME, [
	`--remote-debugging-port=${PORT}`, "--headless=new", "--no-sandbox", "--disable-gpu",
	"--disable-dev-shm-usage", "--window-size=1280,800",
	"--user-data-dir=/tmp/cdp-ab-" + Date.now(), "about:blank",
]);
chrome.stderr.on("data", () => {});

let ws, id = 0;
const pending = new Map();
const send = (m, p = {}, s) =>
	new Promise((res, rej) => {
		const i = ++id;
		pending.set(i, { res, rej });
		ws.send(JSON.stringify({ id: i, method: m, params: p, sessionId: s }));
	});

for (let i = 0; i < 60; i++) {
	try {
		const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
		ws = new WebSocket(v.webSocketDebuggerUrl);
		break;
	} catch { await sleep(200); }
}
await new Promise((r) => (ws.onopen = r));
ws.onmessage = (m) => {
	const g = JSON.parse(m.data);
	if (g.id && pending.has(g.id)) {
		const { res, rej } = pending.get(g.id);
		pending.delete(g.id);
		g.error ? rej(new Error(JSON.stringify(g.error))) : res(g.result);
	}
};

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId: S } = await send("Target.attachToTarget", { targetId, flatten: true });
await send("Runtime.enable", {}, S);
await send("Page.enable", {}, S);
const ev = async (e) => {
	const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }, S);
	if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
	return r.result.value;
};

await send("Page.navigate", { url: BASE }, S);
for (let i = 0; i < 40; i++) {
	await sleep(500);
	if (await ev(`typeof tabs === "object" && !!window.$scramjetController`).catch(() => false)) break;
}
await sleep(2500);

// One helper that runs a request through the frame's intercept hook and reports
// what the hook decided, without touching the network when it blocks.
await ev(`window.__probe = async (url, dest) => {
  const t = tabs.find(x => x.id === activeId);
  const f = ensureFrame(t);
  const hook = f.hooks.fetch.intercept;
  const props = {};
  const ctx = {
    request: { rawUrl: new URL(url), rawDestination: dest || "script", method: "GET" },
    parsed: { url: new URL(url) },
  };
  await window.$scramjet.Tap.dispatch(hook, ctx, props);
  return props.response ? { blocked: true, status: props.response.status, len: String(props.response.body ?? "").length } : { blocked: false };
}`);

console.log("list load:");
const st = await ev(`(async () => { await adblock.load(); return adblock.stats(); })()`);
ok(st.size > 40000, `list loaded (${st.size} entries)`);
ok(st.size < 60000, "list is trimmed, not the raw 81k feed");

console.log("blocking via the real hook:");
const cases = [
	["https://doubleclick.net/pixel", "script", true, "doubleclick.net"],
	["https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js", "script", true, "googlesyndication ad script"],
	["https://a.b.c.doubleclick.net/x.gif", "image", true, "deep subdomain blocked by suffix"],
	["https://example.com/", "document", false, "example.com allowed"],
	["https://notdoubleclick.net/ad.js", "script", false, "notdoubleclick.net not a substring match"],
	["https://cdn.jsdelivr.net/npm/x.js", "script", false, "jsdelivr CDN allowed"],
];
for (const [url, dest, want, label] of cases) {
	const r = await ev(`window.__probe(${JSON.stringify(url)}, ${JSON.stringify(dest)})`);
	ok(r.blocked === want, `${label} -> ${r.blocked ? "blocked" : "allowed"}`);
}

const shape = await ev(`window.__probe("https://doubleclick.net/pixel","script")`);
ok(shape.status === 204, `blocked response is 204 (got ${shape.status})`);
ok(shape.len === 0, "blocked response has an empty body");

console.log("toggle:");
const toggled = await ev(`(async () => {
  adblock.toggle("adblock");
  const off = await window.__probe("https://doubleclick.net/pixel","script");
  adblock.toggle("adblock");
  const on = await window.__probe("https://doubleclick.net/pixel","script");
  return { off: off.blocked, on: on.blocked, enabled: adblock.adblock };
})()`);
ok(toggled.off === false, "disabled -> request passes through");
ok(toggled.on === true, "re-enabled -> blocked again");

console.log("counter:");
const counted = await ev(`(async () => {
  const before = adblock.stats().blocked;
  await window.__probe("https://doubleclick.net/a","script");
  await window.__probe("https://doubleclick.net/b","script");
  return adblock.stats().blocked - before;
})()`);
ok(counted === 2, `blocked counter incremented by 2 (got ${counted})`);

console.log("page still renders with the blocker active:");
await ev(`(() => { const t = tabs.find(x => x.id === activeId); go(t, "https://example.com"); return true; })()`);
let page = null;
for (let i = 0; i < 40; i++) {
	await sleep(500);
	page = await ev(`(() => { const f = document.querySelector("#frames iframe.active"); if (!f) return null;
		try { const d = f.contentDocument; return d ? { title: d.title, len: (d.body?.innerText||"").length } : null; } catch { return null; } })()`).catch(() => null);
	if (page && page.len > 20) break;
}
ok(!!page && page.len > 20, `example.com rendered (${page?.len || 0} bytes, "${page?.title || ""}")`);

console.log(`\n${pass}/${pass + fail} passed`);
ws.close();
chrome.kill("SIGKILL");
process.exit(fail ? 1 : 0);
