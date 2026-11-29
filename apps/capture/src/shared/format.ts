/** Wire format of the JSONL files written by `packages/coding-agent/src/capture` (see docs/capture-format.md). */

export type CaptureLayer = "undici" | "node-http";

export type CaptureHeaders = readonly (readonly [string, string])[];

export type CaptureBody =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "blob"; readonly sha256: string; readonly bytes: number };

export interface CaptureError {
	readonly name?: string;
	readonly message: string;
}

export interface CaptureSessionEvent {
	readonly kind: "session";
	readonly v: 1;
	readonly t: number;
	readonly session: string;
	readonly pid: number;
	readonly startedAt: string;
	readonly cwd: string;
	readonly argv: readonly string[];
	readonly version: string;
	readonly layers: readonly CaptureLayer[];
}

export interface CaptureRequestEvent {
	readonly kind: "request";
	readonly t: number;
	readonly id: string;
	readonly layer: CaptureLayer;
	readonly method: string;
	readonly url: string;
	readonly headers: CaptureHeaders;
	readonly body?: CaptureBody;
	readonly bodyStreamed?: true;
}

export interface CaptureRequestBodyEvent {
	readonly kind: "requestBody";
	readonly t: number;
	readonly id: string;
	readonly body: CaptureBody;
}

export interface CaptureUpgradeEvent {
	readonly kind: "upgrade";
	readonly t: number;
	readonly id: string;
	readonly status: number;
	readonly headers: CaptureHeaders;
}

export interface CaptureResponseEvent {
	readonly kind: "response";
	readonly t: number;
	readonly id: string;
	readonly status: number;
	readonly headers: CaptureHeaders;
	readonly statusMessage?: string;
}

export interface CaptureChunkEvent {
	readonly kind: "chunk";
	readonly t: number;
	readonly id: string;
	readonly data: CaptureBody;
}

export interface CaptureFrameEvent {
	readonly kind: "frame";
	readonly t: number;
	readonly id: string;
	readonly direction: "in" | "out";
	readonly data: CaptureBody;
}

export interface CaptureEndEvent {
	readonly kind: "end";
	readonly t: number;
	readonly id: string;
	readonly error?: CaptureError;
	/** The client tore the response down; SDKs also do this after reading a stream to completion. */
	readonly aborted?: true;
}

export interface CaptureNoteEvent {
	readonly kind: "note";
	readonly t: number;
	readonly id: string;
	readonly message: string;
}

export type CaptureEvent =
	| CaptureSessionEvent
	| CaptureRequestEvent
	| CaptureRequestBodyEvent
	| CaptureUpgradeEvent
	| CaptureResponseEvent
	| CaptureChunkEvent
	| CaptureFrameEvent
	| CaptureEndEvent
	| CaptureNoteEvent;

/** One request/response pair as the server sends it to the UI. */
export interface Exchange {
	readonly id: string;
	readonly layer: CaptureLayer;
	readonly method: string;
	readonly url: string;
	readonly host: string;
	readonly path: string;
	readonly model?: string;
	readonly headers: CaptureHeaders;
	readonly requestBody?: CaptureBody;
	readonly requestBodyChunks: readonly CaptureBody[];
	readonly requestBodyStreamed: boolean;
	readonly status?: number;
	readonly statusMessage?: string;
	readonly responseHeaders: CaptureHeaders;
	readonly startT: number;
	readonly firstByteT?: number;
	readonly endT?: number;
	readonly error?: CaptureError;
	readonly aborted: boolean;
	readonly notes: readonly string[];
	readonly chunks: readonly { readonly t: number; readonly body: CaptureBody }[];
	readonly frames: readonly { readonly t: number; readonly direction: "in" | "out"; readonly body: CaptureBody }[];
	readonly bytesOut: number;
	readonly bytesIn: number;
}

export interface SessionMeta {
	readonly id: string;
	readonly startedAt: string;
	readonly pid: number;
	readonly version: string;
	readonly cwd: string;
	readonly argv: readonly string[];
	readonly layers: readonly CaptureLayer[];
	readonly size: number;
}
