// Minimal CDP driver: loads the proxy UI, drives it, reports real results.
// Usage: node test/e2e.mjs [url]
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME =
	process.env.CHROME ||
	"/opt/data/.cache/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell";
const BASE = process.argv[2] || `http://localhost:${process.env.PRISM_PORT || 8099}`;
const PORT = 9333;

const chrome = spawn(
	CHROME,
	[
		`--remote-debugging-port=${PORT}`,
		"--headless=new",
		"--no-sandbox",
		"--disable-gpu",
		"--disable-dev-shm-usage",
		"--user-data-dir=/tmp/cdp-profile-" + Date.now(),
		"about:blank",
	],
	{ stdio: ["ignore", "ignore", "pipe"] },
);
chrome.stderr.on("data", () => {});

let ws;
let id = 0;
const pending = new Map();
const events = [];
const consoleMsgs = [];

function send(method, params = {}, sessionId) {
	return new Promise((resolve, reject) => {
		const msgId = ++id;
		pending.set(msgId, { resolve, reject });
		ws.send(JSON.stringify({ id: msgId, method, params, sessionId }));
	});
}

async function connect() {
	for (let i = 0; i < 60; i++) {
		try {
			const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
			const v = await r.json();
			return v.webSocketDebuggerUrl;
		} catch {
			await sleep(200);
		}
	}
	throw new Error("chrome did not start");
}

