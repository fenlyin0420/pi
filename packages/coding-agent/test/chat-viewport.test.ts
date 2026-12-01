import { Container, Text } from "@earendil-works/pi-tui";
import { describe, expect, test } from "vitest";
import { createChatViewport } from "../src/modes/interactive/chat-viewport.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("chat viewport", () => {
	test("defaults the transcript scrollbar to auto and accepts overrides", () => {
		const automatic = createChatViewport({
			document: new Container(),
			pendingMessages: new Container(),
			status: new Container(),
			editor: new Container(),
			footer: new Container(),
		});
		const hidden = createChatViewport({
			document: new Container(),
			pendingMessages: new Container(),
			status: new Container(),
			editor: new Container(),
			footer: new Container(),
			scrollbar: "hidden",
		});

		expect(automatic.transcript.scrollbar).toBe("auto");
		expect(hidden.transcript.scrollbar).toBe("hidden");
	});

	test("keeps the background task panel between the status line and the editor", () => {
		initTheme("dark");
		const viewport = createChatViewport({
			document: new Container(),
			pendingMessages: new Container(),
			status: new Text("status-line", 0, 0),
			tasks: new Text("task-line", 0, 0),
			editor: new Text("editor-line", 0, 0),
			footer: new Text("footer-line", 0, 0),
		});

		const lines = viewport.root.render(40).map((line) => stripAnsi(line).trim());
		const status = lines.indexOf("status-line");
		const tasks = lines.indexOf("task-line");
		const editor = lines.indexOf("editor-line");
		expect(status).toBeGreaterThanOrEqual(0);
		expect(tasks).toBeGreaterThan(status);
		expect(editor).toBeGreaterThan(tasks);
	});
});
