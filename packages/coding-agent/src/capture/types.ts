/** Event schema of the network capture JSONL files that `apps/capture` reads. */

/** Which hook recorded an exchange. */
export type CaptureLayer = "undici" | "node-http";

/** Header pairs keep duplicates and original order; header names are lowercased by Node before we see them. */
export type CaptureHeaders = readonly (readonly [string, string])[];

/** A body is inline when it decodes as UTF-8 and fits the inline limit, otherwise it lives in a blob file. */
export type CaptureBody =
	| { readonly kind: "text"; readonly text: string }
	| { readonly kind: "blob"; readonly sha256: string; readonly bytes: number };

export interface CaptureError {
	readonly name?: string;
	readonly message: string;
}

interface CaptureEventBase {
	readonly t: number;
}

/** First line of every file: process metadata and the layers that were active. */
export interface CaptureSessionEvent extends CaptureEventBase {
	readonly kind: "session";
	readonly v: 1;
	readonly session: string;
	readonly pid: number;
	readonly startedAt: string;
	readonly cwd: string;
	readonly argv: readonly string[];
	readonly version: string;
	readonly layers: readonly CaptureLayer[];
}

/** Request line, headers, and the body when it was available before dispatch. */
export interface CaptureRequestEvent extends CaptureEventBase {
	readonly kind: "request";
	readonly id: string;
	readonly layer: CaptureLayer;
	readonly method: string;
	readonly url: string;
	readonly headers: CaptureHeaders;
	readonly body?: CaptureBody;
	readonly bodyStreamed?: true;
}

/** Body chunk of a streamed request body; only recorded when the body was not available up front. */
export interface CaptureRequestBodyEvent extends CaptureEventBase {
	readonly kind: "requestBody";
	readonly id: string;
	readonly body: CaptureBody;
}

/** Protocol upgrade handshake (WebSocket). The frames that follow are `frame` events. */
export interface CaptureUpgradeEvent extends CaptureEventBase {
	readonly kind: "upgrade";
	readonly id: string;
	readonly status: number;
	readonly headers: CaptureHeaders;
}

export interface CaptureResponseEvent extends CaptureEventBase {
	readonly kind: "response";
	readonly id: string;
	readonly status: number;
	readonly headers: CaptureHeaders;
	readonly statusMessage?: string;
}

export interface CaptureChunkEvent extends CaptureEventBase {
	readonly kind: "chunk";
	readonly id: string;
	readonly data: CaptureBody;
}

export interface CaptureFrameEvent extends CaptureEventBase {
	readonly kind: "frame";
	readonly id: string;
	readonly direction: "in" | "out";
	readonly data: CaptureBody;
}

export interface CaptureEndEvent extends CaptureEventBase {
	readonly kind: "end";
	readonly id: string;
	readonly error?: CaptureError;
	/** The response was torn down by the client (abort), which SDKs also do after reading a stream to completion. */
	readonly aborted?: true;
}

/** Free-form annotation, for example when a body cannot be captured. */
export interface CaptureNoteEvent extends CaptureEventBase {
	readonly kind: "note";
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
