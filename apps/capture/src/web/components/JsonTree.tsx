/** Collapsible JSON tree with the same token colors as the code blocks. */

import { useState } from "react";

const DEFAULT_DEPTH = 2;
const MAX_CHILDREN = 200;
const MAX_STRING = 600;

export function JsonTree({ value }: { value: unknown }) {
	return (
		<div className="json-tree">
			<JsonNode value={value} depth={0} />
		</div>
	);
}

function JsonNode({ value, depth, name }: { value: unknown; depth: number; name?: string }) {
	const [open, setOpen] = useState(depth < DEFAULT_DEPTH);
	if (value === null) return <JsonLeaf name={name} text="null" tone="null" />;
	if (typeof value === "string") {
		const long = value.length > MAX_STRING;
		return <JsonLeaf name={name} text={`"${long ? `${value.slice(0, MAX_STRING)}…` : value}"`} tone="string" suffix={long ? `${value.length} chars` : undefined} />;
	}
	if (typeof value === "number") return <JsonLeaf name={name} text={String(value)} tone="number" />;
	if (typeof value === "boolean") return <JsonLeaf name={name} text={String(value)} tone="boolean" />;
	if (typeof value !== "object") return <JsonLeaf name={name} text={String(value)} tone="null" />;

	const isArray = Array.isArray(value);
	const entries: [string, unknown][] = isArray
		? value.map((child, index) => [String(index), child] as [string, unknown])
		: Object.entries(value as Record<string, unknown>);
	const shown = entries.slice(0, MAX_CHILDREN);
	const hidden = entries.length - shown.length;
	return (
		<div className="json-node">
			<div className="json-line">
				<button type="button" className="json-toggle" onClick={() => setOpen((current) => !current)} aria-label={open ? "collapse" : "expand"}>
					{open ? "▾" : "▸"}
				</button>
				{name !== undefined && (
					<>
						<span className="json-key">{name}</span>
						<span className="json-punct">: </span>
					</>
				)}
				<span className="json-bracket">{isArray ? "[" : "{"}</span>
				{!open && <span className="json-count">{entries.length} {isArray ? "items" : "keys"}</span>}
				{!open && <span className="json-bracket">{isArray ? "]" : "}"}</span>}
			</div>
			{open && (
				<>
					<div className="json-children">
						{shown.map(([key, child]) => (
							<JsonNode key={key} value={child} depth={depth + 1} name={isArray ? undefined : key} />
						))}
						{hidden > 0 && <div className="json-count">… {hidden} more</div>}
					</div>
					<div className="json-line">
						<span className="json-bracket">{isArray ? "]" : "}"}</span>
					</div>
				</>
			)}
		</div>
	);
}

function JsonLeaf({ name, text, tone, suffix }: { name?: string; text: string; tone: string; suffix?: string }) {
	return (
		<div className="json-line">
			{name !== undefined && (
				<>
					<span className="json-key">{name}</span>
					<span className="json-punct">: </span>
				</>
			)}
			<span className={`json-${tone}`}>{text}</span>
			{suffix !== undefined && <span className="json-count"> ({suffix})</span>}
		</div>
	);
}
