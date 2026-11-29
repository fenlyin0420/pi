/** Formatting helpers shared by the viewer components. */

import type { CaptureBody, Exchange } from "../shared/format.ts";

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatMs(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)} ms`;
	return `${(ms / 1000).toFixed(2)} s`;
}

export function bodyBytes(body: CaptureBody): number {
	if (body.kind === "blob") return body.bytes;
	return new TextEncoder().encode(body.text).length;
}

export function bodyText(body: CaptureBody | undefined): string {
	return body?.kind === "text" ? body.text : "";
}

export function requestText(exchange: Exchange): { text: string; complete: boolean } {
	if (exchange.requestBody?.kind === "text") return { text: exchange.requestBody.text, complete: true };
	const text = exchange.requestBodyChunks.map(bodyText).join("");
	return { text, complete: exchange.requestBodyChunks.every((body) => body.kind === "text") && !exchange.requestBodyStreamed };
}

export function responseText(exchange: Exchange): { text: string; complete: boolean } {
	const text = exchange.chunks.map((chunk) => bodyText(chunk.body)).join("");
	return { text, complete: exchange.chunks.every((chunk) => chunk.body.kind === "text") };
}

export function exchangeDuration(exchange: Exchange): number | undefined {
	if (exchange.endT === undefined) return undefined;
	return exchange.endT - exchange.startT;
}

export function statusTone(status: number | undefined): "pending" | "ok" | "warn" | "error" {
	if (status === undefined) return "pending";
	if (status >= 400) return "error";
	if (status >= 300) return "warn";
	return "ok";
}

/** Pretty-prints JSON bodies; other text is returned unchanged. */
export function prettyText(text: string): string {
	const trimmed = text.trim();
	if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return text;
	try {
		return JSON.stringify(JSON.parse(trimmed), null, 2);
	} catch {
		return text;
	}
}

export function modelOf(exchange: Exchange): string {
	return exchange.model ?? "unknown model";
}

export function matchesFilter(exchange: Exchange, filter: string): boolean {
	if (!filter) return true;
	const needle = filter.toLowerCase();
	return [exchange.method, exchange.url, exchange.model ?? "", String(exchange.status ?? "")]
		.some((value) => value.toLowerCase().includes(needle));
}
