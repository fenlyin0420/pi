/** L1: records every request that passes through the global undici dispatcher, including WebSocket upgrades. */

import type { Duplex } from "node:stream";
import type { Dispatcher } from "undici";
import { toCaptureHeaders } from "./headers.ts";
import type { CaptureStore } from "./store.ts";

type Dispatch = Dispatcher["dispatch"];

/** Wraps a dispatcher so every dispatch is recorded before it reaches the inner dispatcher. */
export function captureDispatcher(dispatcher: Dispatcher, store: CaptureStore): Dispatcher {
	// undici calls interceptors with the dispatcher origin as a second argument; its type only declares one.
	const interceptor = ((dispatch: Dispatch, origin: string | null) => {
		return (options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) =>
			capture(dispatch, origin, options, handler, store);
	}) as unknown as Dispatcher.DispatcherComposeInterceptor;
	return dispatcher.compose(interceptor);
}

function capture(
	dispatch: Dispatch,
	origin: string | null,
	options: Dispatcher.DispatchOptions,
	handler: Dispatcher.DispatchHandler,
	store: CaptureStore,
): boolean {
	const body = options.body;
	// Buffers are Uint8Arrays; streams and FormData can only be recorded as they are sent.
	const inlineBody = typeof body === "string" || body instanceof Uint8Array ? body : undefined;
	const streamed = body !== null && body !== undefined && inlineBody === undefined;
	const id = store.requestStart({
		layer: "undici",
		method: options.method,
		url: requestUrl(options, origin),
		headers: toCaptureHeaders(options.headers),
		...(inlineBody === undefined ? {} : { body: inlineBody }),
		...(streamed ? { bodyStreamed: true as const } : {}),
	});
	return dispatch(options, {
		onRequestStart(controller, context) {
			handler.onRequestStart?.(controller, context);
		},
		onBodySent(chunk) {
			if (streamed) store.requestBody(id, chunk);
			handler.onBodySent?.(chunk);
		},
		onRequestSent() {
			handler.onRequestSent?.();
		},
		onRequestUpgrade(controller, statusCode, headers, socket) {
			store.upgrade(id, { status: statusCode, headers: toCaptureHeaders(headers) });
			captureSocket(store, id, socket);
			handler.onRequestUpgrade?.(controller, statusCode, headers, socket);
		},
		onResponseStarted() {
			handler.onResponseStarted?.();
		},
		onResponseStart(controller, statusCode, headers, statusMessage) {
			store.responseStart(id, {
				status: statusCode,
				headers: toCaptureHeaders(headers),
				...(statusMessage === undefined ? {} : { statusMessage }),
			});
			handler.onResponseStart?.(controller, statusCode, headers, statusMessage);
		},
		onResponseData(controller, chunk) {
			store.responseChunk(id, chunk);
			handler.onResponseData?.(controller, chunk);
		},
		onResponseEnd(controller, trailers) {
			store.responseEnd(id);
			handler.onResponseEnd?.(controller, trailers);
		},
		onResponseError(controller, error) {
			store.responseEnd(id, error);
			handler.onResponseError?.(controller, error);
		},
	});
}

function requestUrl(options: Dispatcher.DispatchOptions, origin: string | null): string {
	const base = options.origin === undefined ? origin : String(options.origin);
	return base === null ? options.path : `${base.replace(/\/$/, "")}${options.path}`;
}

// A WebSocket upgrade hands over a raw duplex; frames are recorded verbatim, direction by direction.
// Inbound bytes come from wrapping the `data` listener that the WebSocket layer installs: adding a listener
// of our own would switch the socket to flowing mode before that layer attaches, and the frame buffered next
// to the 101 response would be emitted to us only.
function captureSocket(store: CaptureStore, id: string, socket: Duplex): void {
	const target = socket as unknown as {
		write: SocketWrite;
		on: SocketListener;
		addListener: SocketListener;
		once: SocketListener;
	};
	const write = target.write.bind(socket);
	target.write = (chunk, encoding, callback) => {
		store.frame(id, "out", typeof chunk === "string" ? Buffer.from(chunk) : chunk);
		return write(chunk, encoding, callback);
	};

	let hooked = false;
	const on = target.on.bind(socket);
	const once = target.once.bind(socket);
	const wrap =
		(attach: SocketListener): SocketListener =>
		(event, listener) => {
			if (event !== "data" || hooked) return attach(event, listener);
			hooked = true;
			return attach(event, (chunk: unknown, ...rest: unknown[]) => {
				if (chunk instanceof Uint8Array) store.frame(id, "in", chunk);
				return listener(chunk, ...rest);
			});
		};
	target.on = wrap(on);
	target.addListener = target.on;
	target.once = wrap(once);
}

// Duplex#write is overloaded, so Parameters<> cannot express the forwarded form.
type SocketWrite = (
	chunk: string | Uint8Array,
	encoding?: BufferEncoding | ((error?: Error) => void),
	callback?: (error?: Error) => void,
) => boolean;

type SocketListener = (event: string, listener: (...args: unknown[]) => void) => unknown;
