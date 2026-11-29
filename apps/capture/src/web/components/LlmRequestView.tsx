/** Rendered request view: dialect, sampling chips, system prompt, messages, tools. */

import type { RequestView } from "../llm/types.ts";
import { BlockCard } from "./BlockCard.tsx";
import { CodeBlock } from "./CodeBlock.tsx";

export function LlmRequestView({ view }: { view: RequestView }) {
	return (
		<div className="llm">
			<div className="llm-chips">
				<span className="chip dialect">{view.dialect}</span>
				{view.model !== undefined && <span className="chip model">{view.model}</span>}
				{view.params.map((param) => (
					<span className="chip" key={param.name}>
						<b>{param.name}</b>
						{param.value}
					</span>
				))}
			</div>

			{view.system.length > 0 && (
				<section className="llm-section">
					<h4>
						system <span className="count">{charCount(view.system)} chars</span>
					</h4>
					<div className="blocks">
						{view.system.map((block, index) => (
							<BlockCard key={index} block={block} />
						))}
					</div>
				</section>
			)}

			<section className="llm-section">
				<h4>
					messages <span className="count">{view.messages.length}</span>
				</h4>
				{view.messages.map((message, index) => (
					<article key={index} className={`msg role-${message.role}`}>
						<header>
							<span className="role">{message.role}</span>
							<span className="count">#{index + 1}</span>
						</header>
						<div className="blocks">
							{message.blocks.map((block, blockIndex) => (
								<BlockCard key={blockIndex} block={block} />
							))}
						</div>
					</article>
				))}
			</section>

			{view.tools.length > 0 && (
				<section className="llm-section">
					<h4>
						tools <span className="count">{view.tools.length}</span>
					</h4>
					<div className="tools">
						{view.tools.map((tool, index) => (
							<details key={`${tool.name}-${index}`} className="tool-def">
								<summary>
									<span className="tool-name">{tool.name}</span>
									{tool.description !== undefined && (
										<span className="tool-desc">{tool.description.split("\n")[0]}</span>
									)}
								</summary>
								{tool.description !== undefined && <p className="tool-description">{tool.description}</p>}
								{tool.schema !== undefined && <CodeBlock code={tool.schema} language="json" />}
							</details>
						))}
					</div>
				</section>
			)}

			{view.extra.length > 0 && (
				<section className="llm-section">
					<h4>other fields</h4>
					<div className="llm-chips">
						{view.extra.map((param) => (
							<span className="chip" key={param.name}>
								<b>{param.name}</b>
								{param.value}
							</span>
						))}
					</div>
				</section>
			)}
		</div>
	);
}

function charCount(blocks: RequestView["system"]): number {
	return blocks.reduce((total, block) => total + (block.kind === "text" || block.kind === "thinking" ? block.text.length : 0), 0);
}
