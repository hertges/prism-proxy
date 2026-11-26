// Captures the shell so a human (or a vision model) can judge the design.
// Usage: node test/shot.mjs [url] [out.png] [width] [height]
import { spawn } from "node:child_process";
import { writeFile, mkdir } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME =
	process.env.CHROME ||
	"/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BASE = process.argv[2] || `http://localhost:${process.env.PRISM_PORT || 8099}`;
const OUT = process.argv[3] || "/opt/data/cache/scratch/prism-home.png";
const W = Number(process.argv[4]) || 1440;
const H = Number(process.argv[5]) || 900;
const PORT = 9344;

const chrome = spawn(
	CHROME,
	[
		`--remote-debugging-port=${PORT}`,
		"--headless=new",
		"--no-sandbox",
		"--disable-gpu",
		"--disable-dev-shm-usage",
		`--window-size=${W},${H}`,
		"--user-data-dir=/tmp/cdp-shot-" + Date.now(),
		"about:blank",
	],
	{ stdio: ["ignore", "ignore", "pipe"] },
);
chrome.stderr.on("data", () => {});

let ws, id = 0;
const pending = new Map();
const send = (method, params = {}, sessionId) =>
	new Promise((resolve, reject) => {
		const msgId = ++id;
		pending.set(msgId, { resolve, reject });
		ws.send(JSON.stringify({ id: msgId, method, params, sessionId }));
	});

const getWs = async () => {
	for (let i = 0; i < 60; i++) {
		try {
			return (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl;
		} catch {
			await sleep(200);
		}
	}
	throw new Error("chrome did not start");
};

ws = new WebSocket(await getWs());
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
const { sessionId: S } = await send("Target.attachToTarget", { targetId, flatten: true });
await send("Page.enable", {}, S);
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 2, mobile: W < 600 }, S);

if (process.env.PRISM_PASSWORD) {
	await send("Page.navigate", { url: BASE + "/" }, S);
	await sleep(900);
	await send(
		"Runtime.evaluate",
		{
			expression: `(() => { const f=document.createElement("form"); f.method="POST"; f.action="/__auth";
			const i=document.createElement("input"); i.name="password"; i.value=${JSON.stringify(process.env.PRISM_PASSWORD)};
			f.appendChild(i); document.body.appendChild(f); f.submit(); return 1; })()`,
		},
		S,
	);
	await sleep(1800);
}

await send("Page.navigate", { url: BASE }, S);
await sleep(3500);

await writeFile(OUT, Buffer.from((await send("Page.captureScreenshot", { format: "png" }, S)).data, "base64"));
console.log("wrote", OUT);
ws.close();
chrome.kill("SIGKILL");
process.exit(0);
