/** Parses captured response bytes into rendered blocks: thinking, text, and tool calls, per dialect. */

import { asArray, asNumber, asRecord, asString, prettyJson } from "./guards.ts";
import type { ContentBlockView, ParamView, RequestDialect, ResponseView, StreamEventView } from "./types.ts";

export interface StreamChunk {
	/** Milliseconds from the start of the exchange. */
	t: number;
	text: string;
}

interface ToolBlock {
	kind: "toolCall";
	id?: string;
	name: string;
	input: string;
}

interface Aggregate {
	dialect: RequestDialect;
	blocks: ContentBlockView[];
	open: Map<number, number>;
	tools: Map<string, number>;
	usage: Map<string, number>;
	stopReason?: string;
	model?: string;
	finished: boolean;
	events: StreamEventView[];
}

/** Renders a captured response body; returns undefined when the bytes are not a stream we understand. */
export function parseResponseStream(chunks: readonly StreamChunk[]): ResponseView | undefined {
	const events = splitEvents(chunks);
	const parsed: { t: number; event?: string; data: string; value?: Record<string, unknown> }[] = [];
	for (const raw of events) {
		const fields = readEventBlock(raw.block);
		if (!fields) continue;
		const value = fields.data === "[DONE]" ? undefined : asRecord(parseJson(fields.data));
		parsed.push({ t: raw.t, event: fields.event, data: fields.data, ...(value === undefined ? {} : { value }) });
	}
	const dialect = detectDialect(parsed);
	if (!dialect) return undefined;
	const state: Aggregate = {
		dialect,
		blocks: [],
		open: new Map(),
		tools: new Map(),
		usage: new Map(),
		finished: false,
		events: [],
	};
	for (const item of parsed) {
		const label = item.value === undefined ? (item.data === "[DONE]" ? "done" : (item.event ?? "data")) : eventLabel(dialect, item.value);
		const before = state.blocks.map((block) => blockText(block).length);
		if (item.data === "[DONE]") {
			state.finished = true;
		} else if (item.value) {
			applyEvent(state, item.value, item.t);
		}
		state.events.push({ t: item.t, label, ...(detailFor(state, before) ? { detail: detailFor(state, before) } : {}) });
	}
	if (state.blocks.length === 0 && state.events.length === 0) return undefined;
	return {
		dialect,
		model: state.model,
		blocks: state.blocks,
		stopReason: state.stopReason,
		usage: [...state.usage.entries()].map(([name, value]) => ({ name, value: String(value) })),
		events: state.events,
		finished: state.finished || state.stopReason !== undefined,
	};
}

function splitEvents(chunks: readonly StreamChunk[]): { t: number; block: string }[] {
	const events: { t: number; block: string }[] = [];
	let pending = "";
	for (const chunk of chunks) {
		pending += chunk.text.replaceAll("\r\n", "\n");
		for (;;) {
			const boundary = pending.indexOf("\n\n");
			if (boundary === -1) break;
			events.push({ t: chunk.t, block: pending.slice(0, boundary) });
			pending = pending.slice(boundary + 2);
		}
	}
	if (pending.trim().length > 0) events.push({ t: chunks.at(-1)?.t ?? 0, block: pending });
	return events;
}

function readEventBlock(block: string): { event?: string; data: string } | undefined {
	let event: string | undefined;
	const data: string[] = [];
	for (const line of block.split("\n")) {
		if (line.startsWith("event:")) event = line.slice("event:".length).trim();
		else if (line.startsWith("data:")) data.push(line.slice("data:".length).trimStart());
	}
	if (event === undefined && data.length === 0) return undefined;
	return { event, data: data.join("\n") };
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}

function detectDialect(
	events: readonly { value?: Record<string, unknown> }[],
): RequestDialect | undefined {
	for (const { value } of events) {
		if (!value) continue;
		const type = asString(value.type);
		if (type?.startsWith("response.")) return "openai-responses";
		if (type === "message_start" || type === "content_block_start" || type === "content_block_delta") return "anthropic";
		if (type === "text_start" || type === "toolcall_start" || type === "start" || type === "thinking_start") {
			return "pi-messages";
		}
		if (Array.isArray(value.choices) || value.object === "chat.completion.chunk") return "openai-chat";
		if (Array.isArray(value.candidates) || value.usageMetadata !== undefined) return "google";
	}
	return undefined;
}

