/** Small guards and formatters for wire JSON, which is untrusted input on both parsers. */

export function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	return value as Record<string, unknown>;
}

export function asArray(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}

export function asString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** JSON text for tool inputs and schemas; invalid or missing values render as an empty object. */
export function prettyJson(value: unknown): string {
	try {
		return JSON.stringify(value, null, 2) ?? "{}";
	} catch {
		return String(value);
	}
}

/** Parses a JSON object or array body; undefined for anything else. */
export function tryParseJson(text: string): unknown {
	const trimmed = text.trim();
	if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
	try {
		return JSON.parse(trimmed) as unknown;
	} catch {
		return undefined;
	}
}

/** One-line summary for request parameters and unknown fields. */export function summarize(value: unknown): string {
	if (value === null) return "null";
	if (typeof value === "string") {
		const compact = value.replace(/\s+/g, " ").trim();
		return compact.length > 160 ? `"${compact.slice(0, 160)}..."` : value;
	}
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	const array = asArray(value);
	if (Array.isArray(value)) return `[${array.length} items]`;
	const record = asRecord(value);
	if (record) {
		const keys = Object.keys(record);
		return keys.length <= 6 ? `{ ${keys.join(", ")} }` : `{ ${keys.length} keys }`;
	}
	return String(value);
}

/** Base64 image payloads are only inlined as data URLs below this size to keep the DOM responsive. */
const MAX_INLINE_IMAGE_BYTES = 256 * 1024;

export function imageBytes(base64: string): number {
	return Math.floor((base64.length * 3) / 4);
}

export function imageDataUrl(mimeType: string, base64: string): string | undefined {
	if (imageBytes(base64) > MAX_INLINE_IMAGE_BYTES) return undefined;
	return `data:${mimeType};base64,${base64}`;
}
