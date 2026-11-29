/** Reads capture JSONL files: session discovery and incremental exchange assembly. */

import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
	CaptureBody,
	CaptureEvent,
	CaptureHeaders,
	CaptureLayer,
	Exchange,
	SessionMeta,
} from "../shared/format.ts";

interface MutableExchange {
	id: string;
	layer: CaptureLayer;
	method: string;
	url: string;
	host: string;
	path: string;
	model?: string;
	headers: CaptureHeaders;
	requestBody?: CaptureBody;
	requestBodyChunks: CaptureBody[];
	requestBodyStreamed: boolean;
	status?: number;
	statusMessage?: string;
	responseHeaders: CaptureHeaders;
	startT: number;
	firstByteT?: number;
	endT?: number;
	error?: { name?: string; message: string };
	aborted: boolean;
	notes: string[];
	chunks: { t: number; body: CaptureBody }[];
	frames: { t: number; direction: "in" | "out"; body: CaptureBody }[];
	bytesOut: number;
	bytesIn: number;
}

const SESSION_HEADER_BYTES = 16 * 1024;
const MODEL_HEAD_BYTES = 64 * 1024;

/** Lists `*.jsonl` files in `dir`, newest first, with the metadata from their session line. */
export function listSessions(dir: string): SessionMeta[] {
	let names: string[];
	try {
		names = readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
	} catch {
		return [];
	}
	const sessions: SessionMeta[] = [];
	for (const name of names) {
		const file = join(dir, name);
		const meta = readSessionMeta(file);
		if (!meta) continue;
		sessions.push({ ...meta, id: name.slice(0, -".jsonl".length), size: statSync(file).size });
	}
	return sessions.sort((left, right) => right.startedAt.localeCompare(left.startedAt));
}

function readSessionMeta(file: string): Omit<SessionMeta, "id" | "size"> | undefined {
	const fd = openSync(file, "r");
	try {
		const buffer = Buffer.alloc(SESSION_HEADER_BYTES);
		const bytes = readSync(fd, buffer, 0, SESSION_HEADER_BYTES, 0);
		const line = buffer.subarray(0, bytes).toString("utf8").split("\n")[0];
		if (!line) return undefined;
		const event = JSON.parse(line) as CaptureEvent;
		if (event.kind !== "session") return undefined;
		return {
			startedAt: event.startedAt,
			pid: event.pid,
			version: event.version,
			cwd: event.cwd,
			argv: event.argv,
			layers: event.layers,
		};
	} catch {
		return undefined;
	} finally {
		closeSync(fd);
	}
}

/** Assembles exchanges from events; one builder can be fed incrementally. */
export class ExchangeBuilder {
	#exchanges = new Map<string, MutableExchange>();
	#modelChecked = new Set<string>();
	readonly #readBlob: (sha256: string) => string | undefined;

	constructor(options: { readBlob?: (sha256: string) => string | undefined } = {}) {
		this.#readBlob = options.readBlob ?? (() => undefined);
	}

	add(event: CaptureEvent): void {
		if (event.kind === "session") return;
		const exchange = event.kind === "request" ? this.#start(event) : this.#exchanges.get(event.id);
		if (!exchange) return;
		switch (event.kind) {
			case "requestBody":
				exchange.requestBodyChunks.push(event.body);
				exchange.bytesOut += bodyBytes(event.body);
				break;
			case "response":
				exchange.status = event.status;
				exchange.statusMessage = event.statusMessage;
				exchange.responseHeaders = event.headers;
				exchange.firstByteT ??= event.t;
				break;
			case "upgrade":
				exchange.status = event.status;
				exchange.responseHeaders = event.headers;
				exchange.firstByteT ??= event.t;
				break;
			case "chunk":
				exchange.chunks.push({ t: event.t, body: event.data });
				exchange.bytesIn += bodyBytes(event.data);
				exchange.firstByteT ??= event.t;
				break;
			case "frame":
				exchange.frames.push({ t: event.t, direction: event.direction, body: event.data });
				if (event.direction === "out") exchange.bytesOut += bodyBytes(event.data);
				else exchange.bytesIn += bodyBytes(event.data);
				break;
			case "end":
				exchange.endT = event.t;
				if (event.aborted === true) {
					exchange.aborted = true;
				} else if (event.error !== undefined) {
					// Captures written before the `aborted` flag existed recorded the same teardown as an AbortError.
					if (event.error.name === "AbortError" && exchange.chunks.length > 0) exchange.aborted = true;
					else exchange.error = event.error;
				}
				break;
			case "note":
				exchange.notes.push(event.message);
				break;
		}
	}

