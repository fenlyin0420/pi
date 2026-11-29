/** Detail pane for one exchange: overview, request, response, and stream timeline. */

import { useMemo, useState } from "react";
import type { CaptureBody, CaptureHeaders, Exchange } from "../../shared/format.ts";
import { bodyBytes, exchangeDuration, formatBytes, formatMs, modelOf, prettyText, statusTone } from "../format.ts";
import { tryParseJson } from "../llm/guards.ts";
import { parseRequestPayload } from "../llm/request.ts";
import { parseResponseStream } from "../llm/stream.ts";
import { useTexts } from "../llm/useTexts.ts";
import { BodyView } from "./BodyView.tsx";
import { CodeBlock } from "./CodeBlock.tsx";
import { JsonTree } from "./JsonTree.tsx";
import { LlmRequestView } from "./LlmRequestView.tsx";
import { LlmResponseView } from "./LlmResponseView.tsx";
import { SseRaw } from "./SseRaw.tsx";
import { StreamEventTable } from "./StreamEventTable.tsx";

type Tab = "overview" | "request" | "response" | "timeline";

type BodyMode = "rendered" | "raw" | "tree" | "events" | "text";

interface ExchangeDetailProps {
	sessionId: string;
	exchange: Exchange;
}

export function ExchangeDetail({ sessionId, exchange }: ExchangeDetailProps) {
	const [tab, setTab] = useState<Tab>("overview");
	const duration = exchangeDuration(exchange);
	return (
		<section className="detail">
			<header className="detail-header">
				<div className="detail-title">
					<span className="method">{exchange.method}</span>
					<span className="url">{exchange.url}</span>
				</div>
				<nav className="tabs">
					{(["overview", "request", "response", "timeline"] as const).map((name) => (
						<button key={name} type="button" className={tab === name ? "active" : ""} onClick={() => setTab(name)}>
							{name}
						</button>
					))}
				</nav>
			</header>

			{tab === "overview" && (
				<div className="pane pane-panel">
					<dl className="facts">
						<Fact label="layer" value={exchange.layer} />
						<Fact label="model" value={modelOf(exchange)} />
						<Fact
							label="status"
							value={exchange.status === undefined ? "pending" : `${exchange.status}${exchange.statusMessage ? ` ${exchange.statusMessage}` : ""}`}
							tone={statusTone(exchange.status)}
						/>
						<Fact label="duration" value={duration === undefined ? "open" : formatMs(duration)} />
						<Fact
							label="first byte"
							value={exchange.firstByteT === undefined ? "-" : formatMs(exchange.firstByteT - exchange.startT)}
						/>
						<Fact label="upload" value={formatBytes(exchange.bytesOut)} />
						<Fact label="download" value={formatBytes(exchange.bytesIn)} />
						<Fact label="request id" value={exchange.id} />
					</dl>
					{exchange.error && <p className="error-line">{exchange.error.name ? `${exchange.error.name}: ` : ""}{exchange.error.message}</p>}
					{exchange.error === undefined && exchange.aborted && (
						<p className="note-line">
							client aborted the response after reading {formatBytes(exchange.bytesIn)}; SDKs do this once a stream is
							complete
						</p>
					)}
					{exchange.notes.map((note) => (
						<p key={note} className="note-line">
							{note}
						</p>
					))}
					<h3>request headers</h3>
					<HeaderTable headers={exchange.headers} />
					<h3>response headers</h3>
					<HeaderTable headers={exchange.responseHeaders} />
				</div>
			)}

			{tab === "request" && (
				<div className="pane">
					<RequestBody sessionId={sessionId} exchange={exchange} />
				</div>
			)}

			{tab === "response" && (
				<div className="pane">
					<ResponseBody sessionId={sessionId} exchange={exchange} />
				</div>
			)}

			{tab === "timeline" && (
				<div className="pane">
					<div className="pane-grow">
						<Timeline exchange={exchange} />
					</div>
				</div>
			)}
		</section>
	);
}

function Fact({ label, value, tone }: { label: string; value: string; tone?: string }) {	return (
		<>
			<dt>{label}</dt>
			<dd className={tone ?? ""}>{value}</dd>
		</>
	);
}

function ModeSwitch<T extends string>({
	modes,
	mode,
	onChange,
}: {
	modes: readonly T[];
	mode: T;
	onChange(next: T): void;
}) {
	return (
		<div className="mode-switch">
			{modes.map((name) => (
				<button key={name} type="button" className={mode === name ? "active" : ""} onClick={() => onChange(name)}>
					{name}
				</button>
			))}
		</div>
	);
}

