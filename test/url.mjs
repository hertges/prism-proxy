// Checks the address bar logic and the HTML escaping in the shell.
//
// Both are security-relevant: resolve() decides what the frame is allowed to load,
// and esc() decides whether a URL can inject markup into the shell origin (which
// owns the tunnel). Pure functions, no browser needed.
//
// Usage:  node test/url.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = fs.readFileSync(path.join(root, "public/app.js"), "utf8");
const pick = (start, end) => {
	const a = src.indexOf(start);
	const b = src.indexOf(end, a);
	if (a < 0 || b < 0) throw new Error(`could not find ${start}`);
	return src.slice(a, b);
};
const SEARCH = { google: "https://www.google.com/search?q=" };
const build = new Function(
	"SEARCH",
	"engine",
	pick("const esc = (s) =>", "const el = (tag") + pick("function resolve(input) {", "const hostOf = (u)") + "\nreturn { resolve, esc };",
);
const { resolve, esc } = build(SEARCH, "google");

const cases = [
	["example.com", "https://example.com"],
	["https://example.com/a?b=1", "https://example.com/a?b=1"],
	["http://example.com", "http://example.com"],
	["localhost:8080", "https://localhost:8080"],
	["news.ycombinator.com", "https://news.ycombinator.com"],
	["hello world", "https://www.google.com/search?q=hello%20world"],
	["wikipedia", "https://www.google.com/search?q=wikipedia"],
	["about:blank", "about:blank"],
	// Anything that would run code in the shell origin:
	["javascript:alert(1)", null],
	["JAVASCRIPT:alert(1)", null],
	["data:text/html,<script>alert(1)</script>", null],
	["file:///etc/passwd", null],
	["vbscript:msgbox(1)", null],
];

let bad = 0;
for (const [input, want] of cases) {
	const got = resolve(input);
	const ok = got === want;
	if (!ok) bad++;
	console.log(`${ok ? "PASS" : "FAIL"}  ${JSON.stringify(input)} -> ${JSON.stringify(got)}${ok ? "" : `  want ${JSON.stringify(want)}`}`);
}

const injected = `"><img src=x onerror=alert(1)>`;
const escaped = esc(injected);
const safe = !/[<>"']/.test(escaped);
if (!safe) bad++;
console.log(`${safe ? "PASS" : "FAIL"}  esc() neutralises markup: ${JSON.stringify(escaped)}`);

console.log(bad ? `\n${bad} failure(s)` : "\nall checks passed");
process.exit(bad ? 1 : 0);
