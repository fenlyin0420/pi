/** Loads body text for rendering, reading blob-backed bodies on demand. */

import { useEffect, useState } from "react";
import type { CaptureBody } from "../../shared/format.ts";
import { fetchBlob } from "../api.ts";

/** Returns one text per body in order, or undefined while blobs load or when a blob cannot be read. */
export function useTexts(sessionId: string, bodies: readonly CaptureBody[]): string[] | undefined {
	const key = bodies.map((body) => (body.kind === "text" ? `t${body.text.length}` : body.sha256)).join("|");
	const [texts, setTexts] = useState<string[] | undefined>(() => inlineTexts(bodies));

	useEffect(() => {
		const inline = inlineTexts(bodies);
		if (inline) {
			setTexts(inline);
			return;
		}
		let cancelled = false;
		Promise.all(
			bodies.map(async (body) =>
				body.kind === "text" ? body.text : new TextDecoder("utf-8").decode(await fetchBlob(sessionId, body.sha256)),
			),
		)
			.then((parts) => {
				if (!cancelled) setTexts(parts);
			})
			.catch(() => {
				if (!cancelled) setTexts(undefined);
			});
		return () => {
			cancelled = true;
		};
	}, [sessionId, key]);

	return texts;
}

function inlineTexts(bodies: readonly CaptureBody[]): string[] | undefined {
	if (!bodies.every((body) => body.kind === "text")) return undefined;
	return bodies.map((body) => (body.kind === "text" ? body.text : ""));
}
