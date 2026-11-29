/** Syntax highlighting for JSON bodies and the code fences pi returns, on top of highlight.js core. */

import hljs from "highlight.js/lib/core.js";
import bash from "highlight.js/lib/languages/bash.js";
import css from "highlight.js/lib/languages/css.js";
import javascript from "highlight.js/lib/languages/javascript.js";
import json from "highlight.js/lib/languages/json.js";
import markdown from "highlight.js/lib/languages/markdown.js";
import python from "highlight.js/lib/languages/python.js";
import typescript from "highlight.js/lib/languages/typescript.js";
import xml from "highlight.js/lib/languages/xml.js";

const LANGUAGES: Record<string, unknown> = { bash, css, javascript, json, markdown, python, typescript, xml };
for (const [name, language] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, language);

/** Fence tags used in tool output and assistant replies. */
const ALIASES: Record<string, string> = {
	js: "javascript",
	jsx: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	ts: "typescript",
	tsx: "typescript",
	sh: "bash",
	shell: "bash",
	zsh: "bash",
	console: "bash",
	py: "python",
	html: "xml",
	svg: "xml",
	vue: "xml",
	md: "markdown",
	jsonc: "json",
	stdout: "bash",
};

/** Returns escaped HTML for `code`; unknown languages fall back to plain escaped text. */
export function highlightCode(code: string, language: string): string {
	const name = ALIASES[language.toLowerCase()] ?? language.toLowerCase();
	if (name.length === 0 || hljs.getLanguage(name) === undefined) return escapeHtml(code);
	return hljs.highlight(code, { language: name }).value;
}

export function highlightJson(code: string): string {
	return hljs.highlight(code, { language: "json" }).value;
}

/** Whether a body should be treated as JSON for highlighting. */
export function looksLikeJson(text: string): boolean {
	const trimmed = text.trim();
	if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false;
	try {
		JSON.parse(trimmed);
		return true;
	} catch {
		return false;
	}
}

export function escapeHtml(text: string): string {
	return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
