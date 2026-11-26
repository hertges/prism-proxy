import { spawn } from "node:child_process";

const CHROME = process.env.CHROME || "/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const PORT = 9350;
const BASE = `http://127.0.0.1:${process.env.PRISM_PORT || 8099}/`;
const W = process.env.WIN_W || 1440;
const H = process.env.WIN_H || 900;

const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, "--no-sandbox", "--disable-gpu", `--window-size=${W},${H}`, "about:blank"], { stdio: "ignore" });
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
		const home = document.querySelector("#home");
		const tiles = [...document.querySelectorAll("#shortcuts .tile")];
		const last = tiles[tiles.length - 1]?.getBoundingClientRect();
		const cs = getComputedStyle(home);
		return {
			viewport: innerWidth + "x" + innerHeight,
			stageH: Math.round(document.querySelector("#stage").getBoundingClientRect().height),
			homeScrollH: home.scrollHeight,
			homeClientH: home.clientHeight,
			overflowPx: home.scrollHeight - home.clientHeight,
			lastTileBottom: last ? Math.round(last.bottom) : null,
			stageBottom: Math.round(document.querySelector("#stage").getBoundingClientRect().bottom),
			tileH: Math.round(tiles[0]?.getBoundingClientRect().height || 0),
			h1Size: getComputedStyle(document.querySelector(".hero h1")).fontSize,
			homePadTop: cs.paddingTop,
			homeGap: cs.gap,
		};
	})()`,
	returnByValue: true,
});
console.log(JSON.stringify(result.value, null, 2));
ws.close();
chrome.kill("SIGKILL");