const versionUrl = await connect();
ws = new WebSocket(versionUrl);
await new Promise((r) => (ws.onopen = r));
ws.onmessage = (m) => {
	const msg = JSON.parse(m.data);
	if (msg.id && pending.has(msg.id)) {
		const { resolve, reject } = pending.get(msg.id);
		pending.delete(msg.id);
		msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
	} else if (msg.method) {
		events.push(msg);
		if (msg.method === "Runtime.consoleAPICalled") {
			consoleMsgs.push(
				msg.params.type + ": " + msg.params.args.map((a) => a.value ?? a.description ?? "").join(" "),
			);
		}
		if (msg.method === "Runtime.exceptionThrown") {
			consoleMsgs.push("EXCEPTION: " + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
		}
	}
};

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const S = sessionId;

await send("Runtime.enable", {}, S);
await send("Page.enable", {}, S);
await send("Log.enable", {}, S);
await send("Network.enable", {}, S);

const evaluate = async (expr, awaitPromise = true) => {
	const res = await send(
		"Runtime.evaluate",
		{ expression: expr, awaitPromise, returnByValue: true, userGesture: true },
		S,
	);
	if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
	return res.result.value;
};

// If the instance is password protected, log in before touching the shell.
// PRISM_PASSWORD is the canonical name; PW is accepted because that is what the
// other tests in this directory use.
const PASS = process.env.PRISM_PASSWORD || process.env.PW || "";
if (PASS) {
	await send("Page.navigate", { url: BASE + "/" }, S);
	await sleep(800);
	await evaluate(
		`(() => {
			const f = document.createElement("form");
			f.method = "POST"; f.action = "/__auth";
			const i = document.createElement("input");
			i.name = "password"; i.value = ${JSON.stringify(PASS)};
			f.appendChild(i); document.body.appendChild(f); f.submit();
			return true;
		})()`,
	).catch(() => {});
	await sleep(2000);
}

const results = [];
const check = (name, pass, detail = "") => {
	results.push({ name, pass, detail });
	console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

try {
	await send("Page.navigate", { url: BASE }, S);

	// The shell registers its service worker on first load and reloads itself once
	// it takes control — poll instead of guessing at a sleep duration.
	let ready = false;
	for (let i = 0; i < 40; i++) {
		await sleep(500);
		ready = await evaluate(
			`typeof tabs === "object" && !!document.querySelector("#shortcuts .tile") && !!window.$scramjetController`,
		).catch(() => false);
		if (ready) break;
	}
	check("shell booted", ready);

	// The SW can still be mid-activation at the point the shell first renders.
	// Wait for controller, then for a stable frame, before asserting on either.
	for (let i = 0; i < 40; i++) {
		const state = await evaluate(`(async () => {
			const r = await navigator.serviceWorker.getRegistration();
			return r && r.active ? "active" : "pending";
		})()`).catch(() => "pending");
		if (state === "active") break;
		await sleep(500);
	}
	for (let i = 0; i < 40; i++) {
		const hasFrame = await evaluate(`(() => {
			const t = tabs.find(x => x.id === activeId);
			return !!t && !!t.frame;
		})()`).catch(() => false);
		if (hasFrame) break;
		await sleep(500);
	}

	check("page title", (await evaluate("document.title")) === "Prism");
	check("home rendered", await evaluate("!!document.querySelector('#home-form')"));
	check("shortcut tiles", (await evaluate("document.querySelectorAll('#shortcuts .tile').length")) > 3);
	check("engine bundles loaded", await evaluate("!!window.$scramjet && !!window.$scramjetController && !!window.LibcurlTransport && !!window.$scramjetUtils"));

	const swState = await evaluate(`(async () => {
		const r = await navigator.serviceWorker.getRegistration();
		return r ? (r.active ? "active" : r.installing ? "installing" : "waiting") : "none";
	})()`);
	check("service worker active", swState === "active", swState);

	const isolated = await evaluate("crossOriginIsolated");
	check("crossOriginIsolated", isolated === true, String(isolated));

	// drive a real proxied navigation
	const target = process.env.TARGET || "https://example.com";
	await evaluate(`(() => {
		const tab = tabs.find(t => t.id === activeId);
		go(tab, ${JSON.stringify(target)});
		return true;
	})()`);

	let frameInfo = null;
	for (let i = 0; i < 40; i++) {
		await sleep(500);
		frameInfo = await evaluate(`(() => {
			const f = document.querySelector('#frames iframe.active');
			if (!f) return { ok: false, why: "no active iframe" };
			let doc = null, title = "", body = "";
			try { doc = f.contentDocument; } catch (e) { return { ok: false, why: "cross-origin: " + e.message }; }
			if (!doc) return { ok: false, why: "no contentDocument" };
			title = doc.title || "";
			body = (doc.body && doc.body.innerText || "").slice(0, 300);
			return { ok: !!title || body.length > 20, title, body, src: f.src.slice(0, 120) };
		})()`);
		if (frameInfo.ok) break;
	}
	check("proxied page rendered", frameInfo?.ok === true, JSON.stringify(frameInfo).slice(0, 300));

	const targetHost = new URL(target).hostname.replace(/^www\./, "");
	check("tab labelled with host", (await evaluate("document.querySelector('.tab .label')?.textContent || ''")) === targetHost);
	check("omnibox shows url", (await evaluate("document.querySelector('#omni-input').value")).includes(targetHost));
	check("recent list recorded", (await evaluate("document.querySelectorAll('#recents .recent').length")) > 0);

	// reload + back must not throw. The shell re-registers its service worker once
	// on boot and replaces tabs, so wait for a live frame instead of assuming one.
	let reloaded = false;
	for (let i = 0; i < 30; i++) {
		reloaded = await evaluate(`(() => {
			const t = tabs.find(x => x.id === activeId);
			if (!t || !t.frame) return false;
			t.frame.reload();
			return true;
		})()`);
		if (reloaded) break;
		await sleep(500);
	}
	check("reload has a live frame", reloaded === true);
	let afterReload = null;
	for (let i = 0; i < 30; i++) {
		await sleep(500);
		afterReload = await evaluate(`(() => {
			const f = document.querySelector('#frames iframe.active');
			return { title: f.contentDocument?.title || "", bodyLen: (f.contentDocument?.body?.innerText || "").length };
		})()`);
		if (afterReload.bodyLen > 20 || afterReload.title) break;
	}
	check("reload keeps page", afterReload.bodyLen > 20 || !!afterReload.title, JSON.stringify(afterReload));

	const errCount = consoleMsgs.filter((m) => m.startsWith("EXCEPTION")).length;
	check("no uncaught exceptions", errCount === 0, consoleMsgs.filter((m) => m.startsWith("EXCEPTION")).slice(0, 3).join(" | "));
} catch (err) {
	check("harness", false, err.message);
} finally {
	const failed = results.filter((r) => !r.pass);
	console.log("\n--- console (last 25) ---");
	console.log(consoleMsgs.slice(-25).join("\n"));
	console.log(`\n${results.length - failed.length}/${results.length} passed`);
	ws.close();
	chrome.kill("SIGKILL");
	process.exit(failed.length ? 1 : 0);
}