function eventLabel(dialect: RequestDialect, value: Record<string, unknown>): string {
	const type = asString(value.type);
	if (dialect === "openai-chat") {
		const choice = asRecord(asArray(value.choices)[0]);
		const delta = asRecord(choice?.delta);
		if (asString(choice?.finish_reason)) return `finish ${asString(choice?.finish_reason)}`;
		if (delta) {
			if (asString(delta.content)) return "text";
			if (asString(delta.reasoning_content) ?? asString(delta.reasoning) ?? asString(delta.reasoning_text)) return "thinking";
			if (asArray(delta.tool_calls).length > 0) return "tool_call";
		}
		return "chunk";
	}
	return type ?? "event";
}

function detailFor(state: Aggregate, before: readonly number[]): string | undefined {
	const after = state.blocks.map((block) => blockText(block).length);
	const deltas = after.map((length, index) => length - (before[index] ?? 0)).filter((delta) => delta > 0);
	if (deltas.length === 0) return undefined;
	return deltas.map((delta) => `+${delta}`).join(" ");
}

function blockText(block: ContentBlockView): string {
	if (block.kind === "text" || block.kind === "thinking") return block.text;
	if (block.kind === "toolCall") return block.input;
	if (block.kind === "toolResult") return block.text;
	return block.mimeType;
}

function applyEvent(state: Aggregate, value: Record<string, unknown>, t: number): void {
	switch (state.dialect) {
		case "anthropic":
			applyAnthropic(state, value);
			return;
		case "openai-chat":
			applyOpenAiChat(state, value);
			return;
		case "openai-responses":
			applyOpenAiResponses(state, value);
			return;
		case "google":
			applyGoogle(state, value);
			return;
		case "pi-messages":
			applyPiMessages(state, value);
			return;
		case "unknown":
			return;
	}
	void t;
}

function usage(state: Aggregate, name: string, value: unknown): void {
	const number = asNumber(value);
	if (number !== undefined) state.usage.set(name, number);
}

function pushBlock<T extends ContentBlockView>(state: Aggregate, block: T): T {
	state.blocks.push(block);
	return block;
}

function lastOpenBlock(state: Aggregate, key: number, kind: ContentBlockView["kind"]): ContentBlockView | undefined {
	const index = state.open.get(key);
	const block = index === undefined ? undefined : state.blocks[index];
	return block?.kind === kind ? block : undefined;
}

function tokenIndex(state: Aggregate, key: string, create: () => ToolBlock): ToolBlock {
	const existing = state.tools.get(key);
	if (existing !== undefined) {
		const block = state.blocks[existing];
		if (block?.kind === "toolCall") return block;
	}
	const block = pushBlock(state, create());
	state.tools.set(key, state.blocks.length - 1);
	return block;
}

function appendInput(block: ToolBlock, delta: string | undefined): void {
	if (delta) block.input += delta;
}

