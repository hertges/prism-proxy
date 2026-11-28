// Menu integration: the toggles exist, flip state, persist across reload, and the
// menu renders without breaking the shell.
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME =
	process.env.CHROME ||
	"/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BASE = process.env.BASE || "http://127.0.0.1:8125";
const PORT = 9399;

let pass = 0, fail = 0;
const ok = (c, m) => { c ? (pass++, console.log("  ok   " + m)) : (fail++, console.log("  FAIL " + m)); };

const chrome = spawn(CHROME, [
	`--remote-debugging-port=${PORT}`, "--headless=new", "--no-sandbox", "--disable-gpu",
	"--disable-dev-shm-usage", "--window-size=1280,800",
	"--user-data-dir=/tmp/cdp-menu-" + Date.now(), "about:blank",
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
const boot = async () => {
	for (let i = 0; i < 40; i++) {
		await sleep(500);
		if (await ev(`typeof tabs === "object" && !!window.$scramjetController`).catch(() => false)) break;
	}
	await sleep(2000);
};

await send("Page.navigate", { url: BASE }, S);
await boot();

console.log("menu renders:");
const items = await ev(`(() => { openMenu(); return [...document.querySelectorAll("#menu .item span:first-of-type")].map(e => e.textContent); })()`);
ok(items.some((t) => /Ad blocking: on/.test(t)), `adblock item present: "${items.find((t) => /Ad blocking/.test(t)) || "missing"}"`);
ok(items.some((t) => /Data saver: off/.test(t)), `data saver item present: "${items.find((t) => /Data saver/.test(t)) || "missing"}"`);

console.log("toggle flips state:");
const flipped = await ev(`(() => {
  const find = (re) => [...document.querySelectorAll("#menu .item")].find(b => re.test(b.textContent));
  find(/Ad blocking/).click();
  openMenu();
  return { on: adblock.adblock, stored: JSON.parse(localStorage.getItem("prism:adblock")), label: [...document.querySelectorAll("#menu .item span:first-of-type")].map(e=>e.textContent).find(t=>/Ad blocking/.test(t)) };
})()`);
ok(flipped.on === false, "state is off after click");
ok(flipped.stored === false, "persisted to localStorage");
ok(/Ad blocking: off/.test(flipped.label), `label updated: "${flipped.label}"`);

console.log("survives reload:");
await send("Page.navigate", { url: BASE }, S);
await boot();
const after = await ev(`(() => ({ on: adblock.adblock, size: adblock.stats().size }))()`);
ok(after.on === false, "still off after reload");
ok(after.size > 40000, `list reloaded (${after.size})`);

console.log("data saver blocks heavy assets:");
const ds = await ev(`(async () => {
  const t = tabs.find(x => x.id === activeId);
  const f = ensureFrame(t);
  adblock.toggle("dataSaver");
  const run = async (url, dest) => {
    const props = {};
    await window.$scramjet.Tap.dispatch(f.hooks.fetch.intercept,
      { request: { rawUrl: new URL(url), rawDestination: dest, method: "GET" }, parsed: { url: new URL(url) } }, props);
    return !!props.response;
  };
  const img = await run("https://cdn.jsdelivr.net/photo.jpg", "image");
  const script = await run("https://cdn.jsdelivr.net/app.js", "script");
  const doc = await run("https://cdn.jsdelivr.net/page.html", "document");
  adblock.toggle("dataSaver");
  return { img, script, doc };
})()`);
ok(ds.img === true, "image dropped in data-saver mode");
ok(ds.script === false, "script NOT dropped (site would break)");
ok(ds.doc === false, "document NOT dropped");

console.log(`\n${pass}/${pass + fail} passed`);
ws.close();
chrome.kill("SIGKILL");
process.exit(fail ? 1 : 0);