function HeaderTable({ headers }: { headers: CaptureHeaders }) {
	if (headers.length === 0) return <p className="empty">none</p>;
	return (
		<table className="headers">
			<tbody>
				{headers.map(([name, value], index) => (
					<tr key={`${name}-${index}`}>
						<th>{name}</th>
						<td>{value}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

function RequestBody({ sessionId, exchange }: { sessionId: string; exchange: Exchange }) {
	const bodies = exchange.requestBody !== undefined ? [exchange.requestBody] : exchange.requestBodyChunks;
	const texts = useTexts(sessionId, bodies);
	const text = texts?.join("");
	const view = useMemo(() => (text === undefined || text.length === 0 ? undefined : parseRequestPayload(text)), [text]);
	const json = useMemo(() => (text === undefined ? undefined : tryParseJson(text)), [text]);
	const [mode, setMode] = useState<BodyMode>("raw");

	if (bodies.length === 0) return <p className="empty">no request body</p>;
	if (texts === undefined) return <p className="empty">loading body...</p>;
	return (
		<>
			<ModeSwitch<BodyMode>
				modes={[...(view === undefined ? [] : (["rendered"] as const)), "raw", ...(json === undefined ? [] : (["tree"] as const))]}
				mode={mode}
				onChange={setMode}
			/>
			{mode === "rendered" && view !== undefined && (
				<div className="pane-grow">
					<LlmRequestView view={view} />
				</div>
			)}
			{mode === "raw" && (
				<div className="pane-fill">
					<CodeBlock
						code={json === undefined ? (text ?? "") : prettyText(text ?? "")}
						language={json === undefined ? undefined : "json"}
					/>
				</div>
			)}
			{mode === "tree" && json !== undefined && (
				<div className="pane-fill">
					<JsonTree value={json} />
				</div>
			)}
		</>
	);
}

function ResponseBody({ sessionId, exchange }: { sessionId: string; exchange: Exchange }) {
	const bodies = exchange.chunks.map((chunk) => chunk.body);
	const texts = useTexts(sessionId, bodies);
	const view = useMemo(() => {
		if (texts === undefined) return undefined;
		return parseResponseStream(exchange.chunks.map((chunk, index) => ({ t: chunk.t - exchange.startT, text: texts[index] ?? "" })));
	}, [texts, exchange]);
	const raw = texts?.join("") ?? "";
	const json = useMemo(() => (raw.length === 0 ? undefined : tryParseJson(raw)), [raw]);
	const [mode, setMode] = useState<BodyMode>("raw");

	if (exchange.frames.length > 0) {
		return (
			<div className="frames">
				{exchange.frames.map((frame, index) => (
					<FrameRow key={index} sessionId={sessionId} index={index} frame={frame} />
				))}
			</div>
		);
	}
	if (bodies.length === 0) return <p className="empty">no response body yet</p>;
	if (texts === undefined) return <p className="empty">loading body...</p>;
	const isEventStream = raw.includes("data:");
	return (
		<>
			<ModeSwitch<BodyMode>
				modes={[...(view === undefined ? [] : (["rendered", "events"] as const)), "raw", "text"]}
				mode={mode}
				onChange={setMode}
			/>
			{mode === "rendered" && view !== undefined && (
				<div className="pane-grow">
					<LlmResponseView view={view} />
				</div>
			)}
			{mode === "events" && view !== undefined && (
				<div className="pane-grow">
					<StreamEventTable events={view.events} />
				</div>
			)}
			{mode === "raw" &&
				(isEventStream ? (
					<div className="pane-grow">
						<SseRaw text={raw} />
					</div>
				) : (
					<div className="pane-fill">
						<CodeBlock code={json === undefined ? raw : prettyText(raw)} language={json === undefined ? undefined : "json"} />
					</div>
				))}
			{mode === "text" && (
				<div className="pane-fill">
					<CodeBlock code={raw} />
				</div>
			)}
		</>
	);
}

function Timeline({ exchange }: { exchange: Exchange }) {
	const rows = useMemo(() => {
		const entries = [
			...exchange.chunks.map((chunk, index) => ({ kind: "chunk" as const, index, t: chunk.t, body: chunk.body })),
			...exchange.frames.map((frame, index) => ({ kind: "frame" as const, index, t: frame.t, body: frame.body, direction: frame.direction })),
		];
		entries.sort((left, right) => left.t - right.t);
		return entries;
	}, [exchange]);
	if (rows.length === 0) return <p className="empty">no body received yet</p>;
	let previous = exchange.startT;
	return (
		<table className="timeline">
			<thead>
				<tr>
					<th>#</th>
					<th>offset</th>
					<th>delta</th>
					<th>size</th>
					<th>preview</th>
				</tr>
			</thead>
			<tbody>
				{rows.map((row) => {
					const delta = row.t - previous;
					previous = row.t;
					return (
						<tr key={`${row.kind}-${row.index}`}>
							<td className={row.kind === "frame" ? "frame-cell" : ""}>{row.kind === "frame" ? `${row.direction}` : row.index + 1}</td>
							<td>{formatMs(row.t - exchange.startT)}</td>
							<td>{formatMs(delta)}</td>
							<td>{formatBytes(bodyBytes(row.body))}</td>
							<td className="preview">{preview(row.body)}</td>
						</tr>
					);
				})}
			</tbody>
		</table>
	);
}

function FrameRow({
	sessionId,
	index,
	frame,
}: {
	sessionId: string;
	index: number;
	frame: { t: number; direction: "in" | "out"; body: CaptureBody };
}) {
	return (
		<details className="sse-event">
			<summary>
				<span className="sse-index">#{index + 1}</span>
				<span className="sse-name">{frame.direction === "in" ? "server" : "client"}</span>
				<span className="sse-size">{formatBytes(bodyBytes(frame.body))}</span>
			</summary>
			<BodyView sessionId={sessionId} body={frame.body} emptyLabel="empty frame" pretty={false} />
		</details>
	);
}

function preview(body: CaptureBody): string {
	if (body.kind === "blob") return `<${formatBytes(body.bytes)} binary>`;
	const line = body.text.replace(/\s+/g, " ").trim();
	return line.length > 140 ? `${line.slice(0, 140)}...` : line;
}
