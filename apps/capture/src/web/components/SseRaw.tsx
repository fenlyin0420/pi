/** Raw SSE text split into event blocks, each expandable with a collapsible JSON payload. */

import { useMemo } from "react";
import { formatBytes } from "../format.ts";
import { tryParseJson } from "../llm/guards.ts";
import { CodeBlock } from "./CodeBlock.tsx";
import { JsonTree } from "./JsonTree.tsx";

const MAX_EVENTS = 300;

export function SseRaw({ text }: { text: string }) {
	const blocks = useMemo(
		() =>
			text
				.replaceAll("\r\n", "\n")
				.split("\n\n")
				.filter((block) => block.trim().length > 0),
		[text],
	);
	if (blocks.length === 0) return <p className="empty">no data</p>;
	return (
		<div className="sse-raw">
			{blocks.slice(0, MAX_EVENTS).map((block, index) => {
				const lines = block.split("\n");
				const event = lines.find((line) => line.startsWith("event:"))?.slice("event:".length).trim();
				const data = lines
					.filter((line) => line.startsWith("data:"))
					.map((line) => line.slice("data:".length).trimStart())
					.join("\n");
				const json = tryParseJson(data);
				return (
					<details className="sse-event" key={index}>
						<summary>
							<span className="sse-index">#{index + 1}</span>
							<span className="sse-name">{event ?? "data"}</span>
							<span className="sse-size">{formatBytes(new TextEncoder().encode(data).length)}</span>
						</summary>
						<div className="sse-event-body">
							{json !== undefined ? <JsonTree value={json} /> : <CodeBlock code={data} />}
						</div>
					</details>
				);
			})}
			{blocks.length > MAX_EVENTS && <p className="empty">… {blocks.length - MAX_EVENTS} more events</p>}
		</div>
	);
}
