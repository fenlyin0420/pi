/** HTTP API and static file serving for the capture viewer. */

import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { Server } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { listSessions, SessionTail } from "./session-file.ts";

const TAIL_INTERVAL_MS = 250;

const MIME_TYPES: Record<string, string> = {
	".css": "text/css; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
};

export interface CaptureServerOptions {
	dir: string;
	staticDir: string;
}

export function createCaptureServer(options: CaptureServerOptions): Server {
	const root = resolve(options.dir);
	const staticRoot = resolve(options.staticDir);
	return createServer((request, response) => {
		void handle(request, response, root, staticRoot);
	});
}

async function handle(
	request: IncomingMessage,
	response: ServerResponse,
	root: string,
	staticRoot: string,
): Promise<void> {
	const url = new URL(request.url ?? "/", "http://localhost");
	if (!url.pathname.startsWith("/api/")) {
		serveStatic(url.pathname, response, staticRoot);
		return;
	}
	const [resource, ...rest] = url.pathname.split("/").filter(Boolean).slice(1);
	try {
		if (resource !== "sessions") {
			json(response, { error: "not found" }, 404);
			return;
		}
		if (rest.length === 0) {
			json(response, listSessions(root));
			return;
		}
		const [sessionId, action, extra] = rest;
		const file = sessionId === undefined ? undefined : sessionFile(root, sessionId);
		if (!file) {
			json(response, { error: "unknown session" }, 404);
			return;
		}
		if (action === "exchanges") {
			const tail = new SessionTail(file);
			try {
				json(response, tail.read());
			} finally {
				tail.close();
			}
			return;
		}
		if (action === "stream") {
			streamSession(file, response);
			return;
		}
		if (action === "blobs" && extra !== undefined) {
			serveBlob(root, extra, response);
			return;
		}
		json(response, { error: "not found" }, 404);
	} catch (error) {
		json(response, { error: error instanceof Error ? error.message : String(error) }, 500);
	}
}

function sessionFile(root: string, sessionId: string): string | undefined {
	if (!sessionId || sessionId.includes("/") || sessionId.includes("\\") || sessionId.includes("..")) return undefined;
	const file = join(root, `${sessionId}.jsonl`);
	return existsSync(file) ? file : undefined;
}

function streamSession(file: string, response: ServerResponse): void {
	response.writeHead(200, {
		"content-type": "text/event-stream; charset=utf-8",
		"cache-control": "no-cache",
		connection: "keep-alive",
	});
	const tail = new SessionTail(file);
	// Only exchanges that changed since the last poll are resent; a growing request body or stream keeps one entry hot.
	const sent = new Map<string, string>();
	const send = (initial: boolean) => {
		const changed = tail
			.read()
			.map((exchange) => ({ exchange, serialized: JSON.stringify(exchange) }))
			.filter((entry) => sent.get(entry.exchange.id) !== entry.serialized);
		if (changed.length === 0) return;
		for (const entry of changed) sent.set(entry.exchange.id, entry.serialized);
		response.write(`event: ${initial ? "init" : "exchange"}\ndata: ${JSON.stringify(changed.map((e) => e.exchange))}\n\n`);
	};
	try {
		send(true);
	} catch (error) {
		response.write(`event: error\ndata: ${JSON.stringify(String(error))}\n\n`);
	}
	const timer = setInterval(() => {
		try {
			send(false);
		} catch (error) {
			response.write(`event: error\ndata: ${JSON.stringify(String(error))}\n\n`);
		}
	}, TAIL_INTERVAL_MS);
	response.on("close", () => {
		clearInterval(timer);
		tail.close();
	});
}

function serveBlob(root: string, sha256: string, response: ServerResponse): void {
	if (!/^[0-9a-f]{64}$/.test(sha256)) {
		json(response, { error: "invalid blob id" }, 400);
		return;
	}
	const file = join(root, "blobs", sha256);
	if (!existsSync(file)) {
		json(response, { error: "unknown blob" }, 404);
		return;
	}
	response.writeHead(200, { "content-type": "application/octet-stream", "cache-control": "max-age=31536000" });
	createReadStream(file).pipe(response);
}

function serveStatic(pathname: string, response: ServerResponse, staticRoot: string): void {
	const requested = pathname === "/" ? "/index.html" : pathname;
	const file = normalize(join(staticRoot, requested));
	if (!file.startsWith(staticRoot + sep)) {
		response.writeHead(403).end();
		return;
	}
	const target = existsSync(file) && statSync(file).isFile() ? file : join(staticRoot, "index.html");
	if (!existsSync(target)) {
		response.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
		response.end("UI build missing. Run `npm run build` in apps/capture, or use the Vite dev server.\n");
		return;
	}
	response.writeHead(200, { "content-type": MIME_TYPES[extname(target)] ?? "application/octet-stream" });
	if (target.endsWith(".html")) response.end(readFileSync(target));
	else createReadStream(target).pipe(response);
}

function json(response: ServerResponse, value: unknown, status = 200): void {
	const body = JSON.stringify(value);
	response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
	response.end(body);
}
