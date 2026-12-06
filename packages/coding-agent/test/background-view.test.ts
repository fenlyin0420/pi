import { setKeybindings, type TUI } from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import type { BackgroundTask, BackgroundTaskDetail } from "../src/core/background/index.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { BackgroundView, type BackgroundViewSource } from "../src/modes/interactive/components/background-view.ts";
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
		hardDeadlineAt: Date.now() + 600_000,
		result: undefined,
		...overrides,
	};
}

function createUi(rows = 24): TUI {
	return { requestRender: vi.fn(), terminal: { rows } } as unknown as TUI;
}

/** A source that describes `b1` and `b2` as running with two lines of output each. */
function createSource(details: (taskId: string) => BackgroundTaskDetail): BackgroundViewSource {
	return {
		tasks: () => [task(), task({ id: "b2" })],
		describe: async (taskId) => details(taskId),
	};
}

function createView(options: {
	taskId?: string;
	details?: (taskId: string) => BackgroundTaskDetail;
	rows?: number;
	onStop?: (taskId: string) => void;
	onClose?: () => void;
}) {
	const details =
		options.details ??
		((taskId: string) => ({
			task: task({ id: taskId }),
			text: "line one\nline two",
			facts: undefined,
		}));
	return new BackgroundView({
		taskId: options.taskId ?? "b1",
		ui: createUi(options.rows),
		source: createSource(details),
		onStop: options.onStop ?? (() => {}),
		onClose: options.onClose ?? (() => {}),
	});
}

function rendered(view: BackgroundView, width = 80): string {
	return stripAnsi(view.render(width).join("\n"));
}

/** Numbered output lines, more than a short terminal holds, so a window has somewhere to scroll. */
function outputLines(count: number): string {
	return Array.from({ length: count }, (_, index) => `out ${index}`).join("\n");
}

beforeAll(() => {
	initTheme("dark");
	setKeybindings(new KeybindingsManager());
});

