import http from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";
import crypto from "node:crypto";
import express from "express";
import { server as wisp } from "@mercuryworkshop/wisp-js/server";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// resolve package dirs from the main entry, which every package does export
const pkgDir = (name) =>
	path.dirname(path.dirname(fileURLToPath(import.meta.resolve(name))));

// SERVER_PORT: Botkeep and some PaaS inject this instead of PORT
const PORT = Number(process.env.PORT || process.env.SERVER_PORT) || 8080;
const PASSWORD = process.env.PROXY_PASSWORD || "";
const SECRET = process.env.PROXY_SECRET || crypto.randomBytes(32).toString("hex");
const NODE_ENV = process.env.NODE_ENV || "production";

// ---- wisp: the TCP tunnel every proxied request goes through ----
wisp.options.allow_udp_streams = true;
wisp.options.allow_private_ips = false;
wisp.options.allow_loopback_ips = false;
wisp.options.stream_limit_total = 200;
// ponytail: stream_limit_per_host crashes wisp-js 0.4.1 (for...of over an object); upgrade when fixed upstream
if (process.env.WISP_DNS) {
	wisp.options.dns_servers = process.env.WISP_DNS.split(",").map((s) => s.trim());
}

// ---- optional password gate (set PROXY_PASSWORD to enable) ----
const sign = (v) => crypto.createHmac("sha256", SECRET).update(v).digest("hex");
const expected = PASSWORD ? sign("ok:" + PASSWORD) : "";
const cookies = (req) =>
	Object.fromEntries(
		(req.headers.cookie || "")
			.split(";")
			.map((c) => c.trim().split("="))
			.filter((p) => p.length === 2),
	);
const authed = (req) => {
	if (!PASSWORD) return true;
	const c = cookies(req);
	return c.session === expected;
};

