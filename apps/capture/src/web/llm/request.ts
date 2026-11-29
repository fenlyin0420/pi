/** Turns a captured request body into the rendered shape: system prompt, messages, tools, parameters. */

import { asArray, asRecord, asString, imageBytes, imageDataUrl, prettyJson, summarize } from "./guards.ts";
import type { ContentBlockView, MessageView, ParamView, RequestDialect, RequestView, ToolView } from "./types.ts";

/** Fields that carry structure rather than sampling options. */
const STRUCTURE_KEYS = new Set([
	"model",
	"messages",
	"contents",
	"input",
	"instructions",
	"tools",
	"system",
	"systemInstruction",
	"context",
	"options",
]);

const SAMPLING_KEYS = new Set([
	"stream",
	"stream_options",
	"store",
	"max_tokens",
	"max_completion_tokens",
	"max_output_tokens",
	"maxTokens",
	"temperature",
	"top_p",
	"top_k",
	"stop",
	"tool_choice",
	"toolChoice",
	"thinking",
	"output_config",
	"betas",
	"fallbacks",
	"reasoning",
	"reasoning_effort",
	"include",
	"prompt_cache_key",
	"prompt_cache_retention",
	"prompt_cache_options",
	"cacheRetention",
	"service_tier",
	"generationConfig",
	"safetySettings",
	"parallel_tool_calls",
	"response_format",
	"seed",
	"presence_penalty",
	"frequency_penalty",
	"n",
	"user",
	"metadata",
	"sessionId",
]);

export function parseRequestPayload(text: string): RequestView | undefined {
	const body = parseJsonObject(text);
	if (!body) return undefined;
	const dialect = detectDialect(body);
	// pi-messages wraps the prompt in `context` and the sampling options in `options`.
	const context = dialect === "pi-messages" ? (asRecord(body.context) ?? {}) : body;
	const system: ContentBlockView[] = [];
	readSystemFields(body, dialect, system);
	const messages = readMessages(context, dialect, system);
	const { params, extra } = readParams(body, dialect);
	const view: RequestView = {
		dialect,
		model: asString(body.model),
		system,
		messages,
		tools: readTools(context, dialect),
		params,
		extra,
	};
	if (system.length === 0 && messages.length === 0 && view.tools.length === 0 && params.length === 0) return undefined;
	return view;
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
	const trimmed = text.trim();
	if (!trimmed.startsWith("{")) return undefined;
	try {
		return asRecord(JSON.parse(trimmed));
	} catch {
		return undefined;
	}
}

function detectDialect(body: Record<string, unknown>): RequestDialect {
	if (body.contents !== undefined || body.systemInstruction !== undefined) return "google";
	if (body.input !== undefined || body.instructions !== undefined) return "openai-responses";
	if (body.context !== undefined && body.options !== undefined) return "pi-messages";
	if (Array.isArray(body.messages)) {
		const hasAnthropicTools = asArray(body.tools).some((tool) => asRecord(tool)?.input_schema !== undefined);
		if (hasAnthropicTools || body.system !== undefined) return "anthropic";
		return "openai-chat";
	}
	return "unknown";
}

/** System blocks come from the dedicated field, except for chat completions where they are messages. */
function readSystemFields(body: Record<string, unknown>, dialect: RequestDialect, system: ContentBlockView[]): void {
	if (dialect === "anthropic") {
		system.push(...readBlocks(body.system, new Map()));
		return;
	}
	if (dialect === "openai-responses") {
		const instructions = asString(body.instructions);
		if (instructions !== undefined) system.push({ kind: "text", text: instructions });
		return;
	}
	if (dialect === "google") {
		const instruction = asRecord(body.systemInstruction);
		system.push(...readBlocks(instruction?.parts ?? body.systemInstruction, new Map()));
		return;
	}
	if (dialect === "pi-messages") {
		const prompt = asString(asRecord(body.context)?.systemPrompt);
		if (prompt !== undefined) system.push({ kind: "text", text: prompt });
	}
}

/** Chat messages carry the system prompt as their first entries. */
function readMessages(
	container: Record<string, unknown>,
	dialect: RequestDialect,
	system: ContentBlockView[],
): MessageView[] {
	const rawMessages =
		dialect === "google"
			? asArray(container.contents)
			: dialect === "openai-responses"
				? asArray(container.input)
				: asArray(container.messages);
	const toolNames = collectToolNames(rawMessages);
	const messages: MessageView[] = [];
	for (const raw of rawMessages) {
		if (typeof raw === "string") {
			messages.push({ role: "user", blocks: [{ kind: "text", text: raw }] });
			continue;
		}
		const item = asRecord(raw);
		if (!item) continue;
		const role = readRole(item, dialect);
		const blocks = readBlocks(item.content ?? item.parts, toolNames);
		for (const block of readToolCalls(item.tool_calls ?? item.toolCalls, dialect, toolNames)) blocks.push(block);
		if (item.type === "function_call") {
			blocks.push({
				kind: "toolCall",
				name: asString(item.name) ?? "function",
				id: asString(item.call_id),
				input: asString(item.arguments) ?? prettyJson(item.arguments),
			});
		} else if (item.type === "function_call_output") {
			blocks.push({ kind: "toolResult", text: summarizeOutput(item.output), name: toolNames.get(asString(item.call_id) ?? "") });
		}
		if (role === "system") {
			system.push(...blocks);
			continue;
		}
		if (blocks.length === 0 && role === "assistant") {
			messages.push({ role, blocks: [{ kind: "text", text: "(empty)" }] });
			continue;
		}
		messages.push({ role, blocks });
	}
	return messages;
}

