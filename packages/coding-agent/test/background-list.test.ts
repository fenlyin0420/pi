import { setKeybindings, type TUI } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { BackgroundTask } from "../src/core/background/index.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { BackgroundList } from "../src/modes/interactive/components/background-list.ts";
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

function createUi(rows = 24): TUI {
	return { requestRender: vi.fn(), terminal: { rows } } as unknown as TUI;
}

function createList(options: {
	tasks?: readonly BackgroundTask[] | (() => readonly BackgroundTask[]);
	ui?: TUI;
	onOpen?: (taskId: string) => void;
	onClose?: () => void;
}) {
	const tasks = options.tasks ?? [task(), task({ id: "b2", params: { command: "sleep 30" } })];
	return new BackgroundList({
		ui: options.ui ?? createUi(),
		tasks: typeof tasks === "function" ? tasks : () => tasks,
		onOpen: options.onOpen ?? (() => {}),
		onClose: options.onClose ?? (() => {}),
	});
}

function rendered(list: BackgroundList, width = 80): string {
	return stripAnsi(list.render(width).join("\n"));
}

function mouseEvent(y: number) {
	return { type: "click" as const, button: "left" as const, y, x: 3, screenX: 3, screenY: y };
}

beforeAll(() => {
	initTheme("dark");
	setKeybindings(new KeybindingsManager());
});

describe("BackgroundList", () => {
	test("lists the running tasks, the selected one marked", () => {
		const list = createList({});

		const lines = list.render(80).map(stripAnsi);
		expect(lines[0]).toBe("─".repeat(80));
		expect(lines[1]).toContain("Background tasks · 2 running");
		expect(lines[2]).toContain("→");
		expect(lines[2]).toContain("b1");
		expect(lines[2]).toContain("bash");
		expect(lines[2]).toContain("command=bun test --watch");
		expect(lines[2]).toContain("1m24s");
		expect(lines[2]).toContain("12.1KB");
		expect(lines[3]).toContain("b2");
		expect(lines[3]).not.toContain("→");
		// The keys that act on the list are on screen, and nothing else is drawn: output is the page's job.
		expect(lines.at(-1)).toContain("open");
		expect(lines.at(-1)).toContain("close");
		expect(lines).toHaveLength(2 + 2 + 2);
		list.dispose();
	});

	test("moves the selection with the arrow keys", () => {
		const list = createList({});

		list.handleInput("\x1b[B");
		const lines = list.render(80).map(stripAnsi);
		expect(lines[2]).not.toContain("→");
		expect(lines[3]).toContain("→");
		list.dispose();
	});

	test("opens the selected task on enter", () => {
		const onOpen = vi.fn<(taskId: string) => void>();
		const list = createList({ onOpen });

		list.handleInput("\r");
		expect(onOpen).toHaveBeenCalledWith("b1");

		list.handleInput("\x1b[B");
		list.handleInput("\r");
		expect(onOpen).toHaveBeenLastCalledWith("b2");
		list.dispose();
	});

	test("closes on cancel", () => {
		const onClose = vi.fn();
		const list = createList({ onClose });

		list.handleInput("\x1b");
		expect(onClose).toHaveBeenCalledTimes(1);
		list.dispose();
	});

	test("opens the task whose row was clicked", () => {
		const onOpen = vi.fn<(taskId: string) => void>();
		const list = createList({ onOpen });
		list.render(80);

		// The first row follows the top rule and the title.
		expect(
			list.handleMouse({ ...mouseEvent(3), width: 80, height: 6, shift: false, alt: false, ctrl: false })?.handled,
		).toBe(true);
		expect(onOpen).toHaveBeenCalledWith("b2");

		// A click on the title belongs to no task.
		onOpen.mockClear();
		expect(
			list.handleMouse({ ...mouseEvent(1), width: 80, height: 6, shift: false, alt: false, ctrl: false }),
		).toBeUndefined();
		expect(onOpen).not.toHaveBeenCalled();
		list.dispose();
	});

	test("closes itself once no task is left to show", async () => {
		const onClose = vi.fn();
		let calls = 0;
		// The constructor reads the running task once; the tick that follows finds it settled.
		const tasks = () => (calls++ === 0 ? [task()] : []);
		const list = createList({ tasks, onClose });

		await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1), { timeout: 3000 });
		list.dispose();
	});

	test("numbers the selected row when more tasks run than the list shows", () => {
		const many = Array.from({ length: 12 }, (_, index) => task({ id: `b${index + 1}` }));
		const list = createList({ tasks: many, ui: createUi(24) });

		const text = rendered(list);
		expect(text).toContain("12 running");
		expect(text).toContain("1/12");
		expect(list.render(80).length).toBeLessThanOrEqual(24);
		list.dispose();
	});

	test("fits the terminal and keeps the keys visible on a short one", () => {
		for (const rows of [6, 8, 24]) {
			const list = createList({ ui: createUi(rows) });

			const lines = list.render(80);
			expect(lines.length).toBeLessThanOrEqual(rows);
			expect(stripAnsi(lines.at(-1) ?? "")).toContain("close");
			list.dispose();
		}
	});
});
