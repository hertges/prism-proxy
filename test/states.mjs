import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

const CHROME = process.env.CHROME || "/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const PORT = 9349;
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

const shot = async (name) => {
	const { data } = await send("Page.captureScreenshot", { format: "png" });
	writeFileSync(`/opt/data/cache/scratch/${name}.png`, Buffer.from(data, "base64"));
	console.log(`wrote ${name}.png`);
};

await send("Page.enable");
await send("Page.navigate", { url: BASE });
await sleep(4000);

// light mode via the same store key the app reads
await send("Runtime.evaluate", { expression: `localStorage.setItem("prism:theme", JSON.stringify("light")); location.reload();` });
await sleep(4500);
await shot("prism-light");

// back to dark, then load a real proxied page
await send("Runtime.evaluate", { expression: `localStorage.setItem("prism:theme", JSON.stringify("dark")); location.reload();` });
await sleep(4500);
await send("Runtime.evaluate", { expression: `document.querySelector("#home-input").value = "https://en.wikipedia.org/wiki/Web_proxy"; document.querySelector("#home-form").requestSubmit();` });
await sleep(9000);
await shot("prism-page");

const { result } = await send("Runtime.evaluate", {
	expression: `(() => {
		const f = document.querySelector("#frames iframe.active");
		return { hasActiveFrame: !!f, src: f?.src.slice(0,80), homeHidden: document.querySelector("#home").classList.contains("hidden"), lockOn: document.querySelector("#omni-lock").classList.contains("on"), omni: document.querySelector("#omni-input").value.slice(0,60), tabLabel: document.querySelector("#tabs .tab.active .label")?.textContent };
	})()`,
	returnByValue: true,
});
console.log(JSON.stringify(result.value, null, 2));
ws.close();
chrome.kill("SIGKILL");
