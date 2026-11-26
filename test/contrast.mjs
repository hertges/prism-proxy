import { spawn } from "node:child_process";

const CHROME = process.env.CHROME || "/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const PORT = 9348;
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
await sleep(4000);

// Resolve the real painted background by walking up until a non-transparent colour.
const EXPR = `(() => {
	const parse = (s) => { const m = s.match(/[\\d.]+/g); return m ? m.slice(0,3).map(Number) : null; };
	const lin = (c) => { c /= 255; return c <= 0.03928 ? c/12.92 : Math.pow((c+0.055)/1.055, 2.4); };
	const lum = ([r,g,b]) => 0.2126*lin(r) + 0.7152*lin(g) + 0.0722*lin(b);
	const ratio = (a,b) => { const x = lum(a), y = lum(b); const hi = Math.max(x,y), lo = Math.min(x,y); return (hi+0.05)/(lo+0.05); };
	const bgOf = (el) => {
		for (let e = el; e; e = e.parentElement) {
			const c = parse(getComputedStyle(e).backgroundColor);
			if (c && getComputedStyle(e).backgroundColor !== "rgba(0, 0, 0, 0)") return c;
		}
		return [255,255,255];
	};
	const probe = (sel, label) => {
		const el = document.querySelector(sel);
		if (!el) return { label, missing: true };
		const fg = parse(getComputedStyle(el).color);
		const bg = bgOf(el);
		return { label, fg: getComputedStyle(el).color, bg: "rgb(" + bg.join(",") + ")", ratio: +ratio(fg, bg).toFixed(2) };
	};
	return [
		probe(".hero h1", "headline"),
		probe(".hero p", "subtitle"),
		probe("#home-input::placeholder", "placeholder"),
		probe(".tile span:last-child", "tile label"),
		probe("#home-input", "home input"),
		probe(".tab .label", "tab label"),
		probe("#engine", "engine select"),
	];
})()`;

const run = async (theme) => {
	await send("Runtime.evaluate", { expression: `localStorage.setItem("prism:theme", JSON.stringify(${JSON.stringify(theme)})); location.reload();` });
	await sleep(4200);
	const { result } = await send("Runtime.evaluate", { expression: EXPR, returnByValue: true, awaitPromise: false });
	console.log(`\n== ${theme} ==`);
	for (const r of result.value) {
		if (r.missing) { console.log(`  ${r.label}: MISSING`); continue; }
		const flag = r.ratio < 4.5 ? "  <-- LOW" : "";
		console.log(`  ${r.label.padEnd(14)} ${String(r.ratio).padStart(5)}:1  fg ${r.fg} on ${r.bg}${flag}`);
	}
};

await run("dark");
await run("light");
await send("Runtime.evaluate", { expression: `localStorage.setItem("prism:theme", JSON.stringify("dark"))` });
ws.close();
chrome.kill("SIGKILL");