function applyAnthropic(state: Aggregate, value: Record<string, unknown>): void {
	switch (asString(value.type)) {
		case "message_start": {
			const message = asRecord(value.message);
			state.model = asString(message?.model) ?? state.model;
			const messageUsage = asRecord(message?.usage);
			usage(state, "input", messageUsage?.input_tokens);
			usage(state, "output", messageUsage?.output_tokens);
			usage(state, "cache read", messageUsage?.cache_read_input_tokens);
			usage(state, "cache write", messageUsage?.cache_creation_input_tokens);
			return;
		}
		case "content_block_start": {
			const index = asNumber(value.index);
			const contentBlock = asRecord(value.content_block);
			if (index === undefined || !contentBlock) return;
			const type = asString(contentBlock.type);
			if (type === "text") {
				state.open.set(index, state.blocks.length);
				pushBlock(state, { kind: "text", text: asString(contentBlock.text) ?? "" });
			} else if (type === "thinking") {
				state.open.set(index, state.blocks.length);
				pushBlock(state, { kind: "thinking", text: asString(contentBlock.thinking) ?? "" });
			} else if (type === "redacted_thinking") {
				state.open.set(index, state.blocks.length);
				pushBlock(state, { kind: "thinking", text: "[reasoning redacted]", redacted: true });
			} else if (type === "tool_use") {
				state.open.set(index, state.blocks.length);
				// The start event carries an empty input object; the JSON arrives as input_json_delta chunks.
				const initial = contentBlock.input;
				const empty =
					initial === undefined ||
					(typeof initial === "object" && initial !== null && Object.keys(initial).length === 0);
				pushBlock(state, {
					kind: "toolCall",
					id: asString(contentBlock.id),
					name: asString(contentBlock.name) ?? "tool",
					input: empty ? "" : prettyJson(initial),
				});
			}
			return;
		}
		case "content_block_delta": {
			const index = asNumber(value.index);
			const delta = asRecord(value.delta);
			if (index === undefined || !delta) return;
			const type = asString(delta.type);
			if (type === "text_delta") {
				const block = lastOpenBlock(state, index, "text");
				if (block?.kind === "text") block.text += asString(delta.text) ?? "";
			} else if (type === "thinking_delta") {
				const block = lastOpenBlock(state, index, "thinking");
				if (block?.kind === "thinking") block.text += asString(delta.thinking) ?? "";
			} else if (type === "input_json_delta") {
				const block = lastOpenBlock(state, index, "toolCall");
				if (block?.kind === "toolCall") appendInput(block, asString(delta.partial_json));
			}
			return;
		}
		case "message_delta": {
			const delta = asRecord(value.delta);
			const stop = asString(delta?.stop_reason);
			if (stop) state.stopReason = stop;
			const deltaUsage = asRecord(value.usage);
			usage(state, "output", deltaUsage?.output_tokens);
			usage(state, "cache read", deltaUsage?.cache_read_input_tokens);
			usage(state, "cache write", deltaUsage?.cache_creation_input_tokens);
			return;
		}
		case "message_stop":
			state.finished = true;
			return;
		case "error": {
			const error = asRecord(value.error);
			state.stopReason = `error: ${asString(error?.message) ?? asString(error?.type) ?? "unknown"}`;
			state.finished = true;
			return;
		}
		default:
			return;
	}
}

function applyOpenAiChat(state: Aggregate, value: Record<string, unknown>): void {
	const choice = asRecord(asArray(value.choices)[0]);
	const delta = asRecord(choice?.delta);
	if (delta) {
		const text = asString(delta.content);
		if (text) {
			const block = state.blocks.at(-1);
			if (block?.kind === "text") block.text += text;
			else pushBlock(state, { kind: "text", text });
		}
		const reasoning = asString(delta.reasoning_content) ?? asString(delta.reasoning) ?? asString(delta.reasoning_text);
		if (reasoning) {
			const block = state.blocks.at(-1);
			if (block?.kind === "thinking") block.text += reasoning;
			else pushBlock(state, { kind: "thinking", text: reasoning });
		}
		for (const raw of asArray(delta.tool_calls)) {
			const call = asRecord(raw);
			if (!call) continue;
			const key = String(asNumber(call.index) ?? state.tools.size);
			const fn = asRecord(call.function);
			const name = asString(fn?.name);
			const id = asString(call.id);
			const block = tokenIndex(state, key, () => ({
				kind: "toolCall",
				name: name ?? "tool",
				id,
				input: "",
			}));
			if (name && block.name === "tool") block.name = name;
			appendInput(block, asString(fn?.arguments));
		}
	}
	const finish = asString(choice?.finish_reason);
	if (finish) state.stopReason = finish;
	const chunkUsage = asRecord(value.usage);
	if (chunkUsage) {
		usage(state, "input", chunkUsage.prompt_tokens);
		usage(state, "output", chunkUsage.completion_tokens);
		usage(state, "cache read", asRecord(chunkUsage.prompt_tokens_details)?.cached_tokens);
	}
	const model = asString(value.model);
	if (model) state.model = model;
}

