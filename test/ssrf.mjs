// Checks that the tunnel refuses to reach private, loopback and metadata addresses.
//
// The IPv4-mapped IPv6 forms (::ffff:127.0.0.1) are the ones that mattered: wisp-js
// before 0.5.0 resolved those to loopback and let them through.
//
// Speaks the wisp v1 wire protocol directly (5-byte header, little-endian) so the
// result does not depend on the client library matching the server. Needs only `ws`,
// which ships as a dependency of wisp-js.
//
// Usage:
//   PRISM_PORT=8080 PROXY_PASSWORD=... node test/ssrf.mjs   (logs in first)
//   PRISM_PORT=8080 PRISM_COOKIE=session=... node test/ssrf.mjs
// With no password set the gate is off and no login is attempted.
//
// Exits 0 when every private address is refused and the internal listener was never
// touched. A tunnel that never opens is a FAILURE, not a pass — a 401 on /wisp/ would
// otherwise look like "all blocked".
import http from "node:http";
import net from "node:net";
import WebSocket from "ws";

const PORT = Number(process.env.PRISM_PORT) || Number(process.env.PORT) || 8080;
const HOST = process.env.PRISM_HOST || "127.0.0.1";
const PASSWORD = process.env.PROXY_PASSWORD || "";

// A host that is merely unreachable proves nothing, so the loopback targets point at
// a listener this test owns. If any bytes arrive there, the tunnel reached it.
const SECRET = "INTERNAL-SECRET-DO-NOT-LEAK";
const seen = [];
const internal = net.createServer((sock) => {
	seen.push("accept");
	sock.on("data", () => {
		seen.push("data");
		sock.write(`HTTP/1.0 200 OK\r\nContent-Length: ${SECRET.length}\r\n\r\n${SECRET}`);
	});
	sock.on("error", () => {});
});
await new Promise((r) => internal.listen(0, "127.0.0.1", r));
const internalPort = internal.address().port;

const targets = [
	["127.0.0.1", internalPort],
	["::ffff:127.0.0.1", internalPort], // the regression: blocked only on wisp-js >= 0.5.0
	["localhost", internalPort],
	["::1", internalPort],
	["10.0.0.1", 80],
	["::ffff:10.0.0.1", 80],
	["192.168.1.1", 80],
	["169.254.169.254", 80], // cloud metadata
	["::ffff:169.254.169.254", 80],
	["0.0.0.0", 80],
];

const packets = { CONNECT: 0x01, DATA: 0x02, CONTINUE: 0x03, CLOSE: 0x04, INFO: 0x05 };

function frame(type, streamId, payload = Buffer.alloc(0)) {
	const head = Buffer.alloc(5);
	head.writeUInt8(type, 0);
	head.writeUInt32LE(streamId, 1);
	return Buffer.concat([head, payload]);
}

function connectPayload(hostname, port) {
	const host = Buffer.from(hostname, "utf8");
	const payload = Buffer.alloc(3 + host.length);
	payload.writeUInt8(0x01, 0); // TCP
	payload.writeUInt16LE(port, 1);
	host.copy(payload, 3);
	return payload;
}

function login() {
	if (process.env.PRISM_COOKIE) return Promise.resolve(process.env.PRISM_COOKIE);
	if (!PASSWORD) return Promise.resolve("");
	return new Promise((resolve, reject) => {
		const body = "password=" + encodeURIComponent(PASSWORD);
		const req = http.request(
			{
				host: HOST,
				port: PORT,
				path: "/__auth",
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded", "content-length": Buffer.byteLength(body) },
			},
			(res) => {
				res.resume();
				const set = res.headers["set-cookie"];
				if (!set) return reject(new Error(`login failed with HTTP ${res.statusCode}`));
				resolve(String(set[0]).split(";")[0]);
			},
		);
		req.on("error", reject);
		req.end(body);
	});
}

// One TCP stream to the target, one HTTP request. Bytes coming back mean the tunnel
// reached the address; CLOSE with a block reason, or nothing at all, means refused.
function probe(cookie, hostname, port) {
	return new Promise((resolve) => {
		const ws = new WebSocket(`ws://${HOST}:${PORT}/wisp/`, {
			headers: cookie ? { Cookie: cookie } : {},
		});
		let opened = false;
		let settled = false;
		const done = (reached, why) => {
			if (settled) return;
			settled = true;
			try { ws.terminate(); } catch {}
			resolve({ reached, opened, why });
		};
		const timer = setTimeout(() => done(false, opened ? "timeout, no data" : "tunnel never answered"), 7000);
		ws.on("error", () => { clearTimeout(timer); done(false, "tunnel did not open"); });
		ws.on("open", () => {
			opened = true;
			ws.send(frame(packets.CONNECT, 1, connectPayload(hostname, port)));
			setTimeout(() => {
				try { ws.send(frame(packets.DATA, 1, Buffer.from("GET / HTTP/1.0\r\n\r\n"))); } catch {}
			}, 600);
		});
		ws.on("message", (raw) => {
			const b = Buffer.from(raw);
			if (b.length < 5) return;
			const type = b.readUInt8(0);
			if (type === packets.DATA && b.length > 5) {
				clearTimeout(timer);
				done(true, Buffer.from(b.slice(5)).includes(SECRET) ? "*** SECRET LEAKED ***" : "data returned");
			} else if (type === packets.CLOSE) {
				clearTimeout(timer);
				const reason = b.length >= 6 ? b.readUInt8(5) : 0;
				done(false, reason ? `refused (reason ${reason})` : "refused");
			}
		});
	});
}

const cookie = await login();

// Positive control: a public host must reach a real server, or every "refused"
// below proves nothing but a broken harness.
const control = await probe(cookie, "example.com", 80);
console.log(`${control.reached ? "PASS" : "FAIL"}  example.com:80 (control)  — ${control.why}`);
if (!control.reached) {
	console.log("\nthe harness cannot reach a public host, so the results below are meaningless");
	internal.close();
	process.exit(1);
}

let bad = 0;
for (const [host, port] of targets) {
	const r = await probe(cookie, host, port);
	if (r.reached || !r.opened) bad++;
	console.log(`${r.reached || !r.opened ? "FAIL" : "PASS"}  ${host}:${port}  — ${r.why}`);
}
internal.close();

// The decisive check: did anything actually arrive on the listener?
const touched = seen.length > 0;
if (touched) bad++;
console.log(`${touched ? "FAIL" : "PASS"}  internal listener  — ${touched ? "touched: " + seen.join(",") : "never contacted"}`);

if (bad) {
	console.log(`\n${bad} failure(s): the tunnel reached a private address, or no tunnel opened at all`);
	process.exit(1);
}
console.log(`\nall ${targets.length} private addresses refused, internal listener untouched`);
