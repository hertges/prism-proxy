// Visibility probe: what actually paints in #stage on a fresh load?
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME =
	process.env.CHROME ||
	"/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BASE = process.argv[2] || `http://localhost:${process.env.PRISM_PORT || 8099}`;
const PORT = 9345;

const chrome = spawn(CHROME, [`--remote-debugging-port=${PORT}`, "--headless=new", "--no-sandbox",
	"--disable-gpu", "--disable-dev-shm-usage", "--window-size=1440,900",
	"--user-data-dir=/tmp/cdp-vis-" + Date.now(), "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
chrome.stderr.on("data", () => {});

let ws, id = 0;
const pending = new Map();
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
	const msgId = ++id;
	pending.set(msgId, { resolve, reject });
	ws.send(JSON.stringify({ id: msgId, method, params, sessionId }));
});
const getWs = async () => {
	for (let i = 0; i < 60; i++) {
		try { return (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()).webSocketDebuggerUrl; }
		catch { await sleep(200); }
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
const ev = async (expr) => {
	const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, S);
	if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
	return r.result.value;
};

await send("Page.navigate", { url: BASE }, S);
await sleep(4000);

console.log(JSON.stringify(await ev(`(() => {
	const home = document.querySelector("#home");
	const frames = [...document.querySelectorAll("#frames iframe")];
	const center = document.elementFromPoint(innerWidth/2, innerHeight/2);
	const cs = home && getComputedStyle(home);
	return {
		homeDisplay: cs && cs.display,
		homeVisible: !!(home && home.offsetParent !== null && home.getBoundingClientRect().height > 0),
		homeRect: home ? (({width,height,top})=>({width,height,top}))(home.getBoundingClientRect()) : null,
		frameCount: frames.length,
		activeFrames: frames.filter(f => getComputedStyle(f).display !== "none").map(f => ({ src: f.src.slice(0,60), bg: getComputedStyle(f).backgroundColor })),
		elementAtCenter: center ? (center.tagName + "#" + (center.id||"") + "." + (center.className||"")) : null,
		stageBg: getComputedStyle(document.querySelector("#stage")).backgroundColor,
		bodyBg: getComputedStyle(document.body).backgroundColor,
		shortcutTiles: document.querySelectorAll("#shortcuts .tile").length,
		heroH1: document.querySelector(".hero h1")?.textContent,
	};
})()`), null, 2));

ws.close();
chrome.kill("SIGKILL");
process.exit(0);