function applyOpenAiResponses(state: Aggregate, value: Record<string, unknown>): void {
	const type = asString(value.type) ?? "";
	if (type.endsWith("output_text.delta")) {
		const text = asString(value.delta);
		if (text) {
			const block = state.blocks.at(-1);
			if (block?.kind === "text") block.text += text;
			else pushBlock(state, { kind: "text", text });
		}
		return;
	}
	if (type.includes("reasoning") && type.endsWith(".delta")) {
		const text = asString(value.delta);
		if (text) {
			const block = state.blocks.at(-1);
			if (block?.kind === "thinking") block.text += text;
			else pushBlock(state, { kind: "thinking", text });
		}
		return;
	}
	if (type.endsWith("output_item.added")) {
		const item = asRecord(value.item);
		if (asString(item?.type) === "function_call") {
			const key = asString(item?.id) ?? String(asNumber(value.output_index) ?? state.tools.size);
			tokenIndex(state, key, () => ({
				kind: "toolCall",
				name: asString(item?.name) ?? "function",
				id: asString(item?.call_id),
				input: asString(item?.arguments) ?? "",
			}));
		}
		return;
	}
	if (type.endsWith("function_call_arguments.delta")) {
		const key = asString(value.item_id) ?? String(asNumber(value.output_index) ?? "");
		const block = state.tools.get(key);
		const target = block === undefined ? undefined : state.blocks[block];
		if (target?.kind === "toolCall") appendInput(target, asString(value.delta));
		return;
	}
	if (type.endsWith("completed")) {
		const response = asRecord(value.response);
		const responseUsage = asRecord(response?.usage);
		usage(state, "input", responseUsage?.input_tokens);
		usage(state, "output", responseUsage?.output_tokens);
		usage(state, "cache read", asRecord(responseUsage?.input_tokens_details)?.cached_tokens);
		state.stopReason = asString(response?.status) ?? "completed";
		state.finished = true;
		return;
	}
	if (type.endsWith("failed") || type.endsWith("error")) {
		const response = asRecord(value.response);
		state.stopReason = `error: ${asString(asRecord(response?.error)?.message) ?? asString(value.message) ?? "failed"}`;
		state.finished = true;
	}
}

function applyGoogle(state: Aggregate, value: Record<string, unknown>): void {
	const candidate = asRecord(asArray(value.candidates)[0]);
	const parts = asArray(asRecord(candidate?.content)?.parts);
	for (const raw of parts) {
		const part = asRecord(raw);
		if (!part) continue;
		const text = asString(part.text);
		if (text) {
			if (part.thought === true) pushBlock(state, { kind: "thinking", text });
			else {
				const block = state.blocks.at(-1);
				if (block?.kind === "text") block.text += text;
				else pushBlock(state, { kind: "text", text });
			}
			continue;
		}
		const call = asRecord(part.functionCall);
		if (call) {
			pushBlock(state, {
				kind: "toolCall",
				name: asString(call.name) ?? "function",
				input: prettyJson(call.args),
			});
		}
	}
	const finish = asString(candidate?.finishReason);
	if (finish) state.stopReason = finish;
	const metadata = asRecord(value.usageMetadata);
	if (metadata) {
		usage(state, "input", metadata.promptTokenCount);
		usage(state, "output", metadata.candidatesTokenCount);
		usage(state, "cache read", metadata.cachedContentTokenCount);
		usage(state, "thinking", metadata.thoughtsTokenCount);
	}
	const model = asString(value.modelVersion);
	if (model) state.model = model;
}

function applyPiMessages(state: Aggregate, value: Record<string, unknown>): void {
	const index = asNumber(value.contentIndex);
	const type = asString(value.type);
	if (type === "text_start" && index !== undefined) {
		state.open.set(index, state.blocks.length);
		pushBlock(state, { kind: "text", text: "" });
		return;
	}
	if (type === "thinking_start" && index !== undefined) {
		state.open.set(index, state.blocks.length);
		pushBlock(state, { kind: "thinking", text: "" });
		return;
	}
	if (type === "text_delta" && index !== undefined) {
		const block = lastOpenBlock(state, index, "text");
		if (block?.kind === "text") block.text += asString(value.delta) ?? "";
		return;
	}
	if (type === "thinking_delta" && index !== undefined) {
		const block = lastOpenBlock(state, index, "thinking");
		if (block?.kind === "thinking") block.text += asString(value.delta) ?? "";
		return;
	}
	if (type === "toolcall_start" && index !== undefined) {
		state.open.set(index, state.blocks.length);
		pushBlock(state, { kind: "toolCall", id: asString(value.id), name: asString(value.toolName) ?? "tool", input: "" });
		return;
	}
	if (type === "toolcall_delta" && index !== undefined) {
		const block = lastOpenBlock(state, index, "toolCall");
		if (block?.kind === "toolCall") appendInput(block, asString(value.delta));
		return;
	}
	if (type === "done") {
		state.stopReason = asString(value.reason) ?? "done";
		state.finished = true;
		return;
	}
	if (type === "error") {
		state.stopReason = `error: ${asString(asRecord(value.error)?.errorMessage) ?? asString(value.reason) ?? "error"}`;
		state.finished = true;
	}
}

export type { StreamEventView };
