import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRequestPayload } from "../src/web/llm/request.ts";

test("parses chat completions into system, messages, tools, and params", () => {
	const view = parseRequestPayload(
		JSON.stringify({
			model: "fake",
			messages: [
				{ role: "system", content: "You are a coding assistant." },
				{ role: "user", content: [{ type: "text", text: "say hi" }] },
			],
			stream: true,
			stream_options: { include_usage: true },
			store: false,
			max_completion_tokens: 8192,
			temperature: 0.2,
			tools: [
				{
					type: "function",
					function: {
						name: "read",
						description: "Read a file.",
						parameters: { type: "object", properties: { path: { type: "string" } } },
					},
				},
			],
		}),
	);

	assert.equal(view?.dialect, "openai-chat");
	assert.equal(view?.model, "fake");
	assert.equal(view?.system[0]?.kind === "text" ? view.system[0].text : undefined, "You are a coding assistant.");
	assert.equal(view?.messages.length, 1);
	assert.equal(view?.messages[0]?.role, "user");
	assert.equal(view?.tools[0]?.name, "read");
	assert.match(view?.tools[0]?.schema ?? "", /"path"/);
	assert.deepEqual(
		view?.params.map((param) => param.name),
		["stream", "stream_options", "store", "max_completion_tokens", "temperature"],
	);
	assert.equal(view?.extra.length, 0);
});

test("parses Anthropic blocks and resolves tool result names", () => {
	const view = parseRequestPayload(
		JSON.stringify({
			model: "claude",
			system: [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }],
			messages: [
				{ role: "user", content: [{ type: "text", text: "hi" }] },
				{
					role: "assistant",
					content: [
						{ type: "thinking", thinking: "hmm" },
						{ type: "text", text: "hello" },
						{ type: "tool_use", id: "toolu_1", name: "read", input: { path: "a" } },
					],
				},
				{
					role: "user",
					content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "file body" }] }],
				},
			],
			tools: [{ name: "read", description: "Read", input_schema: { type: "object" } }],
			thinking: { type: "enabled", budget_tokens: 4096 },
			stream: true,
		}),
	);

	assert.equal(view?.dialect, "anthropic");
	assert.equal(view?.system[0]?.kind === "text" ? view.system[0].text : undefined, "sys");
	const assistant = view?.messages[1];
	assert.equal(assistant?.role, "assistant");
	assert.deepEqual(
		assistant?.blocks.map((block) => block.kind),
		["thinking", "text", "toolCall"],
	);
	const result = view?.messages[2]?.blocks[0];
	assert.equal(result?.kind, "toolResult");
	assert.equal(result?.kind === "toolResult" ? result.name : undefined, "read");
	assert.equal(result?.kind === "toolResult" ? result.text : undefined, "file body");
	assert.equal(view?.tools[0]?.name, "read");
	assert.ok(view?.params.some((param) => param.name === "thinking"));
});

test("parses Gemini contents, model role, and function declarations", () => {
	const view = parseRequestPayload(
		JSON.stringify({
			model: "gemini",
			systemInstruction: { parts: [{ text: "sys" }] },
			contents: [
				{ role: "user", parts: [{ text: "hi" }] },
				{ role: "model", parts: [{ text: "hello" }, { functionCall: { name: "read", args: { path: "a" } } }] },
			],
			tools: [
				{
					functionDeclarations: [
						{ name: "read", description: "R", parametersJsonSchema: { type: "object" } },
					],
				},
			],
			generationConfig: { temperature: 0.1 },
		}),
	);

	assert.equal(view?.dialect, "google");
	assert.equal(view?.system[0]?.kind === "text" ? view.system[0].text : undefined, "sys");
	assert.equal(view?.messages[1]?.role, "assistant");
	assert.equal(view?.messages[1]?.blocks[1]?.kind, "toolCall");
	assert.equal(view?.tools[0]?.name, "read");
	assert.ok(view?.params.some((param) => param.name === "generationConfig"));
});

test("parses responses input items and function calls", () => {
	const view = parseRequestPayload(
		JSON.stringify({
			model: "gpt",
			instructions: "sys",
			input: [
				{ role: "user", content: [{ type: "input_text", text: "hi" }] },
				{ type: "function_call", name: "read", arguments: '{"path":"a"}', call_id: "c1" },
				{ type: "function_call_output", call_id: "c1", output: "file body" },
			],
			tools: [{ type: "function", name: "read", description: "R", parameters: {} }],
			max_output_tokens: 1000,
		}),
	);

	assert.equal(view?.dialect, "openai-responses");
	assert.equal(view?.system[0]?.kind === "text" ? view.system[0].text : undefined, "sys");
	assert.equal(view?.messages[0]?.blocks[0]?.kind, "text");
	assert.equal(view?.messages[1]?.blocks[0]?.kind, "toolCall");
	assert.equal(view?.messages[2]?.blocks[0]?.kind, "toolResult");
	assert.equal(view?.tools[0]?.name, "read");
});

test("parses pi-messages context and options", () => {
	const view = parseRequestPayload(
		JSON.stringify({
			model: "pi",
			context: {
				systemPrompt: "sys",
				messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
				tools: [{ name: "read" }],
			},
			options: { temperature: 0.3, maxTokens: 100 },
		}),
	);

	assert.equal(view?.dialect, "pi-messages");
	assert.equal(view?.system[0]?.kind === "text" ? view.system[0].text : undefined, "sys");
	assert.ok(view?.params.some((param) => param.name === "options.temperature" && param.value === "0.3"));
	assert.ok(view?.params.some((param) => param.name === "options.maxTokens"));
	assert.equal(view?.tools[0]?.name, "read");
});

test("returns undefined for bodies that are not JSON objects", () => {
	assert.equal(parseRequestPayload("not json"), undefined);
	assert.equal(parseRequestPayload("[]"), undefined);
});
