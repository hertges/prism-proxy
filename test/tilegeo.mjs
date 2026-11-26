import { spawn } from "node:child_process";

const CHROME = process.env.CHROME || "/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const PORT = 9351;
const BASE = `http://127.0.0.1:${process.env.PRISM_PORT || 8099}/`;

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
await send("Page.navigate", { url: BASE });
await sleep(4200);

const { result } = await send("Runtime.evaluate", {
	expression: `(() => {
		const tiles = [...document.querySelectorAll("#shortcuts .tile")];
		const t = tiles[0];
		const tr = t.getBoundingClientRect();
		const ico = t.querySelector(".ico").getBoundingClientRect();
		const name = t.querySelector(".name").getBoundingClientRect();
		const cs = getComputedStyle(t);
		// gaps from the grid
		const g = getComputedStyle(document.querySelector("#shortcuts"));
		const rects = tiles.slice(0,6).map(x => x.getBoundingClientRect());
		return {
			tileH: Math.round(tr.height),
			topGap: Math.round(ico.top - tr.top),
			bottomGap: Math.round(tr.bottom - name.bottom),
			padTop: cs.paddingTop, padBottom: cs.paddingBottom,
			justify: cs.justifyContent,
			gridColGap: g.columnGap, gridRowGap: g.rowGap,
			colGapPx: Math.round(rects[1].left - rects[0].right),
			rowGapPx: Math.round(rects[3].top - rects[0].bottom),
			tileWidth: Math.round(tr.width),
		};
	})()`,
	returnByValue: true,
});
console.log(JSON.stringify(result.value, null, 2));
ws.close();
chrome.kill("SIGKILL");
