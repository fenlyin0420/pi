/** Renders an inline body or lazily loads the blob it points at. */

import { useEffect, useState } from "react";
import type { CaptureBody } from "../../shared/format.ts";
import { fetchBlob } from "../api.ts";
import { formatBytes, prettyText } from "../format.ts";

interface BodyViewProps {
	sessionId: string;
	body: CaptureBody | undefined;
	emptyLabel: string;
	pretty?: boolean;
}

export function BodyView({ sessionId, body, emptyLabel, pretty = true }: BodyViewProps) {
	if (!body) return <p className="empty">{emptyLabel}</p>;
	if (body.kind === "text") {
		return <pre className="body">{pretty ? prettyText(body.text) : body.text}</pre>;
	}
	return <BlobBody sessionId={sessionId} sha256={body.sha256} bytes={body.bytes} pretty={pretty} />;
}

function BlobBody({ sessionId, sha256, bytes, pretty }: { sessionId: string; sha256: string; bytes: number; pretty: boolean }) {
	const [state, setState] = useState<{ status: "loading" } | { status: "ready"; content: string } | { status: "error"; message: string }>({
		status: "loading",
	});

	useEffect(() => {
		let cancelled = false;
		setState({ status: "loading" });
		fetchBlob(sessionId, sha256)
			.then((data) => {
				if (cancelled) return;
				const text = new TextDecoder("utf-8").decode(data);
				setState({ status: "ready", content: text.includes("\uFFFD") ? hexDump(data) : pretty ? prettyText(text) : text });
			})
			.catch((error: unknown) => {
				if (cancelled) return;
				setState({ status: "error", message: error instanceof Error ? error.message : String(error) });
			});
		return () => {
			cancelled = true;
		};
	}, [sessionId, sha256, pretty]);

	if (state.status === "loading") return <p className="empty">loading {formatBytes(bytes)}...</p>;
	if (state.status === "error") return <p className="empty">blob unavailable: {state.message}</p>;
	return <pre className="body">{state.content}</pre>;
}

function hexDump(data: Uint8Array, limit = 512): string {
	const shown = data.subarray(0, limit);
	const lines: string[] = [];
	for (let offset = 0; offset < shown.length; offset += 16) {
		const row = shown.subarray(offset, offset + 16);
		const hex = [...row].map((byte) => byte.toString(16).padStart(2, "0")).join(" ");
		const ascii = [...row].map((byte) => (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : ".")).join("");
		lines.push(`${offset.toString(16).padStart(6, "0")}  ${hex.padEnd(47)}  ${ascii}`);
	}
	if (data.length > limit) lines.push(`... ${formatBytes(data.length - limit)} not shown`);
	return lines.join("\n");
}
