import type { TUI } from "@earendil-works/pi-tui";
import { setKeybindings } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { BackgroundTask } from "../src/core/background/index.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { BackgroundIndicator } from "../src/modes/interactive/components/background-indicator.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

function task(overrides: Partial<BackgroundTask> = {}): BackgroundTask {
	return {
		id: "b1",
		toolCallId: "call-1",
		toolName: "bash",
		params: { command: "bun test --watch" },
		startedAt: Date.now() - 84_000,
		settledAt: undefined,
		outputBytes: 12_400,
		lastOutputAt: Date.now() - 3000,
		suspended: true,
		killedBy: undefined,
		pid: undefined,
		hardDeadlineAt: undefined,
		result: undefined,
		...overrides,
	};
}

function createUi(): TUI {
	return { requestRender: vi.fn(), terminal: { rows: 40 } } as unknown as TUI;
}

beforeAll(() => {
	initTheme("dark");
	setKeybindings(new KeybindingsManager());
});

describe("BackgroundIndicator", () => {
	test("counts the running tasks on one line with the oldest elapsed time", () => {
		const indicator = new BackgroundIndicator({ ui: createUi(), onOpen: () => {} });
		indicator.setTasks([task(), task({ id: "b2" }), task({ id: "b3" })]);

		const lines = indicator.render(100).map(stripAnsi);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("3 background tasks");
		expect(lines[0]).toContain("1m24s");
		// The key that opens the list is on the line, so the line explains itself.
		expect(lines[0]).toContain("alt+j");
		indicator.dispose();
	});

	test("says one task in the singular", () => {
		const indicator = new BackgroundIndicator({ ui: createUi(), onOpen: () => {} });
		indicator.setTasks([task()]);

		const line = stripAnsi(indicator.render(100)[0] ?? "");
		expect(line).toContain("1 background task");
		expect(line).not.toContain("tasks");
		indicator.dispose();
	});

	test("keeps the line within the terminal width", () => {
		const indicator = new BackgroundIndicator({ ui: createUi(), onOpen: () => {} });
		indicator.setTasks([task()]);

		for (const width of [8, 20, 40]) {
			for (const line of indicator.render(width)) {
				expect(stripAnsi(line).length).toBeLessThanOrEqual(width);
			}
		}
		indicator.dispose();
	});

	test("opens the list when the line is clicked", () => {
		const onOpen = vi.fn();
		const indicator = new BackgroundIndicator({ ui: createUi(), onOpen });
		indicator.setTasks([task()]);

		const event = { type: "click" as const, button: "left" as const, y: 0, x: 3, screenX: 3, screenY: 0 };
		expect(
			indicator.handleMouse({ ...event, width: 80, height: 1, shift: false, alt: false, ctrl: false })?.handled,
		).toBe(true);
		expect(onOpen).toHaveBeenCalledTimes(1);
		indicator.dispose();
	});

	test("draws nothing once no task is running", () => {
		const ui = createUi();
		const indicator = new BackgroundIndicator({ ui, onOpen: () => {} });
		indicator.setTasks([task()]);
		expect(indicator.render(80)).toHaveLength(1);

		indicator.setTasks([]);
		expect(indicator.render(80)).toEqual([]);
		expect(ui.requestRender).toHaveBeenCalled();
		indicator.dispose();
	});
});
