#!/usr/bin/env node
// Builds dist/ for static hosting (Cloudflare Pages, Netlify, GitHub Pages + separate wisp backend).
// Copies the shell + engine bundles and rewrites sw.js to the controller SW.
import { cp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, "dist");
const pkg = (name) => path.dirname(path.dirname(fileURLToPath(import.meta.resolve(name))));

await rm(out, { recursive: true, force: true });
await mkdir(path.join(out, "scram"), { recursive: true });

await cp(path.join(root, "public"), out, { recursive: true });

const files = [
	[path.join(pkg("@mercuryworkshop/scramjet"), "dist/scramjet.js"), "scram/scramjet.js"],
	[path.join(pkg("@mercuryworkshop/scramjet"), "dist/scramjet.wasm"), "scram/scramjet.wasm"],
	[path.join(pkg("@mercuryworkshop/scramjet-controller"), "dist/controller.api.js"), "scram/controller.api.js"],
	[path.join(pkg("@mercuryworkshop/scramjet-controller"), "dist/controller.inject.js"), "scram/controller.inject.js"],
	[path.join(pkg("@mercuryworkshop/scramjet-controller"), "dist/controller.sw.js"), "scram/controller.sw.js"],
	[path.join(pkg("@mercuryworkshop/scramjet-utils"), "dist/scramjet-utils.js"), "scram/scramjet-utils.js"],
	[path.join(pkg("@mercuryworkshop/libcurl-transport"), "dist/index.js"), "scram/libcurl.js"],
];
for (const [src, dest] of files) await cp(src, path.join(out, dest));

// Headers for Cloudflare Pages (_headers) — COOP/COEP are required for SharedArrayBuffer
await writeFile(
	path.join(out, "_headers"),
	[
		"/*",
		"  Cross-Origin-Opener-Policy: same-origin",
		"  Cross-Origin-Embedder-Policy: require-corp",
		"  X-Content-Type-Options: nosniff",
		"  X-Frame-Options: SAMEORIGIN",
		"",
		"/sw.js",
		"  Cache-Control: no-cache",
		"  Service-Worker-Allowed: /",
		"",
		"/scram/*.wasm",
		"  Content-Type: application/wasm",
		"",
	].join("\n"),
);

// SPA-ish fallback so the shell loads for any path (proxy prefix is /~/sj/)
await writeFile(path.join(out, "_redirects"), "/*  /index.html  404\n");

const cfg = JSON.parse(await readFile(path.join(root, "public/config.json"), "utf8"));
if (!cfg.wisp) {
	console.warn(
		"\n! public/config.json has no \"wisp\" URL.\n" +
			"  A static host cannot tunnel traffic itself — point it at a Node backend:\n" +
			'  { "wisp": "wss://your-backend.example.com/wisp/" }\n',
	);
}

console.log("built dist/ (" + files.length + " engine files + shell)");