function readRole(item: Record<string, unknown>, dialect: RequestDialect): string {
	const role = asString(item.role);
	if (role !== undefined) {
		if (dialect === "google") return role === "model" ? "assistant" : role;
		return role;
	}
	if (item.type === "function_call" || item.type === "function_call_output") return "assistant";
	return "user";
}

/** Content blocks in every dialect's shape: strings, chat parts, Anthropic blocks, Gemini parts. */
function readBlocks(content: unknown, toolNames: ReadonlyMap<string, string>): ContentBlockView[] {
	if (typeof content === "string") return content.length === 0 ? [] : [{ kind: "text", text: content }];
	const blocks: ContentBlockView[] = [];
	for (const raw of asArray(content)) {
		if (typeof raw === "string") {
			blocks.push({ kind: "text", text: raw });
			continue;
		}
		const item = asRecord(raw);
		if (!item) continue;
		const type = asString(item.type);
		const text = asString(item.text);
		const functionCall = asRecord(item.functionCall);
		if (functionCall) {
			blocks.push({
				kind: "toolCall",
				name: asString(functionCall.name) ?? "function",
				input: prettyJson(functionCall.args),
			});
			continue;
		}
		const functionResponse = asRecord(item.functionResponse);
		if (functionResponse) {
			blocks.push({
				kind: "toolResult",
				name: asString(functionResponse.name),
				text: summarizeOutput(functionResponse.response),
			});
			continue;
		}
		const inlineData = asRecord(item.inlineData);
		if (inlineData) {
			const image = readImage({ mimeType: inlineData.mimeType, data: inlineData.data }, "inlineData");
			if (image) blocks.push(image);
			continue;
		}
		if (text !== undefined && type !== "thinking") {
			blocks.push({ kind: item.thought === true ? "thinking" : "text", text });
			continue;
		}
		if (type === "thinking" || type === "reasoning") {
			blocks.push({ kind: "thinking", text: asString(item.thinking) ?? asString(item.text) ?? "" });
			continue;
		}
		if (type === "redacted_thinking") {
			blocks.push({ kind: "thinking", text: "[reasoning redacted]", redacted: true });
			continue;
		}
		if (type === "tool_use" || type === "toolCall") {
			blocks.push({
				kind: "toolCall",
				name: asString(item.name) ?? "tool",
				id: asString(item.id),
				input: prettyJson(item.input ?? item.arguments),
			});
			continue;
		}
		if (type === "tool_result" || type === "toolResult") {
			const id = asString(item.tool_use_id) ?? asString(item.toolCallId);
			blocks.push({
				kind: "toolResult",
				name: asString(item.toolName) ?? (id === undefined ? undefined : toolNames.get(id)),
				text: summarizeOutput(item.content ?? item.text),
				isError: item.is_error === true || item.isError === true,
			});
			continue;
		}
		if (type === "functionCall") {
			blocks.push({ kind: "toolCall", name: asString(item.name) ?? "function", input: prettyJson(item.args) });
			continue;
		}
		if (type === "functionResponse") {
			blocks.push({ kind: "toolResult", name: asString(item.name), text: summarizeOutput(item.response) });
			continue;
		}
		const image = readImage(item, type);
		if (image) {
			blocks.push(image);
			continue;
		}
		blocks.push({ kind: "text", text: prettyJson(item) });
	}
	return blocks;
}

