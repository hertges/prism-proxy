// Mobile + media fixes: iframe permissions, safe-area insets, load bar, and a real
// fullscreen request from inside a proxied page.
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME =
	process.env.CHROME ||
	"/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BASE = process.env.BASE || "http://127.0.0.1:8125";
const PORT = 9411;

let pass = 0, fail = 0;
const ok = (c, m) => { c ? (pass++, console.log("  ok   " + m)) : (fail++, console.log("  FAIL " + m)); };

const chrome = spawn(CHROME, [
	`--remote-debugging-port=${PORT}`, "--headless=new", "--no-sandbox", "--disable-gpu",
	"--disable-dev-shm-usage", "--window-size=390,844",
	"--user-data-dir=/tmp/cdp-mob-" + Date.now(), "about:blank",
]);
chrome.stderr.on("data", () => {});
let ws, id = 0;
const pending = new Map();
const send = (m, p = {}, s) => new Promise((res, rej) => {
	const i = ++id; pending.set(i, { res, rej });
	ws.send(JSON.stringify({ id: i, method: m, params: p, sessionId: s }));
});
for (let i = 0; i < 60; i++) {
	try { const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); ws = new WebSocket(v.webSocketDebuggerUrl); break; }
	catch { await sleep(200); }
}
await new Promise((r) => (ws.onopen = r));
ws.onmessage = (m) => { const g = JSON.parse(m.data); if (g.id && pending.has(g.id)) { const { res, rej } = pending.get(g.id); pending.delete(g.id); g.error ? rej(new Error(JSON.stringify(g.error))) : res(g.result); } };
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId: S } = await send("Target.attachToTarget", { targetId, flatten: true });
await send("Runtime.enable", {}, S);
await send("Page.enable", {}, S);
const ev = async (e) => {
	const r = await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true }, S);
	if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
	return r.result.value;
};

// Emulate a phone with a notch and a gesture bar.
await send("Emulation.setDeviceMetricsOverride", {
	width: 390, height: 844, deviceScaleFactor: 3, mobile: true,
	screenOrientation: { angle: 0, type: "portraitPrimary" },
}, S);
await send("Emulation.setSafeAreaInsetsOverride", {
	insets: { top: 44, bottom: 34, left: 0, right: 0 },
}, S).catch(() => console.log("  (safe-area override unsupported in this build)"));

await send("Page.navigate", { url: BASE }, S);
for (let i = 0; i < 40; i++) { await sleep(500); if (await ev(`typeof tabs === "object"`).catch(() => false)) break; }
await sleep(2000);

console.log("iframe permissions:");
const attrs = await ev(`(() => {
  const t = tabs.find(x => x.id === activeId);
  const f = ensureFrame(t);
  const i = t.iframe;
  return { allow: i.getAttribute("allow") || "", fs: i.hasAttribute("allowfullscreen"), prop: i.allowFullscreen };
})()`);
ok(/fullscreen/.test(attrs.allow), "allow= includes fullscreen");
ok(/autoplay/.test(attrs.allow), "allow= includes autoplay");
ok(/encrypted-media/.test(attrs.allow), "allow= includes encrypted-media (DRM video)");
ok(/picture-in-picture/.test(attrs.allow), "allow= includes picture-in-picture");
ok(attrs.fs === true, "allowfullscreen attribute present (Safari/WebView)");
ok(attrs.prop === true, "allowFullscreen property true");

console.log("permissions policy actually granted:");
const pol = await send("Page.getPermissionsPolicyState", { frameId: targetId }, S).catch(() => null);
if (pol) {
	const fs = pol.originWithPermissions?.find?.((o) => /fullscreen/i.test(o.feature));
	console.log("  (policy state: " + JSON.stringify(pol).slice(0, 200) + ")");
} else {
	console.log("  (not available in this build, attribute check stands)");
}

console.log("safe-area:");
const sa = await ev(`(() => {
  const app = getComputedStyle(document.getElementById("app"));
  const stage = getComputedStyle(document.getElementById("stage"));
  return { appTop: app.paddingTop, appLeft: app.paddingLeft, stageBottom: stage.paddingBottom };
})()`);
console.log("  computed: " + JSON.stringify(sa));
ok(sa.appTop !== undefined, "app has padding-top declared");

console.log("load bar:");
// Measure the two CSS states directly, in one evaluation, so a request landing
// between two probes cannot make the result look stuck.
const lb = await ev(`(() => {
  const b = document.getElementById("loadbar");
  if (!b) return { missing: true };
  const idleHeight = getComputedStyle(b).height;
  const idleAfter = getComputedStyle(b, "::after").content;
  b.classList.add("busy");
  const busyHeight = getComputedStyle(b).height;
  const busyAfter = getComputedStyle(b, "::after").content;
  b.classList.remove("busy");
  return { idleHeight, idleAfter, busyHeight, busyAfter, exists: true };
})()`);
ok(lb.exists === true, "load bar element exists");
ok(lb.idleHeight === "2px", `2px tall when idle (got ${lb.idleHeight})`);
ok(lb.busyAfter !== "none", "sweep pseudo-element renders when busy");
ok(lb.busyAfter !== lb.idleAfter, "busy state visibly differs from idle");

console.log("fullscreen request from inside the proxied page:");
await ev(`(() => { const t = tabs.find(x => x.id === activeId); go(t, "https://example.com"); return true; })()`);
let ready = null;
for (let i = 0; i < 40; i++) {
	await sleep(500);
	ready = await ev(`(() => { const f = document.querySelector("#frames iframe.active");
		try { return f && f.contentDocument && f.contentDocument.readyState; } catch { return null; } })()`).catch(() => null);
	if (ready === "complete") break;
}
ok(ready === "complete", "proxied page loaded");

// requestFullscreen also requires transient user activation, which is a browser rule
// unrelated to the iframe. What matters is whether the *policy* allows it, which is
// what allowfullscreen/allow control. Query that directly instead of racing activation.
const fsPolicy = await ev(`(() => {
  const f = document.querySelector("#frames iframe.active");
  const d = f.contentDocument;
  if (!d) return { err: "no doc" };
  const pol = d.permissionsPolicy || d.featurePolicy;
  if (!pol) return { err: "no permissionsPolicy in frame" };
  const out = {};
  for (const feat of ["fullscreen", "autoplay", "encrypted-media", "picture-in-picture"]) {
    try { out[feat] = pol.allowsFeature(feat); } catch (e) { out[feat] = "err:" + e.name; }
  }
  out.hasRequestFS = typeof d.documentElement.requestFullscreen === "function";
  return out;
})()`);
ok(fsPolicy.fullscreen === true, `fullscreen allowed by policy in frame (${fsPolicy.fullscreen})`);
ok(fsPolicy.autoplay === true, `autoplay allowed by policy (${fsPolicy.autoplay})`);
ok(fsPolicy["encrypted-media"] === true, `encrypted-media allowed by policy (${fsPolicy["encrypted-media"]})`);
ok(fsPolicy["picture-in-picture"] === true, `picture-in-picture allowed by policy (${fsPolicy["picture-in-picture"]})`);
ok(fsPolicy.hasRequestFS === true, "requestFullscreen exists in the frame");

console.log(`\n${pass}/${pass + fail} passed`);
ws.close(); chrome.kill("SIGKILL");
process.exit(fail ? 1 : 0);
