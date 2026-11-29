/** Browser side of the capture API: session list, live exchange stream, and blob reads. */

import type { Exchange, SessionMeta } from "../shared/format.ts";

export async function fetchSessions(): Promise<SessionMeta[]> {
	const response = await fetch("/api/sessions");
	if (!response.ok) throw new Error(`sessions: ${response.status}`);
	return (await response.json()) as SessionMeta[];
}

export interface StreamHandlers {
	onInit(exchanges: Exchange[]): void;
	onExchange(exchanges: Exchange[]): void;
	onError(message: string): void;
}

/** Subscribes to one capture file; returns a disconnect function. */
export function openSessionStream(sessionId: string, handlers: StreamHandlers): () => void {
	const source = new EventSource(`/api/sessions/${encodeURIComponent(sessionId)}/stream`);
	source.addEventListener("init", (event) => {
		handlers.onInit(JSON.parse((event as MessageEvent<string>).data) as Exchange[]);
	});
	source.addEventListener("exchange", (event) => {
		handlers.onExchange(JSON.parse((event as MessageEvent<string>).data) as Exchange[]);
	});
	source.addEventListener("error", () => handlers.onError("stream disconnected"));
	return () => source.close();
}

export async function fetchBlob(sessionId: string, sha256: string): Promise<Uint8Array> {
	const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/blobs/${sha256}`);
	if (!response.ok) throw new Error(`blob: ${response.status}`);
	return new Uint8Array(await response.arrayBuffer());
}
