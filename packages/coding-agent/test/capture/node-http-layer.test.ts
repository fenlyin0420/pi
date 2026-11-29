import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeNetworkCapture, installNetworkCapture } from "../../src/capture/install.ts";
import { createTempDir, eventsOfKind, readCaptureEvents, removeTempDirs } from "./helpers.ts";

let dir: string;
let server: http.Server;
let origin: string;

beforeEach(async () => {
	dir = createTempDir("pi-capture-node-http-");
	process.env.PI_CAPTURE_DIR = dir;
	server = http.createServer((_request, response) => {
		response.writeHead(201, { "content-type": "text/event-stream" });
		response.write("data: one\n\n");
		setImmediate(() => {
			response.write("data: two\n\n");
			response.end();
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	installNetworkCapture();
});

afterEach(async () => {
	closeNetworkCapture();
	await new Promise<void>((resolve) => server.close(() => resolve()));
	delete process.env.PI_CAPTURE_DIR;
	removeTempDirs([dir]);
});

describe("node:http capture layer", () => {
	it("records requests, written bodies, and response chunks", async () => {
		const body = await new Promise<string>((resolve, reject) => {
			const request = http.request(
				`${origin}/v1/messages`,
				{ method: "POST", headers: { "content-type": "application/json", "x-test": "yes" } },
				(response) => {
					let text = "";
					response.setEncoding("utf8");
					response.on("data", (chunk: string) => {
						text += chunk;
					});
					response.on("end", () => resolve(text));
				},
			);
			request.on("error", reject);
			request.write('{"x":1}');
			request.end();
		});
		expect(body).toBe("data: one\n\ndata: two\n\n");

		const events = readCaptureEvents(dir);
		const [request] = eventsOfKind(events, "request");
		expect(request).toMatchObject({
			layer: "node-http",
			method: "POST",
			url: `${origin}/v1/messages`,
		});
		expect(request?.headers).toContainEqual(["x-test", "yes"]);
		expect(
			eventsOfKind(events, "requestBody").map((event) => (event.body.kind === "text" ? event.body.text : "")),
		).toEqual(['{"x":1}']);

		const [responseHead] = eventsOfKind(events, "response");
		expect(responseHead).toMatchObject({ status: 201, statusMessage: "Created" });
		const chunks = eventsOfKind(events, "chunk").map((event) => (event.data.kind === "text" ? event.data.text : ""));
		expect(chunks.join("")).toBe("data: one\n\ndata: two\n\n");
		expect(eventsOfKind(events, "end")).toHaveLength(1);
	});

	it("records http.get calls", async () => {
		const body = await new Promise<string>((resolve, reject) => {
			http
				.get(`${origin}/health`, (response) => {
					let text = "";
					response.setEncoding("utf8");
					response.on("data", (chunk: string) => {
						text += chunk;
					});
					response.on("end", () => resolve(text));
				})
				.on("error", reject);
		});
		expect(body).toBe("data: one\n\ndata: two\n\n");

		const [request] = eventsOfKind(readCaptureEvents(dir), "request");
		expect(request).toMatchObject({ layer: "node-http", method: "GET", url: `${origin}/health` });
	});
});
