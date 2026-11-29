// highlight.js 10.7.3 ships types for the full bundle only; the core build and per-language files are untyped.

declare module "highlight.js/lib/core.js" {
	export interface Highlighter {
		highlight(code: string, options: { language: string; ignoreIllegals?: boolean }): { value: string };
		registerLanguage(name: string, language: unknown): void;
		getLanguage(name: string): unknown;
	}
	const hljs: Highlighter;
	export default hljs;
}

declare module "highlight.js/lib/languages/*.js" {
	const language: unknown;
	export default language;
}
