/** Rendered shapes for LLM requests and streaming responses, shared by the request and stream parsers. */

export type RequestDialect = "openai-chat" | "openai-responses" | "anthropic" | "google" | "pi-messages" | "unknown";

export type ContentBlockView =
	| { kind: "text"; text: string }
	| { kind: "thinking"; text: string; redacted?: true }
	| { kind: "image"; mimeType: string; bytes: number; dataUrl?: string }
	| { kind: "toolCall"; id?: string; name: string; input: string }
	| { kind: "toolResult"; name?: string; text: string; isError?: boolean };

export interface MessageView {
	role: string;
	blocks: ContentBlockView[];
}

export interface ToolView {
	name: string;
	description?: string;
	schema?: string;
}

export interface ParamView {
	name: string;
	value: string;
}

export interface RequestView {
	dialect: RequestDialect;
	model?: string;
	system: ContentBlockView[];
	messages: MessageView[];
	tools: ToolView[];
	/** Sampling and protocol switches: stream, max tokens, temperature, thinking, betas, cache keys. */
	params: ParamView[];
	/** Top-level fields the renderer does not understand, kept so nothing disappears. */
	extra: ParamView[];
}

export interface StreamEventView {
	/** Milliseconds from the start of the exchange. */
	t: number;
	label: string;
	detail?: string;
}

export interface ResponseView {
	dialect: RequestDialect;
	model?: string;
	blocks: ContentBlockView[];
	stopReason?: string;
	usage: ParamView[];
	events: StreamEventView[];
	finished: boolean;
}