describe("BackgroundView", () => {
	test("shows the call, its measurements, and its output", async () => {
		const view = createView({});
		await vi.waitFor(() => expect(rendered(view)).toContain("Background task"));

		const text = rendered(view);
		expect(text).toContain("b1");
		expect(text).toContain("bash");
		expect(text).toContain("running");
		expect(text).toContain("command: bun test --watch");
		expect(text).toContain("Output 12.1KB");
		expect(text).toContain("line one");
		expect(text).toContain("line two");
		// The keys that act on the view are on screen.
		expect(text).toContain("close");
		expect(text).toContain("next");
		expect(text).toContain("stop");
		// The page takes the screen, so the transcript's scroll keys belong to it.
		expect(view.capturesViewportInput).toBe(true);
		view.dispose();
	});

	test("does not claim the task is gone before the first poll answers", () => {
		const view = createView({});
		expect(rendered(view)).toContain("Reading background task b1");
		view.dispose();
	});

	test("fills the screen, with a rule above and below the output", async () => {
		const view = createView({ rows: 20 });
		await vi.waitFor(() => expect(rendered(view)).toContain("Background task"));

		const lines = view.render(80).map(stripAnsi);
		expect(lines).toHaveLength(20);
		expect(lines.filter((line) => line === "─".repeat(80))).toHaveLength(2);
		// The keys stay on the last line whatever the output does.
		expect(lines.at(-1)).toContain("close");
		view.dispose();
	});

	test("fits the terminal and keeps the keys visible on a short one", async () => {
		const view = createView({ rows: 12 });
		await vi.waitFor(() => expect(rendered(view)).toContain("Background task"));

		const lines = view.render(80);
		expect(lines.length).toBeLessThanOrEqual(12);
		expect(stripAnsi(lines.join("\n"))).toContain("close");
		view.dispose();
	});

	test("scrolls the output with the arrow keys, keeping the head and the keys where they are", async () => {
		const view = createView({ rows: 16, details: () => ({ task: task(), text: outputLines(40), facts: undefined }) });
		await vi.waitFor(() => expect(rendered(view)).toContain("out 39"));

		view.handleInput("\x1b[A");
		const up = view.render(80).map(stripAnsi);
		expect(up[0]).toContain("Background task");
		expect(up.at(-1)).toContain("close");
		expect(up.join("\n")).toContain("out 38");
		expect(up.join("\n")).not.toContain("out 39");

		// Paging down from a window above the end follows the output again.
		view.handleInput("\x1b[6~");
		expect(rendered(view)).toContain("out 39");
		view.dispose();
	});

	test("scrolls the output on a mouse wheel turn", async () => {
		const view = createView({ rows: 16, details: () => ({ task: task(), text: outputLines(40), facts: undefined }) });
		await vi.waitFor(() => expect(rendered(view)).toContain("out 39"));

		view.handleMouse({
			type: "wheel",
			button: "none",
			x: 0,
			y: 5,
			screenX: 0,
			screenY: 5,
			width: 80,
			height: 16,
			shift: false,
			alt: false,
			ctrl: false,
			wheelDelta: -3,
		});
		const scrolled = rendered(view);
		expect(scrolled).toContain("out 36");
		expect(scrolled).not.toContain("out 39");
		view.dispose();
	});

	// A `write` call carries a whole file and a `bash` call a whole script: the head then has to give way,
	// or the output would be left with the three rows it keeps at minimum.
	test("keeps half the screen for the output when the call's arguments are long", async () => {
		const script = Array.from({ length: 60 }, (_, index) => `echo ${index}`).join("\n");
		const view = createView({
			rows: 20,
			details: () => ({ task: task({ params: { command: script } }), text: "line one\nline two", facts: undefined }),
		});
		await vi.waitFor(() => expect(rendered(view)).toContain("Background task"));

		const lines = view.render(80).map(stripAnsi);
		expect(lines).toHaveLength(20);
		const head = lines.slice(0, 10).join("\n");
		expect(head).toContain("Background task");
		expect(head).toContain("echo 0");
		expect(head).not.toContain("echo 59");
		expect(head).toContain("more lines of the call");
		// The measurements stay: they are the part only this page shows.
		expect(head).toContain("Output 12.1KB");
		expect(lines.slice(10).join("\n")).toContain("line one");
		expect(lines.at(-1)).toContain("close");
		view.dispose();
	});

	test("closes on cancel", async () => {
		const onClose = vi.fn();
		const view = createView({ onClose });
		await vi.waitFor(() => expect(rendered(view)).toContain("Background task"));

		view.handleInput("\x1b");
		expect(onClose).toHaveBeenCalledTimes(1);
		view.dispose();
	});

	test("stops the task only on the second stop key press", async () => {
		const onStop = vi.fn<(taskId: string) => void>();
		const view = createView({ onStop });
		await vi.waitFor(() => expect(rendered(view)).toContain("Background task"));

		view.handleInput("x");
		expect(onStop).not.toHaveBeenCalled();
		expect(rendered(view)).toContain("again to stop b1");

		view.handleInput("x");
		expect(onStop).toHaveBeenCalledWith("b1");
		view.dispose();
	});

	test("drops an armed stop when another key arrives", async () => {
		const onStop = vi.fn<(taskId: string) => void>();
		const view = createView({ onStop });
		await vi.waitFor(() => expect(rendered(view)).toContain("Background task"));

		view.handleInput("x");
		view.handleInput("j");
		view.handleInput("x");
		expect(onStop).not.toHaveBeenCalled();
		view.dispose();
	});

	test("switches to the next running task with the next key", async () => {
		const view = createView({});
		await vi.waitFor(() => expect(rendered(view)).toContain("Background task"));

		view.handleInput("\t");
		await vi.waitFor(() => expect(rendered(view)).toContain("b2"));
		view.dispose();
	});

	test("shows a settled task with its result and stops polling", async () => {
		const view = createView({
			details: () => ({
				task: task({
					settledAt: Date.now(),
					result: { content: [{ type: "text", text: "all done" }], details: {} },
				}),
				text: "all done",
				facts: undefined,
			}),
		});
		await vi.waitFor(() => expect(rendered(view)).toContain("finished"));

		expect(rendered(view)).toContain("all done");
		view.dispose();
	});

	test("says so when the supervisor no longer knows the task", async () => {
		const view = createView({ details: () => undefined as unknown as BackgroundTaskDetail });
		await vi.waitFor(() => expect(rendered(view)).toContain("no longer available"));
		view.dispose();
	});
});
