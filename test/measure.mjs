import { spawn } from "node:child_process";

const CHROME = process.env.CHROME || "/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const PORT = 9346;
const URL_ = `http://127.0.0.1:${process.env.PRISM_PORT || 8099}/`;

const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, "--no-sandbox", "--disable-gpu", "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function wsUrl() {
	for (let i = 0; i < 60; i++) {
		try {
			const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
			const t = (await r.json()).find((x) => x.type === "page");
			if (t?.webSocketDebuggerUrl) return t.webSocketDebuggerUrl;
		} catch {}
		await sleep(250);
	}
	throw new Error("no target");
}

const ws = new WebSocket(await wsUrl());
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
ws.addEventListener("message", (e) => {
	const m = JSON.parse(e.data);
	if (m.id && pending.has(m.id)) pending.get(m.id)(m), pending.delete(m.id);
});
const send = (method, params = {}) => new Promise((res, rej) => {
	const i = ++id;
	pending.set(i, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
	ws.send(JSON.stringify({ id: i, method, params }));
});

await send("Page.enable");
await send("Page.navigate", { url: URL_ });
await sleep(4000);

const { result } = await send("Runtime.evaluate", {
	expression: `(() => {
		const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), w: Math.round(b.width), cx: Math.round(b.left + b.width/2) }; };
		const tiles = [...document.querySelectorAll("#shortcuts .tile")].map(t => Math.round(t.getBoundingClientRect().left));
		const rows = [...new Set([...document.querySelectorAll("#shortcuts .tile")].map(t => Math.round(t.getBoundingClientRect().top)))];
		return {
			input: r("#home-input"), row: r("#home-form .row"), hero: r(".hero"), h1: r(".hero h1"),
			grid: r("#shortcuts"), recents: r("#recents"),
			tileLefts: tiles, tileRows: rows,
			viewport: innerWidth,
		};
	})()`,
	returnByValue: true,
});
console.log(JSON.stringify(result.value, null, 2));
ws.close();
chrome.kill("SIGKILL");