const LOGIN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d12;color:#e8ecf5;
font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
.card{width:min(360px,90vw);background:#12151d;border:1px solid #232836;border-radius:18px;padding:28px}
h1{margin:0 0 4px;font-size:20px}p{margin:0 0 20px;color:#8b93a7;font-size:13px}
input{width:100%;padding:12px 14px;border-radius:11px;border:1px solid #2a3040;background:#0b0d12;
color:#e8ecf5;font-size:15px;outline:none}
input:focus{border-color:#4f7cff}
button{margin-top:12px;width:100%;padding:12px;border:0;border-radius:11px;background:#4f7cff;color:#fff;
font-size:15px;font-weight:600;cursor:pointer}
.err{margin-top:12px;color:#ff6b6b;font-size:13px}
</style></head><body><form class="card" method="POST" action="/__auth">
<h1>Private proxy</h1><p>Enter the access password.</p>
<input type="password" name="password" autofocus autocomplete="current-password" placeholder="Password">
<button type="submit">Unlock</button>__ERR__</form></body></html>`;

const app = express();
app.disable("x-powered-by");

app.use((req, res, next) => {
	res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
	res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
	res.setHeader("X-Content-Type-Options", "nosniff");
	res.setHeader("Referrer-Policy", "no-referrer");
	next();
});

app.use(express.urlencoded({ extended: false, limit: "4kb" }));

app.get("/__auth", (req, res) => {
	res.setHeader("X-Auth", PASSWORD ? "on" : "off");
	res.json({ passwordRequired: !!PASSWORD, authed: authed(req) });
});

app.post("/__auth", (req, res) => {
	const pw = String(req.body?.password || "");
	const ok = PASSWORD && crypto.timingSafeEqual(Buffer.from(sign("ok:" + pw)), Buffer.from(expected));
	if (!ok) return res.status(401).send(LOGIN_PAGE.replace("__ERR__", '<div class="err">Wrong password.</div>'));
	res.setHeader("Set-Cookie", `session=${expected}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${NODE_ENV === "production" ? "; Secure" : ""}`);
	res.redirect(303, "/");
});

app.get("/__logout", (req, res) => {
	res.setHeader("Set-Cookie", "session=; Path=/; Max-Age=0");
	res.redirect(303, "/");
});

if (PASSWORD) {
	app.use((req, res, next) => {
		if (authed(req)) return next();
		if (req.path.startsWith("/wisp/")) return res.status(401).end();
		return res.status(401).type("html").send(LOGIN_PAGE.replace("__ERR__", ""));
	});
}

// engine + shell assets never cached long; the SW must stay fresh
const noCache = (res) => res.setHeader("Cache-Control", "no-cache");
app.get("/sw.js", (req, res) => {
	noCache(res);
	res.setHeader("Service-Worker-Allowed", "/");
	res.sendFile(path.join(__dirname, "public/sw.js"));
});

app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"] }));

// Ad/tracker blocklist, gzipped at rest. Kept out of the app code so the list can be
// swapped without touching server.js; see "Ad blocking" in README.md to regenerate.
app.get("/adblock.txt.gz", (req, res) => {
	const file = path.join(__dirname, "public/adblock.txt.gz");
	res.type("application/gzip");
	noCache(res);
	res.sendFile(file, (err) => {
		if (err && !res.headersSent) res.status(404).end();
	});
});

// scramjet runtime: rewriter bundle, wasm, service-worker glue, transport
const scram = path.join(pkgDir("@mercuryworkshop/scramjet"), "dist");
const ctrl = path.join(pkgDir("@mercuryworkshop/scramjet-controller"), "dist");
const utils = path.join(pkgDir("@mercuryworkshop/scramjet-utils"), "dist");
const libcurl = path.join(pkgDir("@mercuryworkshop/libcurl-transport"), "dist");

const routes = {
	"/scram/scramjet.js": path.join(scram, "scramjet.js"),
	"/scram/scramjet.wasm": path.join(scram, "scramjet.wasm"),
	"/scram/controller.api.js": path.join(ctrl, "controller.api.js"),
	"/scram/controller.inject.js": path.join(ctrl, "controller.inject.js"),
	"/scram/controller.sw.js": path.join(ctrl, "controller.sw.js"),
	"/scram/scramjet-utils.js": path.join(utils, "scramjet-utils.js"),
	"/scram/libcurl.js": path.join(libcurl, "index.js"),
};
for (const [route, file] of Object.entries(routes)) {
	app.get(route, (req, res) => {
		noCache(res);
		if (route.endsWith(".wasm")) res.type("application/wasm");
		res.sendFile(file);
	});
}

app.use((req, res) => res.status(404).sendFile(path.join(__dirname, "public/404.html")));

// ---- http + websocket (wisp) on one port ----
const server = http.createServer(app);
server.on("upgrade", (req, socket, head) => {
	socket.on("error", () => {});
	if (!req.url.startsWith("/wisp/")) return socket.destroy();
	// upgrade requests skip the express middleware stack — check the gate here too
	if (PASSWORD && cookies(req).session !== expected) {
		socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
		return;
	}
	try {
		wisp.routeRequest(req, socket, head);
	} catch (err) {
		console.error("wisp upgrade failed:", err.message);
		socket.destroy();
	}
});
server.on("clientError", (err, socket) => socket.destroy());

// A single proxied stream must never take the whole server down.
const guard = (err) => console.error("unhandled:", err?.stack || err);
process.on("uncaughtException", guard);
process.on("unhandledRejection", guard);

server.listen(PORT, "0.0.0.0", () => {
	console.log(`proxy listening on http://0.0.0.0:${PORT}` + (PASSWORD ? " (password protected)" : ""));
	// Panels inject env vars at build/restart time; this line is the fastest way to
	// tell "variable missing" from "variable set on a different server".
	console.log(
		`env: PROXY_PASSWORD ${PASSWORD ? `set (${PASSWORD.length} chars)` : "NOT SET — gate is off"}, ` +
			`PROXY_SECRET ${process.env.PROXY_SECRET ? "set" : "NOT SET — logins reset on restart"}, ` +
			`PORT ${process.env.PORT ?? "-"}, SERVER_PORT ${process.env.SERVER_PORT ?? "-"}`,
	);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
	process.on(sig, () => server.close(() => process.exit(0)));
}
