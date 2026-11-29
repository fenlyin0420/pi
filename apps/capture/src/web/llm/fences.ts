/** Splits assistant text into prose and ``` fences so code blocks can be highlighted. */

export type TextSegment =
	| { kind: "text"; text: string }
	| { kind: "code"; language: string | undefined; code: string };

const FENCE = /^\s*```(.*)$/;

export function splitFences(text: string): TextSegment[] {
	const segments: TextSegment[] = [];
	let buffer: string[] = [];
	let open: { language: string | undefined } | undefined;
	for (const line of text.split("\n")) {
		const match = FENCE.exec(line);
		if (!match) {
			buffer.push(line);
			continue;
		}
		if (open !== undefined) {
			segments.push({ kind: "code", language: open.language, code: buffer.join("\n") });
			open = undefined;
		} else {
			if (buffer.length > 0) segments.push({ kind: "text", text: buffer.join("\n") });
			const tag = (match[1] ?? "").trim().split(/\s+/)[0] ?? "";
			open = { language: tag.length > 0 ? tag : undefined };
		}
		buffer = [];
	}
	if (open !== undefined) segments.push({ kind: "code", language: open.language, code: buffer.join("\n") });
	else if (buffer.length > 0) segments.push({ kind: "text", text: buffer.join("\n") });
	return segments;
}
