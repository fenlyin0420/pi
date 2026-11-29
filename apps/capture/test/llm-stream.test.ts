import assert from "node:assert/strict";
import { test } from "node:test";
import { parseResponseStream } from "../src/web/llm/stream.ts";

function chunks(...texts: string[]): { t: number; text: string }[] {
	return texts.map((text, index) => ({ t: index * 10, text }));
}

test("aggregates chat completion deltas into text and tool calls", () => {
	const view = parseResponseStream(
		chunks(
			'data: {"model":"fake","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello"},"finish_reason":null}]}\n\n',
			'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read","arguments":"{\\"pa"}}]}}]}\n\n',
			'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"a\\"}"}}]}}]}\n\n',
			'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
			"data: [DONE]\n\n",
		),
	);

	assert.equal(view?.dialect, "openai-chat");
	assert.equal(view?.model, "fake");
	assert.deepEqual(
		view?.blocks.map((block) => block.kind),
		["text", "toolCall"],
	);
	const text = view?.blocks[0];
	assert.equal(text?.kind === "text" ? text.text : undefined, "Hello");
	const call = view?.blocks[1];
	assert.equal(call?.kind === "toolCall" ? call.name : undefined, "read");
	assert.equal(call?.kind === "toolCall" ? call.input : undefined, '{"path":"a"}');
	assert.equal(view?.stopReason, "tool_calls");
	assert.deepEqual(view?.usage, [
		{ name: "input", value: "10" },
		{ name: "output", value: "5" },
	]);
	assert.equal(view?.finished, true);
	assert.equal(view?.events.length, 5);
});

test("aggregates Anthropic thinking, text, and tool_use blocks", () => {
	const view = parseResponseStream(
		chunks(
			'event: message_start\ndata: {"type":"message_start","message":{"model":"claude","usage":{"input_tokens":12,"output_tokens":1,"cache_read_input_tokens":7}}}\n\n',
			'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
			'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"pondering"}}\n\n',
			'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
			'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hi there"}}\n\n',
			'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_1","name":"read","input":{}}}\n\n',
			'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.txt\\"}"}}\n\n',
			'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
			'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":20}}\n\n',
			'event: message_stop\ndata: {"type":"message_stop"}\n\n',
		),
	);

	assert.equal(view?.dialect, "anthropic");
	assert.equal(view?.model, "claude");
	assert.deepEqual(
		view?.blocks.map((block) => block.kind),
		["thinking", "text", "toolCall"],
	);
	const thinking = view?.blocks[0];
	assert.equal(thinking?.kind === "thinking" ? thinking.text : undefined, "pondering");
	const call = view?.blocks[2];
	assert.equal(call?.kind === "toolCall" ? call.name : undefined, "read");
	assert.equal(call?.kind === "toolCall" ? call.input : undefined, '{"path":"a.txt"}');
	assert.equal(view?.stopReason, "tool_use");
	assert.deepEqual(
		view?.usage.map((usage) => `${usage.name}=${usage.value}`),
		["input=12", "output=20", "cache read=7"],
	);
	assert.equal(view?.finished, true);
});

test("aggregates Gemini parts and usage metadata", () => {
	const view = parseResponseStream(
		chunks(
			'data: {"candidates":[{"content":{"parts":[{"text":"think","thought":true}]}}]}\n\n',
			'data: {"candidates":[{"content":{"parts":[{"text":"Hello"},{"functionCall":{"name":"read","args":{"path":"a"}}}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":9,"candidatesTokenCount":3},"modelVersion":"gemini-3"}\n\n',
		),
	);

	assert.equal(view?.dialect, "google");
	assert.equal(view?.model, "gemini-3");
	assert.deepEqual(
		view?.blocks.map((block) => block.kind),
		["thinking", "text", "toolCall"],
	);
	assert.equal(view?.stopReason, "STOP");
	assert.deepEqual(
		view?.usage.map((usage) => `${usage.name}=${usage.value}`),
		["input=9", "output=3"],
	);
});

test("aggregates Responses API events", () => {
	const view = parseResponseStream(
		chunks(
			'data: {"type":"response.output_text.delta","delta":"Hello"}\n\n',
			'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc_1","call_id":"c1","name":"read","arguments":""},"output_index":0}\n\n',
			'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"{\\"path\\":\\"a\\"}"}\n\n',
			'data: {"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":8,"output_tokens":4}}}\n\n',
		),
	);

	assert.equal(view?.dialect, "openai-responses");
	assert.deepEqual(
		view?.blocks.map((block) => block.kind),
		["text", "toolCall"],
	);
	const call = view?.blocks[1];
	assert.equal(call?.kind === "toolCall" ? call.input : undefined, '{"path":"a"}');
	assert.equal(view?.stopReason, "completed");
	assert.deepEqual(
		view?.usage.map((usage) => `${usage.name}=${usage.value}`),
		["input=8", "output=4"],
	);
});

test("aggregates pi-messages events", () => {
	const view = parseResponseStream(
		chunks(
			'data: {"type":"text_start","contentIndex":0}\n\n',
			'data: {"type":"text_delta","contentIndex":0,"delta":"Hi"}\n\n',
			'data: {"type":"toolcall_start","contentIndex":1,"id":"t1","toolName":"read"}\n\n',
			'data: {"type":"toolcall_delta","contentIndex":1,"delta":"{}"}\n\n',
			'data: {"type":"done","reason":"stop"}\n\n',
		),
	);

	assert.equal(view?.dialect, "pi-messages");
	assert.deepEqual(
		view?.blocks.map((block) => block.kind),
		["text", "toolCall"],
	);
	assert.equal(view?.stopReason, "stop");
	assert.equal(view?.finished, true);
});

test("returns undefined when no event is recognized", () => {
	assert.equal(parseResponseStream(chunks("plain text\n\n")), undefined);
	assert.equal(parseResponseStream([]), undefined);
});
