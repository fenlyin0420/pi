/** Appends capture events to one JSONL file per process and stores oversized bodies as blob files. */

import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type {
	CaptureBody,
	CaptureError,
	CaptureEvent,
	CaptureHeaders,
	CaptureLayer,
	CaptureRequestEvent,
} from "./types.ts";

const DEFAULT_INLINE_LIMIT_BYTES = 16 * 1024;

export interface CaptureStoreOptions {
	/** Directory that receives `<session>.jsonl` and `blobs/`. Created when missing. */
	dir: string;
	version: string;
	cwd: string;
	argv: readonly string[];
	layers: readonly CaptureLayer[];
	inlineLimitBytes?: number;
}

export interface CaptureRequestStart {
	layer: CaptureLayer;
	method: string;
	url: string;
	headers: CaptureHeaders;
	body?: Uint8Array | string;
	bodyStreamed?: true;
}

export interface CaptureResponseStart {
	status: number;
	headers: CaptureHeaders;
	statusMessage?: string;
}

export class CaptureStore {
	readonly session: string;
	readonly file: string;
	readonly blobs: string;
	#fd: number | undefined;
	#startedAt: number;
	#counter = 0;
	#inlineLimitBytes: number;
	#reportedError = false;

	constructor(options: CaptureStoreOptions) {
		this.#startedAt = performance.now();
		this.#inlineLimitBytes = options.inlineLimitBytes ?? DEFAULT_INLINE_LIMIT_BYTES;
		this.session = createSessionId(new Date());
		this.file = join(options.dir, `${this.session}.jsonl`);
		this.blobs = join(options.dir, "blobs");
		mkdirSync(this.blobs, { recursive: true });
		this.#fd = openSync(this.file, "a");
		this.#write({
			kind: "session",
			v: 1,
			session: this.session,
			pid: process.pid,
			startedAt: new Date().toISOString(),
			cwd: options.cwd,
			argv: [...options.argv],
			version: options.version,
			layers: options.layers,
			t: 0,
		});
	}

	get closed(): boolean {
		return this.#fd === undefined;
	}

	requestStart(input: CaptureRequestStart): string {
		this.#counter += 1;
		const id = `${this.session.slice(-6)}-${this.#counter.toString(36)}`;
		const event: CaptureRequestEvent = {
			kind: "request",
			id,
			t: this.#now(),
			layer: input.layer,
			method: input.method,
			url: input.url,
			headers: input.headers,
			...(input.body === undefined
				? input.bodyStreamed === true
					? { bodyStreamed: true as const }
					: {}
				: { body: this.#body(input.body) }),
		};
		this.#write(event);
		return id;
	}

	requestBody(id: string, chunk: Uint8Array | string): void {
		if (chunk.length === 0) return;
		this.#write({ kind: "requestBody", id, t: this.#now(), body: this.#body(chunk) });
	}

	responseStart(id: string, input: CaptureResponseStart): void {
		this.#write({
			kind: "response",
			id,
			t: this.#now(),
			status: input.status,
			headers: input.headers,
			...(input.statusMessage === undefined ? {} : { statusMessage: input.statusMessage }),
		});
	}

	upgrade(id: string, input: CaptureResponseStart): void {
		this.#write({ kind: "upgrade", id, t: this.#now(), status: input.status, headers: input.headers });
	}

	responseChunk(id: string, chunk: Uint8Array | string): void {
		if (chunk.length === 0) return;
		this.#write({ kind: "chunk", id, t: this.#now(), data: this.#body(chunk) });
	}

	frame(id: string, direction: "in" | "out", chunk: Uint8Array): void {
		if (chunk.length === 0) return;
		this.#write({ kind: "frame", id, t: this.#now(), direction, data: this.#body(chunk) });
	}

	responseEnd(id: string, error?: unknown): void {
		// SDKs abort the fetch signal once a stream is fully read, which undici reports as AbortError. That is a
		// teardown, not a failure, so it stays visible as `aborted` without turning the exchange into an error.
		const aborted = isAbortError(error);
		this.#write({
			kind: "end",
			id,
			t: this.#now(),
			...(aborted ? { aborted: true as const } : {}),
			...(error === undefined || aborted ? {} : { error: toCaptureError(error) }),
		});
	}

	note(id: string, message: string): void {
		this.#write({ kind: "note", id, t: this.#now(), message });
	}

	close(): void {
		if (this.#fd === undefined) return;
		try {
			closeSync(this.#fd);
		} catch {
			// Closing a file whose writes already failed is not worth reporting again.
		}
		this.#fd = undefined;
	}

	#now(): number {
		return Math.round((performance.now() - this.#startedAt) * 1000) / 1000;
	}

	#body(input: Uint8Array | string): CaptureBody {
		// Copy through Buffer: Uint8Array#toString ignores its encoding argument and would yield a byte list.
		const buffer =
			typeof input === "string" ? Buffer.from(input) : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
		if (buffer.length <= this.#inlineLimitBytes && isUtf8(buffer)) {
			return { kind: "text", text: buffer.toString("utf8") };
		}
		const sha256 = createHash("sha256").update(buffer).digest("hex");
		const path = join(this.blobs, sha256);
		if (!existsSync(path)) {
			try {
				writeFileSync(path, buffer);
			} catch (error) {
				this.#fail(error);
				return { kind: "text", text: "" };
			}
		}
		return { kind: "blob", sha256, bytes: buffer.length };
	}

	#write(event: CaptureEvent): void {
		if (this.#fd === undefined) return;
		try {
			writeSync(this.#fd, `${JSON.stringify(event)}\n`);
		} catch (error) {
			this.#fail(error);
		}
	}

	#fail(error: unknown): void {
		this.close();
		if (this.#reportedError) return;
		this.#reportedError = true;
		const message = error instanceof Error ? error.message : String(error);
		console.error(`[capture] stopped after a write error: ${message}`);
	}
}

function toCaptureError(error: unknown): CaptureError {
	if (error instanceof Error) {
		return { name: error.name || undefined, message: error.message || error.name };
	}
	return { message: String(error) };
}

/** DOMException aborts are not Error instances in every runtime, so the name is read structurally. */
function isAbortError(error: unknown): boolean {
	if (typeof error !== "object" || error === null) return false;
	return (error as { name?: unknown }).name === "AbortError";
}

function createSessionId(now: Date): string {
	const pad = (value: number, width = 2) => String(value).padStart(width, "0");
	const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
	const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	return `${date}-${time}-${process.pid}`;
}
