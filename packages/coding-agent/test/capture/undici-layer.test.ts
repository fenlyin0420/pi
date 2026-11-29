import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeNetworkCapture, installNetworkCapture } from "../../src/capture/install.ts";
import { configureHttpDispatcher } from "../../src/core/http-dispatcher.ts";
import { createTempDir, eventsOfKind, readCaptureEvents, removeTempDirs } from "./helpers.ts";

const PROXY_ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "NO_PROXY", "no_proxy"] as const;
const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

let dir: string;
let server: http.Server;
let origin: string;
let savedEnv: Record<string, string | undefined>;
const upgraded: Duplex[] = [];

beforeEach(async () => {
	savedEnv = Object.fromEntries(PROXY_ENV_KEYS.map((key) => [key, process.env[key]]));
	for (const key of PROXY_ENV_KEYS) delete process.env[key];
	dir = createTempDir("pi-capture-undici-");
	process.env.PI_CAPTURE_DIR = dir;
	server = http.createServer((_request, response) => {
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write("data: one\n\n");
		setImmediate(() => {
			response.write("data: two\n\n");
			response.end();
		});
	});
	server.on("upgrade", (request, socket) => {
		upgraded.push(socket);
		const key = request.headers["sec-websocket-key"];
		socket.write(
			[
				"HTTP/1.1 101 Switching Protocols",
				"Upgrade: websocket",
				"Connection: Upgrade",
				`Sec-WebSocket-Accept: ${createHash("sha1")
					.update(`${String(key)}${WEBSOCKET_GUID}`)
					.digest("base64")}`,
				"",
				"",
			].join("\r\n"),
		);
		socket.write(textFrame("hello"));
		socket.on("data", () => socket.end());
		socket.on("error", () => {});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	installNetworkCapture();
	configureHttpDispatcher();
});

afterEach(async () => {
	closeNetworkCapture();
	for (const socket of upgraded.splice(0)) socket.destroy();
	await new Promise<void>((resolve) => server.close(() => resolve()));
	delete process.env.PI_CAPTURE_DIR;
	for (const key of PROXY_ENV_KEYS) {
		const value = savedEnv[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	removeTempDirs([dir]);
});

describe("undici capture layer", () => {
	it("records request line, headers, body, and streamed response chunks", async () => {
		const response = await fetch(`${origin}/v1/chat`, {
			method: "POST",
			headers: { "content-type": "application/json", "x-test": "yes" },
			body: JSON.stringify({ hello: "world" }),
		});
		expect(await response.text()).toBe("data: one\n\ndata: two\n\n");

		const events = readCaptureEvents(dir);
		const [request] = eventsOfKind(events, "request");
		expect(request).toMatchObject({ layer: "undici", method: "POST", url: `${origin}/v1/chat` });
		expect(request?.headers).toContainEqual(["x-test", "yes"]);
		// undici hands fetch bodies to the dispatcher as a stream, so they arrive as requestBody chunks.
		const body = eventsOfKind(events, "requestBody")
			.map((event) => (event.body.kind === "text" ? event.body.text : ""))
			.join("");
		expect(request?.bodyStreamed).toBe(true);
		expect(body).toBe('{"hello":"world"}');

		const [responseHead] = eventsOfKind(events, "response");
		expect(responseHead?.status).toBe(200);
		expect(responseHead?.headers).toContainEqual(["content-type", "text/event-stream"]);

		const chunks = eventsOfKind(events, "chunk").map((event) => (event.data.kind === "text" ? event.data.text : ""));
		expect(chunks.join("")).toBe("data: one\n\ndata: two\n\n");
		expect(chunks.length).toBeGreaterThan(1);

		expect(eventsOfKind(events, "end")).toHaveLength(1);
		expect(eventsOfKind(events, "end")[0]?.error).toBeUndefined();
	});

	it("records websocket upgrades and frames in both directions", async () => {
		const socket = new WebSocket(`${origin.replace("http://", "ws://")}/ws`);
		const message = await new Promise<string>((resolve, reject) => {
			socket.onmessage = (event) => resolve(String(event.data));
			socket.onerror = () => reject(new Error("websocket failed"));
		});
		expect(message).toBe("hello");
		socket.close();
		await new Promise<void>((resolve) => {
			socket.onclose = () => resolve();
		});

		const events = readCaptureEvents(dir);
		expect(eventsOfKind(events, "upgrade")[0]?.status).toBe(101);
		// Frames are recorded verbatim, so the payload sits behind the WebSocket framing bytes.
		const inbound = eventsOfKind(events, "frame")
			.filter((event) => event.direction === "in")
			.map((event) =>
				event.data.kind === "text" ? event.data.text : readFileSync(join(dir, "blobs", event.data.sha256), "utf8"),
			)
			.join("");
		expect(inbound).toContain("hello");
		expect(eventsOfKind(events, "frame").some((event) => event.direction === "out")).toBe(true);
	});
});

function textFrame(text: string): Buffer {
	const payload = Buffer.from(text, "utf8");
	return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
}
