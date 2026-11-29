/** Normalizes the header shapes of undici and node:http into capture header pairs. */

import type { CaptureHeaders } from "./types.ts";

type HeaderValue = string | string[] | number | undefined | readonly string[];

/** Object form (node and undici), flat name/value array (undici), or any header iterable. */
export type HeaderSource =
	| Readonly<Record<string, HeaderValue>>
	| readonly string[]
	| Iterable<readonly [string, HeaderValue]>
	| null
	| undefined;

export function toCaptureHeaders(source: HeaderSource): CaptureHeaders {
	if (source === null || source === undefined) return [];
	if (Array.isArray(source)) return fromFlatArray(source as readonly string[]);
	if (isHeaderIterable(source)) {
		const pairs: (readonly [string, string])[] = [];
		for (const [name, value] of source) {
			for (const single of toValues(value)) pairs.push([name, single]);
		}
		return pairs;
	}
	const pairs: (readonly [string, string])[] = [];
	for (const [name, value] of Object.entries(source)) {
		for (const single of toValues(value)) pairs.push([name, single]);
	}
	return pairs;
}

function fromFlatArray(source: readonly string[]): CaptureHeaders {
	const pairs: (readonly [string, string])[] = [];
	for (let index = 0; index + 1 < source.length; index += 2) {
		pairs.push([source[index]!, source[index + 1]!]);
	}
	return pairs;
}

// Header iterables are the wire shape undici hands to a dispatcher; arrays are handled above.
function isHeaderIterable(
	source: Exclude<HeaderSource, null | undefined>,
): source is Iterable<readonly [string, HeaderValue]> {
	return typeof (source as { [Symbol.iterator]?: unknown })[Symbol.iterator] === "function";
}

function toValues(value: HeaderValue): string[] {
	if (value === undefined) return [];
	if (Array.isArray(value)) return value.map((single) => String(single));
	return [String(value)];
}
