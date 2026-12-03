// Serves dist/ the way Cloudflare Pages does: COOP/COEP on everything, wasm MIME,
// SPA fallback. Used to verify the two-tier deployment (static shell + remote wisp)
// without a Cloudflare account.
// Usage: node test/static.mjs   (STATIC_PORT, default 8124)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, "dist");
const PORT = Number(process.env.STATIC_PORT) || 8124;

const TYPES = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".svg": "image/svg+xml",
	".wasm": "application/wasm",
};

createServer(async (req, res) => {
	const url = new URL(req.url, "http://x");
	let file = path.join(dist, decodeURIComponent(url.pathname));
	if (!file.startsWith(dist)) return res.writeHead(403).end();

	let body;
	try {
		body = await readFile(file);
	} catch {
		file = path.join(dist, "index.html");
		body = await readFile(file).catch(() => null);
		if (!body) return res.writeHead(404).end();
	}

	const headers = {
		"Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
		"Cross-Origin-Opener-Policy": "same-origin",
		"Cross-Origin-Embedder-Policy": "require-corp",
		"X-Content-Type-Options": "nosniff",
		"X-Frame-Options": "SAMEORIGIN",
	};
	if (file.endsWith("sw.js")) headers["Cache-Control"] = "no-cache";

	res.writeHead(200, headers).end(body);
}).listen(PORT, "127.0.0.1", () => console.log(`static dist on http://127.0.0.1:${PORT}`));