function readImage(item: Record<string, unknown>, type: string | undefined): ContentBlockView | undefined {
	if (type === "image") {
		const source = asRecord(item.source);
		const mimeType = asString(source?.media_type) ?? asString(item.mimeType) ?? "image/unknown";
		const data = asString(source?.data) ?? asString(item.data);
		if (data === undefined) return { kind: "image", mimeType, bytes: 0 };
		return { kind: "image", mimeType, bytes: imageBytes(data), dataUrl: imageDataUrl(mimeType, data) };
	}
	if (type === "inlineData") {
		const mimeType = asString(item.mimeType) ?? "image/unknown";
		const data = asString(item.data) ?? "";
		return { kind: "image", mimeType, bytes: imageBytes(data), dataUrl: imageDataUrl(mimeType, data) };
	}
	if (type === "image_url" || type === "input_image") {
		const url = asString(asRecord(item.image_url)?.url) ?? asString(item.image_url) ?? asString(item.url) ?? "";
		const [header, payload] = url.split(",");
		const mimeType = header?.startsWith("data:") ? (header.slice(5).split(";")[0] ?? "image/unknown") : "image/url";
		if (!payload) return { kind: "image", mimeType, bytes: 0 };
		return { kind: "image", mimeType, bytes: imageBytes(payload), dataUrl: imageDataUrl(mimeType, payload) };
	}
	return undefined;
}

function readToolCalls(
	value: unknown,
	dialect: RequestDialect,
	toolNames: Map<string, string>,
): ContentBlockView[] {
	const blocks: ContentBlockView[] = [];
	for (const raw of asArray(value)) {
		const item = asRecord(raw);
		if (!item) continue;
		const fn = asRecord(item.function);
		if (dialect === "google" || item.args !== undefined || item.argsJson !== undefined) {
			const name = asString(item.name) ?? "function";
			const id = asString(item.id);
			if (id) toolNames.set(id, name);
			blocks.push({ kind: "toolCall", name, id, input: prettyJson(item.args ?? item.argsJson) });
			continue;
		}
		const name = asString(fn?.name) ?? asString(item.name) ?? "function";
		const id = asString(item.id);
		if (id) toolNames.set(id, name);
		blocks.push({
			kind: "toolCall",
			name,
			id,
			input: asString(fn?.arguments) ?? prettyJson(fn?.arguments ?? item.arguments),
		});
	}
	return blocks;
}

function collectToolNames(rawMessages: readonly unknown[]): Map<string, string> {
	const names = new Map<string, string>();
	for (const raw of rawMessages) {
		const item = asRecord(raw);
		if (!item) continue;
		for (const call of [...asArray(item.tool_calls), ...asArray(item.toolCalls)]) {
			const record = asRecord(call);
			const id = asString(record?.id);
			const name = asString(asRecord(record?.function)?.name) ?? asString(record?.name);
			if (id && name) names.set(id, name);
		}
		for (const block of asArray(item.content)) {
			const record = asRecord(block);
			const type = asString(record?.type);
			const id = asString(record?.id);
			const name = asString(record?.name);
			if (id && name && (type === "tool_use" || type === "toolCall")) names.set(id, name);
		}
		const id = asString(item.call_id);
		const name = asString(item.name);
		if (id && name) names.set(id, name);
	}
	return names;
}

function readTools(container: Record<string, unknown>, dialect: RequestDialect): ToolView[] {
	const tools: ToolView[] = [];
	for (const raw of asArray(container.tools)) {
		const item = asRecord(raw);
		if (!item) continue;
		for (const declaration of asArray(item.functionDeclarations)) {
			const fn = asRecord(declaration);
			if (!fn) continue;
			tools.push({
				name: asString(fn.name) ?? "tool",
				description: asString(fn.description),
				schema: fn.parametersJsonSchema === undefined && fn.parameters === undefined
					? undefined
					: prettyJson(fn.parametersJsonSchema ?? fn.parameters),
			});
		}
		const fn = asRecord(item.function) ?? item;
		const name = asString(fn.name) ?? asString(item.name);
		if (name === undefined) continue;
		const schema = fn.input_schema ?? fn.parameters;
		tools.push({
			name,
			description: asString(fn.description),
			schema: schema === undefined ? undefined : prettyJson(schema),
		});
	}
	if (dialect === "unknown" && tools.length === 0) return [];
	return tools;
}

function readParams(
	body: Record<string, unknown>,
	dialect: RequestDialect,
): { params: ParamView[]; extra: ParamView[] } {
	const params: ParamView[] = [];
	const extra: ParamView[] = [];
	const options = asRecord(body.options);
	for (const [name, value] of Object.entries(body)) {
		if (STRUCTURE_KEYS.has(name)) continue;
		const target = SAMPLING_KEYS.has(name) ? params : extra;
		target.push({ name, value: summarize(value) });
	}
	if (dialect === "pi-messages" && options) {
		for (const [name, value] of Object.entries(options)) {
			if (value === undefined) continue;
			params.push({ name: `options.${name}`, value: summarize(value) });
		}
	}
	return { params, extra };
}

/** Tool results arrive as strings, content blocks, or provider objects; all of them end up as text. */
function summarizeOutput(value: unknown): string {
	if (typeof value === "string") return value;
	if (Array.isArray(value)) {
		const texts = value.map((item) => asString(asRecord(item)?.text) ?? asString(item)).filter((text) => text !== undefined);
		if (texts.length > 0) return texts.join("\n");
	}
	return prettyJson(value);
}
