// Verifies the password gate actually blocks the wisp tunnel.
const PORT = Number(process.env.PRISM_PORT) || 8099;

function tryWisp(cookie) {
	return new Promise((resolve) => {
		const ws = new WebSocket(`ws://localhost:${PORT}/wisp/`);
		ws.binaryType = "arraybuffer";
		const t = setTimeout(() => {
			ws.close();
			resolve({ opened: false, why: "timeout" });
		}, 5000);
		ws.onopen = () => {
			clearTimeout(t);
			ws.close();
			resolve({ opened: true, why: "open" });
		};
		ws.onerror = (e) => {
			clearTimeout(t);
			resolve({ opened: false, why: "error " + (e.message || "") });
		};
		ws.onclose = (e) => {
			clearTimeout(t);
			resolve({ opened: false, why: "closed " + e.code });
		};
	});
}

// Node's WebSocket can't set Cookie; use the http upgrade path directly.
import http from "node:http";
function rawUpgrade(cookie) {
	return new Promise((resolve) => {
		const req = http.request({
			host: "127.0.0.1",
			port: PORT,
			path: "/wisp/",
			headers: {
				Connection: "Upgrade",
				Upgrade: "websocket",
				"Sec-WebSocket-Version": "13",
				"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
				...(cookie ? { Cookie: cookie } : {}),
			},
		});
		const t = setTimeout(() => {
			req.destroy();
			resolve({ status: "timeout" });
		}, 4000);
		req.on("upgrade", (res) => {
			clearTimeout(t);
			resolve({ status: 101 });
			req.destroy();
		});
		req.on("response", (res) => {
			clearTimeout(t);
			resolve({ status: res.statusCode });
			req.destroy();
		});
		req.on("error", (e) => {
			clearTimeout(t);
			resolve({ status: "err " + e.code });
		});
		req.end();
	});
}

const anon = await rawUpgrade(null);

if (!process.env.PW && !process.env.PRISM_PASSWORD) {
	// Open instance: there is no gate to test.
	const info = await (await fetch(`http://127.0.0.1:${PORT}/__auth`)).json();
	if (!info.passwordRequired) {
		console.log("SKIP  server has no PROXY_PASSWORD set — gate not in use");
		process.exit(0);
	}
}

const res = await fetch(`http://127.0.0.1:${PORT}/__auth`, {
	method: "POST",
	headers: { "Content-Type": "application/x-www-form-urlencoded" },
	body: "password=" + encodeURIComponent(process.env.PW || process.env.PRISM_PASSWORD || "testpw123"),
	redirect: "manual",
});
const cookie = (res.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
const authed = await rawUpgrade(cookie);

const results = [
	["wisp blocked without cookie", anon.status === 401 || anon.status === "err ECONNRESET" || anon.status === "timeout", JSON.stringify(anon)],
	["cookie issued on login", cookie.startsWith("session="), cookie ? "yes" : "no"],
	["wisp reachable with cookie", authed.status === 101, JSON.stringify(authed)],
];

// With TRUST_PROXY=1 the client IP comes from a header, so the lockout must not be
// resettable by rotating the part of X-Forwarded-For the client controls. The last
// entry is the one the nearest proxy appended; the first is whatever the client sent.
if (process.env.TRUST_PROXY === "1") {
	const wrong = (xff) =>
		fetch(`http://127.0.0.1:${PORT}/__auth`, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Forwarded-For": xff },
			body: "password=definitely-wrong",
			redirect: "manual",
		}).then((r) => r.status);
	const real = "203.0.113.77";
	const codes = [];
	for (let i = 0; i < 7; i++) codes.push(await wrong(`${i}.6.6.6, ${real}`));
	results.push([
		"rotating spoofed XFF cannot dodge the lockout",
		codes.slice(5).every((c) => c === 429),
		codes.join(","),
	]);
}
let bad = 0;
for (const [name, pass, detail] of results) {
	if (!pass) bad++;
	console.log(`${pass ? "PASS" : "FAIL"}  ${name}  — ${detail}`);
}
process.exit(bad ? 1 : 0);
