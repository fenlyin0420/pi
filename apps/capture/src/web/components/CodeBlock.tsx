/** Highlighted code block for JSON payloads and fenced code in assistant text. */

import { useMemo } from "react";
import { highlightCode, highlightJson } from "../highlight.ts";

export function CodeBlock({ code, language }: { code: string; language?: string }) {
	const html = useMemo(
		() => (language === "json" ? highlightJson(code) : highlightCode(code, language ?? "")),
		[code, language],
	);
	return (
		<div className="code-block">
			{language !== undefined && <span className="code-lang">{language}</span>}
			<pre>
				<code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
			</pre>
		</div>
	);
}
