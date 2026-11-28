// Probe the live Scramjet hook objects so the adblock code is written against
// the real API, not the .d.ts.
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME =
	process.env.CHROME ||
	"/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BASE = process.env.BASE || "http://127.0.0.1:8125";
const PORT = 9377;

const chrome = spawn(CHROME, [
	`--remote-debugging-port=${PORT}`, "--headless=new", "--no-sandbox", "--disable-gpu",
	"--disable-dev-shm-usage", "--window-size=1280,800",
	"--user-data-dir=/tmp/cdp-probe-" + Date.now(), "about:blank",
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
	if (r.exceptionDetails) return { ERR: r.exceptionDetails.exception?.description || r.exceptionDetails.text };
	return r.result.value;
};

await send("Page.navigate", { url: BASE }, S);
for (let i = 0; i < 40; i++) {
	await sleep(500);
	if (await ev(`typeof tabs === "object" && !!window.$scramjetController`).catch(() => false)) break;
}
await sleep(2500);

console.log("=== utils global keys");
console.log(await ev(`Object.keys(window.$scramjetUtils || {}).join(",")`));
console.log("=== $scramjet global keys");
console.log(await ev(`typeof window.$scramjet === "object" ? Object.keys(window.$scramjet).join(",") : typeof window.$scramjet`));
console.log("=== frame hook shape");
console.log(await ev(`(() => {
  const t = tabs.find(x => x.id === activeId);
  const f = ensureFrame(t);
  const h = f.hooks.fetch;
  const out = {};
  out.fetchKeys = Object.keys(h);
  out.intercept = Object.keys(h.intercept || {});
  out.interceptTapType = typeof (h.intercept && h.intercept.tap);
  out.interceptTapKeys = h.intercept && h.intercept.tap ? Object.keys(h.intercept.tap) : null;
  out.interceptKey = h.intercept && h.intercept.key;
  out.hasDispatch = typeof (h.intercept && h.intercept.tap && h.intercept.tap.callbacks);
  return out;
})()`));
console.log("=== DecompressionStream available");
console.log(await ev(`typeof DecompressionStream`));

ws.close();
chrome.kill("SIGKILL");
process.exit(0);
