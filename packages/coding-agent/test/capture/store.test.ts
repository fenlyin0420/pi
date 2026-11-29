import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CaptureStore } from "../../src/capture/store.ts";
import { createTempDir, eventsOfKind, readCaptureEvents, removeTempDirs } from "./helpers.ts";

const stores: CaptureStore[] = [];
const dirs: string[] = [];

function createStore(options: { inlineLimitBytes?: number } = {}): { store: CaptureStore; dir: string } {
	const dir = createTempDir("pi-capture-store-");
	dirs.push(dir);
	const store = new CaptureStore({
		dir,
		version: "1.2.3",
		cwd: "/work",
		argv: ["--print", "hi"],
		layers: ["undici", "node-http"],
		...(options.inlineLimitBytes === undefined ? {} : { inlineLimitBytes: options.inlineLimitBytes }),
	});
	stores.push(store);
	return { store, dir };
}

afterEach(() => {
	for (const store of stores.splice(0)) store.close();
	removeTempDirs(dirs);
});

describe("capture store", () => {
	it("starts the file with session metadata", () => {
		const { dir } = createStore();

		const [session] = readCaptureEvents(dir);

		expect(session).toMatchObject({
			kind: "session",
			v: 1,
			pid: process.pid,
			cwd: "/work",
			argv: ["--print", "hi"],
			version: "1.2.3",
			layers: ["undici", "node-http"],
		});
	});

	it("inlines textual bodies and stores binary bodies as blobs", () => {
		const { store, dir } = createStore({ inlineLimitBytes: 8 });
		const id = store.requestStart({
			layer: "undici",
			method: "POST",
			url: "https://example.test/v1",
			headers: [["content-type", "application/json"]],
			body: '{"a":1}',
		});
		store.requestBody(id, Buffer.from([0x00, 0xff, 0x00, 0xff]));
		store.responseStart(id, { status: 200, headers: [] });
		store.responseEnd(id);

		const events = readCaptureEvents(dir);
		expect(eventsOfKind(events, "request")[0]?.body).toEqual({ kind: "text", text: '{"a":1}' });
		const [body] = eventsOfKind(events, "requestBody");
		expect(body?.body).toMatchObject({ kind: "blob", bytes: 4 });
		if (body?.body.kind !== "blob") throw new Error("expected a blob");
		expect(readdirSync(join(dir, "blobs"))).toContain(body.body.sha256);
		expect(readFileSync(join(dir, "blobs", body.body.sha256))).toEqual(Buffer.from([0x00, 0xff, 0x00, 0xff]));
	});

	it("writes bodies above the inline limit as blobs", () => {
		const { store, dir } = createStore({ inlineLimitBytes: 8 });
		store.responseChunk("req-1", "0123456789");

		const [chunk] = eventsOfKind(readCaptureEvents(dir), "chunk");
		expect(chunk?.data).toMatchObject({ kind: "blob", bytes: 10 });
	});

	it("records errors on the end event and stops writing after close", () => {
		const { store, dir } = createStore();
		const id = store.requestStart({ layer: "node-http", method: "GET", url: "https://example.test", headers: [] });
		store.responseEnd(id, new Error("boom"));
		store.close();
		store.responseChunk(id, "late");

		const events = readCaptureEvents(dir);
		expect(eventsOfKind(events, "end")[0]?.error).toEqual({ name: "Error", message: "boom" });
		expect(eventsOfKind(events, "chunk")).toHaveLength(0);
	});

	it("records an abort teardown without an error", () => {
		const { store, dir } = createStore();
		const id = store.requestStart({ layer: "undici", method: "POST", url: "https://example.test", headers: [] });
		store.responseStart(id, { status: 200, headers: [] });
		store.responseChunk(id, "data: [DONE]\n\n");
		const abort = new Error("The operation was aborted");
		abort.name = "AbortError";
		store.responseEnd(id, abort);

		const [end] = eventsOfKind(readCaptureEvents(dir), "end");
		expect(end?.aborted).toBe(true);
		expect(end?.error).toBeUndefined();
	});
});
