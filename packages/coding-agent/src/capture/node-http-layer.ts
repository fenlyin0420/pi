/** L2: records requests made through node:http and node:https, which undici never sees (AWS Bedrock, axios, node-fetch).
 *
 * The patch replaces the `request`/`get` properties of the module objects. Code that reaches them through the default
 * export (`import http from "node:http"`) or `require("node:https")` sees the patch; a namespace import
 * (`import * as http from "node:http"`) snapshots its named exports at load time and would bypass it. The AWS SDK uses
 * `require`, so the Bedrock path is covered.
 */

import http from "node:http";
import https from "node:https";
import { toCaptureHeaders } from "./headers.ts";
import type { CaptureStore } from "./store.ts";

type ResponseCallback = (response: http.IncomingMessage) => void;
type RequestInput = string | URL | http.RequestOptions;
type RequestFunction = (
	input: RequestInput,
	options?: http.RequestOptions | ResponseCallback,
	callback?: ResponseCallback,
) => http.ClientRequest;

type WritableFunction = (
	chunk: string | Uint8Array,
	encoding?: BufferEncoding | (() => void),
	callback?: () => void,
) => unknown;

type PushFunction = (chunk: string | Uint8Array | null, encoding?: BufferEncoding) => boolean;

interface NodeHttpModule {
	request: RequestFunction;
	get: RequestFunction;
}

const originals = new Map<NodeHttpModule, { request: RequestFunction; get: RequestFunction }>();

/** Replaces `request`/`get` on both modules; idempotent per module object. */
export function installNodeHttpCapture(store: CaptureStore): void {
	patchModule(http as unknown as NodeHttpModule, store);
	patchModule(https as unknown as NodeHttpModule, store);
}

/** Restores the original functions. */
export function uninstallNodeHttpCapture(): void {
	for (const [module, original] of originals) {
		module.request = original.request;
		module.get = original.get;
	}
	originals.clear();
}

function patchModule(module: NodeHttpModule, store: CaptureStore): void {
	if (originals.has(module)) return;
	const originalRequest = module.request;
	originals.set(module, { request: originalRequest, get: module.get });
	const request = ((...args: Parameters<RequestFunction>) => {
		const clientRequest = originalRequest(...args);
		instrument(store, clientRequest);
		return clientRequest;
	}) as RequestFunction;
	module.request = request;
	module.get = ((...args: Parameters<RequestFunction>) => {
		const clientRequest = request(...args);
		clientRequest.end();
		return clientRequest;
	}) as RequestFunction;
}

function instrument(store: CaptureStore, request: http.ClientRequest): void {
	const id = store.requestStart({
		layer: "node-http",
		method: request.method,
		url: requestUrl(request),
		// ClientRequest headers are complete here: node:http callers build the options object before requesting.
		headers: toCaptureHeaders(request.getHeaders()),
	});
	let ended = false;
	const end = (error?: unknown) => {
		if (ended) return;
		ended = true;
		store.responseEnd(id, error);
	};

	const requestTarget = request as unknown as { write: WritableFunction; end: WritableFunction };
	const originalWrite = requestTarget.write.bind(request);
	requestTarget.write = (chunk, encoding, callback) => {
		store.requestBody(id, toBuffer(chunk, encoding));
		return originalWrite(chunk, encoding, callback);
	};
	const originalEnd = requestTarget.end.bind(request);
	requestTarget.end = (chunk, encoding, callback) => {
		if (typeof chunk !== "function" && chunk !== undefined) store.requestBody(id, toBuffer(chunk, encoding));
		return originalEnd(chunk, encoding, callback);
	};

	request.on("response", (response) => {
		store.responseStart(id, {
			status: response.statusCode ?? 0,
			headers: toCaptureHeaders(response.headers),
			...(response.statusMessage === undefined ? {} : { statusMessage: response.statusMessage }),
		});
		const target = response as unknown as { push: PushFunction };
		const originalPush = target.push.bind(response);
		target.push = (chunk, encoding) => {
			if (chunk !== null) store.responseChunk(id, toBuffer(chunk, encoding));
			return originalPush(chunk, encoding);
		};
		response.on("end", () => end());
		response.on("error", (error) => end(error));
	});
	request.on("error", (error) => end(error));
	request.on("close", () => end());
}

function requestUrl(request: http.ClientRequest): string {
	// The Host header keeps the port that `request.host` drops for some call shapes.
	const host = request.getHeader("host") ?? request.host ?? "";
	return `${request.protocol}//${String(host)}${request.path}`;
}

function toBuffer(chunk: string | Uint8Array, encoding?: BufferEncoding | (() => void)): Uint8Array {
	if (typeof chunk !== "string") return chunk;
	return Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8");
}
