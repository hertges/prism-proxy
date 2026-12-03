// Checks cf/worker.mjs against a real local Prism instance: path, method, body and
// headers must survive the hop, and the loop guard must fire.
// Usage: node test/worker.mjs   (expects Prism on 8125; WORKER_ORIGIN overrides)
// With PW=... the test logs in first, because a gated origin answers 401 to
// everything else and the shell checks would be measuring the gate, not the Worker.
import worker from "../cf/worker.mjs";

const ORIGIN = process.env.WORKER_ORIGIN || "http://127.0.0.1:8125";
const env = { ORIGIN };
const at = (p) => `https://prism.example.workers.dev${p}`;

let cookie = "";
if (process.env.PW) {
	const res = await fetch(`${ORIGIN}/__auth`, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: "password=" + encodeURIComponent(process.env.PW),
		redirect: "manual",
	});
	cookie = (res.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
	if (!cookie) {
		console.log(`FAIL  login at ${ORIGIN}  — no cookie issued (status ${res.status})`);
		process.exit(1);
	}
}
// The Worker passes the Cookie header through untouched, which is what the login
// flow depends on.
const headers = cookie ? { Cookie: cookie } : {};

const results = [];
const check = (name, pass, detail = "") => {
	results.push(pass);
	console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

// 1. shell HTML comes through
let res = await worker.fetch(new Request(at("/"), { headers }), env);
const html = await res.text();
check("GET / forwards", res.status === 200 && html.includes("<title>Prism</title>"), `status ${res.status}, ${html.length}B`);

// 2. engine bundle path survives (nested path, not just root)
res = await worker.fetch(new Request(at("/scram/scramjet.js"), { headers }), env);
const js = await res.text();
check("nested asset path", res.status === 200 && js.length > 1000, `${js.length}B`);

// 3. the auth probe the login flow uses
res = await worker.fetch(new Request(at("/__auth")), env);
check("GET /__auth", res.status === 200, `status ${res.status}`);

// 4. POST body survives — this is the login form
res = await worker.fetch(
	new Request(at("/__auth"), {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: "password=wrong",
	}),
	env,
);
check("POST /__auth reaches origin", res.status !== 404 && res.status < 500, `status ${res.status}`);

// 5. loop guard: ORIGIN pointing back at the Worker must not recurse
res = await worker.fetch(new Request(at("/")), { ORIGIN: "https://prism.example.workers.dev" });
check("loop guard", res.status === 500, `status ${res.status}`);

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
