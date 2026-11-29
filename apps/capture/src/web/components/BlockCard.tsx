/** Renders one content block: text (with fenced code), thinking, image, tool call, or tool result. */

import { useState } from "react";
import { looksLikeJson } from "../highlight.ts";
import { splitFences } from "../llm/fences.ts";
import type { ContentBlockView } from "../llm/types.ts";
import { CodeBlock } from "./CodeBlock.tsx";

const COLLAPSE_CHARS = 1600;

export function BlockCard({ block }: { block: ContentBlockView }) {
	switch (block.kind) {
		case "text":
			return <TextBlock text={block.text} />;
		case "thinking":
			return (
				<LongText
					text={block.text}
					className="block-thinking"
					label={block.redacted === true ? "thinking (redacted)" : "thinking"}
					muted
				/>
			);
		case "image":
			return <ImageBlock block={block} />;
		case "toolCall":
			return (
				<div className="block-tool">
					<header>
						<span className="tool-name">{block.name}</span>
						{block.id !== undefined && <code className="tool-id">{block.id}</code>}
					</header>
					{looksLikeJson(block.input) ? (
						<CodeBlock code={prettyJson(block.input)} language="json" />
					) : (
						<LongText text={block.input} className="block-tool-input" />
					)}
				</div>
			);
		case "toolResult":
			return (
				<div className={`block-result${block.isError === true ? " error" : ""}`}>
					<header>
						<span className="tool-name">{block.name ?? "tool result"}</span>
						{block.isError === true && <span className="status error">error</span>}
					</header>
					{looksLikeJson(block.text) ? (
						<CodeBlock code={prettyJson(block.text)} language="json" />
					) : (
						<LongText text={block.text} className="block-result-text" muted />
					)}
				</div>
			);
	}
}

function TextBlock({ text }: { text: string }) {
	const segments = splitFences(text);
	if (!segments.some((segment) => segment.kind === "code")) return <LongText text={text} className="block-text" />;
	return (
		<div className="block-text">
			{segments.map((segment, index) =>
				segment.kind === "code" ? (
					<CodeBlock key={index} code={segment.code} language={segment.language} />
				) : segment.text.trim().length > 0 ? (
					<LongText key={index} text={segment.text} className="block-text-part" />
				) : null,
			)}
		</div>
	);
}

function ImageBlock({ block }: { block: ContentBlockView & { kind: "image" } }) {
	const [open, setOpen] = useState(false);
	const size = `${(block.bytes / 1024).toFixed(1)} KB`;
	if (block.dataUrl === undefined) {
		return (
			<p className="empty">
				image {block.mimeType} · {size}
			</p>
		);
	}
	return (
		<div className="block-image">
			<button type="button" className="image-toggle" onClick={() => setOpen((value) => !value)}>
				{open ? "hide" : "show"} image · {block.mimeType} · {size}
			</button>
			{open && <img src={block.dataUrl} alt={`${block.mimeType} attachment`} />}
		</div>
	);
}

function LongText({ text, className, label, muted }: { text: string; className: string; label?: string; muted?: boolean }) {
	const [expanded, setExpanded] = useState(false);
	if (text.length === 0) return <p className="empty">{label ?? "empty"}</p>;
	const long = text.length > COLLAPSE_CHARS;
	const shown = long && !expanded ? text.slice(0, COLLAPSE_CHARS) : text;
	return (
		<div className={`${className}${muted === true ? " muted" : ""}`}>
			{label !== undefined && (
				<div className="block-label">
					{label} · {text.length} chars
				</div>
			)}
			<pre>{shown}</pre>
			{long && (
				<button type="button" className="expand" onClick={() => setExpanded((value) => !value)}>
					{expanded ? "collapse" : `show all ${text.length} chars`}
				</button>
			)}
		</div>
	);
}

/** Tool inputs are captured as raw streaming JSON; pretty-print them when they parse. */
function prettyJson(text: string): string {
	const trimmed = text.trim();
	try {
		return JSON.stringify(JSON.parse(trimmed), null, 2);
	} catch {
		return text;
	}
}
