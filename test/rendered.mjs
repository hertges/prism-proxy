// Loads a proxied page through BASE and reports what actually rendered, plus a shot.
// Usage: BASE=http://127.0.0.1:8787 node test/rendered.mjs [outfile]
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFile } from "node:fs/promises";

const CHROME =
	process.env.CHROME ||
	"/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BASE = process.env.BASE || "http://127.0.0.1:8080";
const OUT = process.argv[2] || "/opt/data/cache/scratch/rendered.png";
const PORT = 9361;

const chrome = spawn(CHROME, [
	`--remote-debugging-port=${PORT}`,
	"--headless=new",
	"--no-sandbox",
	"--disable-gpu",
	"--disable-dev-shm-usage",
	"--window-size=1280,800",
	"--user-data-dir=/tmp/cdp-rend-" + Date.now(),
	"about:blank",
]);
chrome.stderr.on("data", () => {});

let ws, id = 0;
const pending = new Map();
const send = (method, params = {}, sessionId) =>
	new Promise((resolve, reject) => {
		const msgId = ++id;
		pending.set(msgId, { resolve, reject });
		ws.send(JSON.stringify({ id: msgId, method, params, sessionId }));
	});

for (let i = 0; i < 60; i++) {
	try {
		const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
		ws = new WebSocket(v.webSocketDebuggerUrl);
		break;
	} catch {
		await sleep(200);
	}
}
await new Promise((r) => (ws.onopen = r));
ws.onmessage = (m) => {
	const msg = JSON.parse(m.data);
	if (msg.id && pending.has(msg.id)) {
		const { resolve, reject } = pending.get(msg.id);
		pending.delete(msg.id);
		msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
	}
};

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const S = sessionId;
await send("Runtime.enable", {}, S);
await send("Page.enable", {}, S);

const ev = async (expr) => {
	const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, S);
	if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
	return r.result.value;
};

await send("Page.navigate", { url: BASE }, S);
for (let i = 0; i < 40; i++) {
	await sleep(500);
	if (await ev(`typeof tabs === "object" && !!window.$scramjetController`).catch(() => false)) break;
}
// The shell reloads itself once the service worker takes control; acting before that
// reload drops the tab we navigated and the probe sees no iframe at all.
await sleep(3000);
for (let i = 0; i < 20; i++) {
	if (await ev(`typeof tabs === "object" && !!document.querySelector("#shortcuts .tile")`).catch(() => false)) break;
	await sleep(500);
}

await ev(`(() => { const t = tabs.find(x => x.id === activeId); go(t, "https://example.com"); return true; })()`).catch(() => {});

let info = null;
for (let i = 0; i < 40; i++) {
	await sleep(500);
	info = await ev(`(() => {
		const f = document.querySelector('#frames iframe.active');
		if (!f) return { stage: "no iframe" };
		let d = null;
		try { d = f.contentDocument; } catch (e) { return { stage: "cross-origin", err: e.message }; }
		if (!d) return { stage: "no doc" };
		return {
			stage: "doc",
			title: d.title || "",
			bodyLen: (d.body?.innerText || "").length,
			htmlLen: d.documentElement?.outerHTML.length || 0,
			hasH1: !!d.querySelector("h1"),
			h1: d.querySelector("h1")?.textContent || "",
			ready: d.readyState,
			src: (f.src || "").slice(0, 100),
		};
	})()`);
	if (info.bodyLen > 20) break;
}

const shot = await send("Page.captureScreenshot", { format: "png" }, S);
await writeFile(OUT, Buffer.from(shot.data, "base64"));
console.log(JSON.stringify(info));
console.log("shot:", OUT);

ws.close();
chrome.kill("SIGKILL");
process.exit(0);
