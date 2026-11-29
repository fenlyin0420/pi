import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ExchangeBuilder, listSessions, SessionTail } from "../src/server/session-file.ts";

const sessionLine = JSON.stringify({
	kind: "session",
	v: 1,
	t: 0,
	session: "20260101-120000-1",
	pid: 1,
	startedAt: "2026-01-01T12:00:00.000Z",
	cwd: "/work",
	argv: ["--print"],
	version: "9.9.9",
	layers: ["undici", "node-http"],
});

const requestLine = JSON.stringify({
	kind: "request",
	id: "a-1",
	t: 5,
	layer: "undici",
	method: "POST",
	url: "https://api.example.test/v1/messages",
	headers: [["content-type", "application/json"]],
	body: { kind: "text", text: '{"model":"test-model","stream":true}' },
});

test("lists sessions with their metadata", () => {
	const dir = mkdtempSync(join(tmpdir(), "capture-app-"));
	try {
		writeFileSync(join(dir, "20260101-120000-1.jsonl"), `${sessionLine}\n${requestLine}\n`);
		const sessions = listSessions(dir);
		assert.equal(sessions.length, 1);
		assert.equal(sessions[0]?.id, "20260101-120000-1");
		assert.equal(sessions[0]?.version, "9.9.9");
		assert.deepEqual(sessions[0]?.layers, ["undici", "node-http"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("assembles exchanges incrementally while the file grows", () => {
	const dir = mkdtempSync(join(tmpdir(), "capture-app-"));
	const file = join(dir, "20260101-120000-1.jsonl");
	try {
		writeFileSync(file, `${sessionLine}\n${requestLine}\n`);
		const tail = new SessionTail(file);
		try {
			const [first] = tail.read();
			assert.equal(first?.method, "POST");
			assert.equal(first?.host, "api.example.test");
			assert.equal(first?.path, "/v1/messages");
			assert.equal(first?.model, "test-model");
			assert.equal(first?.endT, undefined);

			appendFileSync(
				file,
				`${JSON.stringify({ kind: "response", id: "a-1", t: 20, status: 200, headers: [["content-type", "text/event-stream"]] })}\n`,
			);
			appendFileSync(file, `${JSON.stringify({ kind: "chunk", id: "a-1", t: 25, data: { kind: "text", text: "data: x\n\n" } })}\n`);
			appendFileSync(file, `${JSON.stringify({ kind: "end", id: "a-1", t: 30 })}\n`);

			const [updated] = tail.read();
			assert.equal(updated?.status, 200);
			assert.equal(updated?.endT, 30);
			assert.equal(updated?.firstByteT, 20);
			assert.equal(updated?.chunks.length, 1);
			assert.equal(updated?.bytesIn, 9);
		} finally {
			tail.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("extracts the model from a blob request body", () => {
	const dir = mkdtempSync(join(tmpdir(), "capture-app-"));
	try {
		const body = JSON.stringify({ model: "blob-model", messages: [] });
		const sha256 = "a".repeat(64);
		mkdirSync(join(dir, "blobs"), { recursive: true });
		writeFileSync(join(dir, "blobs", sha256), body);
		const streamed = JSON.stringify({
			kind: "request",
			t: 1,
			id: "b-1",
			layer: "undici",
			method: "POST",
			url: "https://api.example.test/v1/messages",
			headers: [],
			bodyStreamed: true,
		});
		const chunk = JSON.stringify({
			kind: "requestBody",
			t: 2,
			id: "b-1",
			body: { kind: "blob", sha256, bytes: body.length },
		});
		writeFileSync(join(dir, "s.jsonl"), `${sessionLine}\n${streamed}\n${chunk}\n`);

		const tail = new SessionTail(join(dir, "s.jsonl"));
		try {
			assert.equal(tail.read()[0]?.model, "blob-model");
		} finally {
			tail.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("extracts the model from the head of a multi-megabyte body", () => {
	const dir = mkdtempSync(join(tmpdir(), "capture-app-"));
	try {
		const body = '{"model":"deepseek-v4.1-flash","messages":[' + "x".repeat(1_300_000);
		const sha256 = "b".repeat(64);
		mkdirSync(join(dir, "blobs"), { recursive: true });
		writeFileSync(join(dir, "blobs", sha256), body);
		const request = JSON.stringify({
			kind: "request",
			t: 1,
			id: "c-1",
			layer: "undici",
			method: "POST",
			url: "https://opencode.ai/inference/go/openai/v1/chat/completions",
			headers: [],
			bodyStreamed: true,
		});
		const chunk = JSON.stringify({
			kind: "requestBody",
			t: 2,
			id: "c-1",
			body: { kind: "blob", sha256, bytes: body.length },
		});
		const end = JSON.stringify({ kind: "end", t: 3, id: "c-1" });
		writeFileSync(join(dir, "s.jsonl"), `${sessionLine}\n${request}\n${chunk}\n${end}\n`);

		const tail = new SessionTail(join(dir, "s.jsonl"));
		try {
			assert.equal(tail.read()[0]?.model, "deepseek-v4.1-flash");
		} finally {
			tail.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("leaves the model unknown when the body head does not contain it", () => {
	const dir = mkdtempSync(join(tmpdir(), "capture-app-"));
	try {
		const padding = "x,".repeat(70_000);
		const body = '{"messages":["' + padding + '"],"model":"late-model"}';
		const sha256 = "c".repeat(64);
		mkdirSync(join(dir, "blobs"), { recursive: true });
		writeFileSync(join(dir, "blobs", sha256), body);
		const request = JSON.stringify({
			kind: "request",
			t: 1,
			id: "d-1",
			layer: "undici",
			method: "POST",
			url: "https://example.test/v1",
			headers: [],
			bodyStreamed: true,
		});
		const chunk = JSON.stringify({
			kind: "requestBody",
			t: 2,
			id: "d-1",
			body: { kind: "blob", sha256, bytes: body.length },
		});
		const end = JSON.stringify({ kind: "end", t: 3, id: "d-1" });
		writeFileSync(join(dir, "s.jsonl"), `${sessionLine}\n${request}\n${chunk}\n${end}\n`);

		const tail = new SessionTail(join(dir, "s.jsonl"));
		try {
			assert.equal(tail.read()[0]?.model, undefined);
		} finally {
			tail.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("marks client aborts without reporting an error", () => {
	const dir = mkdtempSync(join(tmpdir(), "capture-app-"));
	try {
		const end = JSON.stringify({ kind: "end", t: 9, id: "a-1", aborted: true });
		writeFileSync(join(dir, "s.jsonl"), `${sessionLine}\n${requestLine}\n${end}\n`);
		const tail = new SessionTail(join(dir, "s.jsonl"));
		try {
			const [exchange] = tail.read();
			assert.equal(exchange?.aborted, true);
			assert.equal(exchange?.error, undefined);
		} finally {
			tail.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("treats a legacy AbortError on a streaming response as an abort", () => {
	const dir = mkdtempSync(join(tmpdir(), "capture-app-"));
	try {
		const chunk = JSON.stringify({ kind: "chunk", id: "a-1", t: 8, data: { kind: "text", text: "data: [DONE]\n\n" } });
		const end = JSON.stringify({
			kind: "end",
			t: 9,
			id: "a-1",
			error: { name: "AbortError", message: "The operation was aborted" },
		});
		writeFileSync(join(dir, "s.jsonl"), `${sessionLine}\n${requestLine}\n${chunk}\n${end}\n`);
		const tail = new SessionTail(join(dir, "s.jsonl"));
		try {
			const [exchange] = tail.read();
			assert.equal(exchange?.aborted, true);
			assert.equal(exchange?.error, undefined);
		} finally {
			tail.close();
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("keeps request order and extracts the model from streamed bodies", () => {
	const builder = new ExchangeBuilder();
	builder.add(JSON.parse(requestLine));
	builder.add({
		kind: "request",
		t: 6,
		id: "a-2",
		layer: "node-http",
		method: "POST",
		url: "https://api.example.test/v1/messages",
		headers: [],
		bodyStreamed: true,
	});
	builder.add({ kind: "requestBody", t: 7, id: "a-2", body: { kind: "text", text: '{"model":' } });
	builder.add({ kind: "requestBody", t: 8, id: "a-2", body: { kind: "text", text: '"split-model"}' } });

	const exchanges = builder.values();
	assert.deepEqual(
		exchanges.map((exchange) => exchange.id),
		["a-1", "a-2"],
	);
	assert.equal(exchanges[0]?.model, "test-model");
	assert.equal(exchanges[1]?.model, "split-model");
	assert.equal(exchanges[1]?.requestBodyStreamed, true);
});
