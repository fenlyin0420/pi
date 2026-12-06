import {
	type Component,
	Container,
	setKeybindings,
	Text,
	type TuiAltScreen,
	type TuiMainScreen,
} from "@earendil-works/pi-tui";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import type { BackgroundTask, BackgroundTaskDetail } from "../src/core/background/index.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { BackgroundIndicator } from "../src/modes/interactive/components/background-indicator.ts";
import type { BackgroundList } from "../src/modes/interactive/components/background-list.ts";
import type { BackgroundView } from "../src/modes/interactive/components/background-view.ts";
import { createInteractiveTui, InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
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

function detail(taskId: string): BackgroundTaskDetail {
	return { task: task({ id: taskId }), text: "line one\nline two", facts: undefined };
}

/** An InteractiveMode stood up for one concern: a running task, a chat root, and a real TUI. */
function createMode(ui: TuiAltScreen | TuiMainScreen) {
	const indicator = new BackgroundIndicator({ ui, onOpen: () => {} });
	const dock = new Container();
	dock.addChild(indicator);
	const chatRoot = new Container();
	chatRoot.addChild(new Text("chat transcript", 0, 0));
	chatRoot.addChild(dock);
	const mode = {
		ui,
		session: { describeBackgroundTask: async (id: string) => detail(id), stopBackgroundTask: async () => {} },
		backgroundTasks: new Map<string, BackgroundTask>([["b1", task()]]),
		backgroundDock: dock,
		backgroundIndicator: indicator,
		backgroundList: undefined as BackgroundList | undefined,
		backgroundView: undefined as BackgroundView | undefined,
		releaseViewport: undefined as (() => void) | undefined,
		fullscreenLayoutRoot: chatRoot as Component | undefined,
		editor: new Text("editor", 0, 0),
		showStatus: vi.fn<(message: string) => void>(),
		closeBackgroundView,
		closeBackgroundTaskList,
		openBackgroundTaskList,
		showBackgroundTask,
		takeOverViewport,
	};
	return { mode, chatRoot, dock, indicator };
}

function createFullscreenTui() {
	const terminal = new VirtualTerminal();
	const tui = createInteractiveTui({
		tuiMode: "fullscreen",
		showHardwareCursor: false,
		logDirectory: "/tmp",
		terminal,
	});
	tui.start();
	return tui;
}

const showBackgroundTask = (InteractiveMode as any).prototype.showBackgroundTask as (
	this: unknown,
	id?: string,
) => void;
const closeBackgroundView = (InteractiveMode as any).prototype.closeBackgroundView as (this: unknown) => void;
const takeOverViewport = (InteractiveMode as any).prototype.takeOverViewport as (
	this: unknown,
	view: Component,
) => () => void;
const openBackgroundTaskList = (InteractiveMode as any).prototype.openBackgroundTaskList as (this: unknown) => void;
const closeBackgroundTaskList = (InteractiveMode as any).prototype.closeBackgroundTaskList as (this: unknown) => void;

/** What the TUI shows, one line per terminal row. */
function screen(ui: TuiAltScreen | TuiMainScreen): string {
	return stripAnsi(ui.render(80).join("\n"));
}

beforeAll(() => {
	initTheme("dark");
	setKeybindings(new KeybindingsManager());
});

describe("background task view in fullscreen mode", () => {
	test("takes the place of the chat and gives it back on close", async () => {
		const ui = createFullscreenTui();
		const { mode, chatRoot } = createMode(ui);
		ui.setLayoutRoot(chatRoot);
		expect(screen(mode.ui)).toContain("chat transcript");

		showBackgroundTask.call(mode);
		// The page takes the screen at once; the first poll arrives a moment later.
		expect(screen(mode.ui)).toContain("Reading background task b1");
		await vi.waitFor(() => expect(screen(mode.ui)).toContain("line one"));
		// The chat is gone rather than covered: nothing of it is left on screen.
		expect(screen(mode.ui)).not.toContain("chat transcript");
		expect(ui.getFocusedComponent()).toBe(mode.backgroundView);

		closeBackgroundView.call(mode);
		expect(screen(mode.ui)).toContain("chat transcript");
		expect(ui.getFocusedComponent()).toBe(mode.editor);
		expect(mode.backgroundView).toBeUndefined();
		ui.stop({ preserveScreen: true });
	});

	test("says so instead of opening when no task is running", () => {
		const ui = createFullscreenTui();
		const { mode } = createMode(ui);
		mode.backgroundTasks.clear();

		showBackgroundTask.call(mode);
		expect(mode.showStatus).toHaveBeenCalledWith("No background task is running");
		expect(mode.backgroundView).toBeUndefined();
		ui.stop({ preserveScreen: true });
	});
});

describe("background task view in regular mode", () => {
	test("covers the screen, because the chat is terminal scrollback", () => {
		const terminal = new VirtualTerminal();
		const ui = createInteractiveTui({
			tuiMode: "regular",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal,
		});
		const showOverlay = vi.spyOn(ui, "showOverlay");
		const { mode } = createMode(ui);

		showBackgroundTask.call(mode);
		expect(showOverlay).toHaveBeenCalledWith(mode.backgroundView, {
			anchor: "top-left",
			width: "100%",
			maxHeight: "100%",
		});
		expect(ui.hasOverlay()).toBe(true);

		closeBackgroundView.call(mode);
		expect(ui.hasOverlay()).toBe(false);
	});
});

describe("background task list in fullscreen mode", () => {
	test("replaces the count line above the editor and gives the editor back on close", async () => {
		const ui = createFullscreenTui();
		const { mode, chatRoot, dock, indicator } = createMode(ui);
		ui.setLayoutRoot(chatRoot);

		openBackgroundTaskList.call(mode);
		expect(dock.children).toEqual([mode.backgroundList]);
		expect(ui.getFocusedComponent()).toBe(mode.backgroundList);
		expect(screen(ui)).toContain("Background tasks · 1 running");

		mode.backgroundList?.handleInput("\x1b");
		expect(mode.backgroundList).toBeUndefined();
		expect(dock.children).toEqual([indicator]);
		expect(ui.getFocusedComponent()).toBe(mode.editor);
		ui.stop({ preserveScreen: true });
	});

	test("opens a task's page from a row and comes back to the chat from there", async () => {
		const ui = createFullscreenTui();
		const { mode, chatRoot, dock, indicator } = createMode(ui);
		ui.setLayoutRoot(chatRoot);

		openBackgroundTaskList.call(mode);
		expect(screen(ui)).toContain("Background tasks · 1 running");
		mode.backgroundList?.handleInput("\r");

		await vi.waitFor(() => expect(screen(ui)).toContain("Background task · b1"));
		expect(mode.backgroundList).toBeUndefined();
		expect(ui.getFocusedComponent()).toBe(mode.backgroundView);

		mode.backgroundView?.handleInput("\x1b");
		expect(mode.backgroundView).toBeUndefined();
		// Closing the page returns to the chat, not to the list: the list is what alt+j opens.
		expect(mode.backgroundList).toBeUndefined();
		expect(dock.children).toEqual([indicator]);
		expect(screen(ui)).toContain("chat transcript");
		expect(ui.getFocusedComponent()).toBe(mode.editor);
		ui.stop({ preserveScreen: true });
	});

	test("says so instead of opening when no task is running", () => {
		const ui = createFullscreenTui();
		const { mode } = createMode(ui);
		mode.backgroundTasks.clear();

		openBackgroundTaskList.call(mode);
		expect(mode.showStatus).toHaveBeenCalledWith("No background task is running");
		expect(mode.backgroundList).toBeUndefined();
		ui.stop({ preserveScreen: true });
	});
});
