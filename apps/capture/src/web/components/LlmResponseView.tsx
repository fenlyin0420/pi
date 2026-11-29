/** Rendered response view: usage chips and the aggregated assistant blocks. */

import type { ResponseView } from "../llm/types.ts";
import { BlockCard } from "./BlockCard.tsx";

export function LlmResponseView({ view }: { view: ResponseView }) {
	return (
		<div className="llm">
			<div className="llm-chips">
				<span className="chip dialect">{view.dialect}</span>
				{view.model !== undefined && <span className="chip model">{view.model}</span>}
				{view.stopReason !== undefined && (
					<span className={`chip stop ${stopTone(view.stopReason)}`}>stop: {view.stopReason}</span>
				)}
				{!view.finished && <span className="chip">streaming</span>}
				{view.usage.map((usage) => (
					<span className="chip" key={usage.name}>
						<b>{usage.name}</b>
						{usage.value}
					</span>
				))}
			</div>
			<section className="llm-section">
				<h4>
					output <span className="count">{view.blocks.length} blocks</span>
				</h4>
				{view.blocks.length === 0 ? (
					<p className="empty">no content blocks yet</p>
				) : (
					<div className="blocks">
						{view.blocks.map((block, index) => (
							<BlockCard key={index} block={block} />
						))}
					</div>
				)}
			</section>
		</div>
	);
}

function stopTone(reason: string): string {
	if (reason.includes("error") || reason === "length") return "warn";
	if (reason === "stop" || reason === "end_turn" || reason === "completed" || reason === "STOP") return "ok";
	return "";
}