	values(): Exchange[] {
		for (const [id, exchange] of this.#exchanges) {
			if (this.#modelChecked.has(id) || exchange.model !== undefined) continue;
			exchange.model = readModel(exchange, this.#readBlob);
			// A streamed body can still be growing; retry until the response arrives, then stop reading the blob.
			if (exchange.model !== undefined || exchange.status !== undefined || exchange.endT !== undefined) {
				this.#modelChecked.add(id);
			}
		}
		return [...this.#exchanges.values()].map((exchange) => ({
			...exchange,
			...(exchange.endT === undefined ? {} : { endT: exchange.endT }),
		}));
	}

	#start(event: Extract<CaptureEvent, { kind: "request" }>): MutableExchange {
		const url = parseUrl(event.url);
		const exchange: MutableExchange = {
			id: event.id,
			layer: event.layer,
			method: event.method,
			url: event.url,
			host: url.host,
			path: url.path,
			headers: event.headers,
			requestBodyChunks: [],
			requestBodyStreamed: event.bodyStreamed === true,
			responseHeaders: [],
			startT: event.t,
			aborted: false,
			notes: [],
			chunks: [],
			frames: [],
			bytesOut: event.body === undefined ? 0 : bodyBytes(event.body),
			bytesIn: 0,
			...(event.body === undefined ? {} : { requestBody: event.body }),
		};
		this.#exchanges.set(event.id, exchange);
		return exchange;
	}
}

/** Reads the exchanges appended to one capture file since the previous call. */
export class SessionTail {
	readonly file: string;
	#fd: number;
	#offset = 0;
	#decoder = new TextDecoder("utf-8");
	#partial = "";
	#builder: ExchangeBuilder;

	constructor(file: string) {
		this.file = file;
		this.#fd = openSync(file, "r");
		const blobs = join(dirname(file), "blobs");
		this.#builder = new ExchangeBuilder({ readBlob: (sha256) => readBlobHead(blobs, sha256) });
	}

	read(): Exchange[] {
		const size = statSync(this.file).size;
		if (size > this.#offset) {
			const buffer = Buffer.allocUnsafe(size - this.#offset);
			const bytes = readSync(this.#fd, buffer, 0, buffer.length, this.#offset);
			this.#offset += bytes;
			const text = this.#partial + this.#decoder.decode(buffer.subarray(0, bytes), { stream: true });
			const lines = text.split("\n");
			this.#partial = lines.pop() ?? "";
			for (const line of lines) {
				if (!line) continue;
				try {
					this.#builder.add(JSON.parse(line) as CaptureEvent);
				} catch {
					// A half-written or corrupt line is skipped; the next poll rereads nothing of it.
				}
			}
		}
		return this.#builder.values();
	}

	close(): void {
		closeSync(this.#fd);
	}
}

function parseUrl(url: string): { host: string; path: string } {
	try {
		const parsed = new URL(url);
		return { host: parsed.host, path: `${parsed.pathname}${parsed.search}` };
	} catch {
		return { host: "", path: url };
	}
}

/** Reads the head of a body blob: the model field sits near the start even in multi-megabyte requests. */
function readBlobHead(blobs: string, sha256: string): string | undefined {
	const file = join(blobs, sha256);
	let fd: number | undefined;
	try {
		fd = openSync(file, "r");
		const buffer = Buffer.allocUnsafe(MODEL_HEAD_BYTES);
		const bytes = readSync(fd, buffer, 0, MODEL_HEAD_BYTES, 0);
		return buffer.subarray(0, bytes).toString("utf8");
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

function bodyBytes(body: CaptureBody): number {
	return body.kind === "text" ? Buffer.byteLength(body.text) : body.bytes;
}

function readModel(exchange: MutableExchange, readBlob: (sha256: string) => string | undefined): string | undefined {
	const chunkText = (body: CaptureBody) => (body.kind === "text" ? body.text : (readBlob(body.sha256) ?? ""));
	const text = exchange.requestBody !== undefined ? chunkText(exchange.requestBody) : exchange.requestBodyChunks.map(chunkText).join("");
	if (!text.startsWith("{")) return undefined;
	try {
		const parsed = JSON.parse(text) as { model?: unknown };
		if (typeof parsed.model === "string") return parsed.model;
	} catch {
		// Large or still streamed bodies are read as a head only; scan it for the model field instead.
	}
	const match = /"model"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
	if (match?.[1] === undefined) return undefined;
	try {
		return JSON.parse(`"${match[1]}"`) as string;
	} catch {
		return match[1];
	}
}
