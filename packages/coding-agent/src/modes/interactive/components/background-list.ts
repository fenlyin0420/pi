/**
 * The task list that opens above the editor: one row per running task, and a click or Enter that
 * opens the task's own page, where its output is.
 */

import {
	type Component,
	getKeybindings,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { type BackgroundTask, formatDuration } from "../../../core/background/index.ts";
import { formatSize } from "../../../core/tools/truncate.ts";
import { theme } from "../theme/theme.ts";
import { keyHint, rawKeyHint } from "./keybinding-hints.ts";

/** Task rows the list shows at once. */
const MAX_ROWS = 5;

/** Rows the list spends on its two rules, its title, and its keys. */
const CHROME_ROWS = 4;

/** Row the first task is drawn on: the top rule and the title come before it. */
const ROWS_TOP = 2;

/** How often the rows are re-read, so elapsed times and settled tasks stay current. */
const TICK_MS = 1000;

export interface BackgroundListOptions {
	readonly ui: TUI;
	/** Running tasks in the order the panel shows them. */
	readonly tasks: () => readonly BackgroundTask[];
	/** Open one task's own page. */
	readonly onOpen: (taskId: string) => void;
	/** Leave the list. */
	readonly onClose: () => void;
}

/** The middle layer between the count line and a task's page: which tasks run, and the way into one. */
export class BackgroundList implements Component {
	private readonly ui: TUI;
	private readonly source: () => readonly BackgroundTask[];
	private readonly onOpen: (taskId: string) => void;
	private readonly onClose: () => void;
	private tasks: readonly BackgroundTask[];
	private selectedIndex = 0;
	/** Tasks the last render drew, so a click on a row maps back to its task. */
	private windowStart = 0;
	private windowCount = 0;
	private closed = false;
	private ticker: NodeJS.Timeout | undefined;

	constructor(options: BackgroundListOptions) {
		this.ui = options.ui;
		this.source = options.tasks;
		this.onOpen = options.onOpen;
		this.onClose = options.onClose;
		this.tasks = options.tasks();
		this.startTicker();
	}

	render(width: number): readonly string[] {
		const window = this.window(this.rows());
		this.windowStart = window.start;
		this.windowCount = window.count;
		const lines: string[] = [rule(width), this.title(width, window.count)];
		const now = Date.now();
		for (let index = window.start; index < window.start + window.count; index++) {
			const task = this.tasks[index];
			if (task !== undefined) lines.push(row(task, index === this.selectedIndex, width, now));
		}
		lines.push(rule(width), truncateToWidth(hints(), width, ""));
		return lines;
	}

	handleInput(data: string): void {
		const keybindings = getKeybindings();
		if (keybindings.matches(data, "tui.select.cancel") || keybindings.matches(data, "app.background.open")) {
			this.onClose();
			return;
		}
		if (keybindings.matches(data, "tui.select.confirm")) {
			const task = this.tasks[this.selectedIndex];
			if (task !== undefined) this.onOpen(task.id);
			return;
		}
		if (keybindings.matches(data, "tui.select.up")) this.moveSelection(-1);
		else if (keybindings.matches(data, "tui.select.down")) this.moveSelection(1);
		else if (keybindings.matches(data, "tui.select.pageUp")) this.moveSelection(-this.windowCount);
		else if (keybindings.matches(data, "tui.select.pageDown")) this.moveSelection(this.windowCount);
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type === "wheel" && event.wheelDelta !== undefined) {
			this.moveSelection(event.wheelDelta < 0 ? -1 : 1);
			return { handled: true };
		}
		if (event.type !== "click" || event.button !== "left") return undefined;
		const row = event.y - ROWS_TOP;
		if (row < 0 || row >= this.windowCount) return undefined;
		const task = this.tasks[this.windowStart + row];
		if (task === undefined) return undefined;
		this.onOpen(task.id);
		return { handled: true };
	}

	invalidate(): void {
		// Every line is derived from the tasks on each render.
	}

	/** Stop polling and ignore a poll still in flight. */
	dispose(): void {
		this.closed = true;
		this.stopTicker();
	}

	/** Rows the list may draw: what is left of the terminal after its rules, title, and keys. */
	private rows(): number {
		const available = Math.max(1, this.ui.terminal.rows - CHROME_ROWS);
		return Math.max(1, Math.min(this.tasks.length, MAX_ROWS, available));
	}

	/** The window of tasks on screen, kept around the selected one. */
	private window(rows: number): { start: number; count: number } {
		const count = Math.min(rows, this.tasks.length);
		const start = Math.max(0, Math.min(this.selectedIndex - Math.floor(rows / 2), this.tasks.length - count));
		return { start, count };
	}

	private title(width: number, shown: number): string {
		const head = `Background tasks · ${this.tasks.length} running`;
		const position = this.tasks.length > shown ? ` · ${this.selectedIndex + 1}/${this.tasks.length}` : "";
		return truncateToWidth(theme.fg("muted", ` ${head}${position}`), width, "...");
	}

	private moveSelection(delta: number): void {
		const next = Math.max(0, Math.min(this.tasks.length - 1, this.selectedIndex + delta));
		if (next === this.selectedIndex) return;
		this.selectedIndex = next;
		this.ui.requestRender();
	}

	/** Re-read the rows; a list with nothing left to show closes. */
	private refresh(): void {
		if (this.closed) return;
		const tasks = this.source();
		if (tasks.length === 0) {
			this.closed = true;
			this.stopTicker();
			this.onClose();
			return;
		}
		this.tasks = tasks;
		if (this.selectedIndex >= tasks.length) this.selectedIndex = tasks.length - 1;
		this.ui.requestRender();
	}

	private startTicker(): void {
		if (this.ticker) return;
		this.ticker = setInterval(() => this.refresh(), TICK_MS);
		this.ticker.unref();
	}

	private stopTicker(): void {
		if (!this.ticker) return;
		clearInterval(this.ticker);
		this.ticker = undefined;
	}
}

/** `→ ● b1 bash command="bun test"` on the left, `1m24s · 12.1KB` on the right. */
function row(task: BackgroundTask, selected: boolean, width: number, now: number): string {
	const marker = selected ? theme.fg("accent", "→") : " ";
	const head =
		`${marker} ${theme.fg("accent", "●")} ${theme.fg("accent", task.id)} ` +
		theme.bold(theme.fg("toolTitle", task.toolName));
	const stats = `${formatDuration(now - task.startedAt)} · ${formatSize(task.outputBytes)}`;
	const statsWidth = visibleWidth(stats);
	const preview = paramsPreview(task.params);
	const previewWidth = Math.max(0, width - visibleWidth(head) - statsWidth - 2);
	// The measurements keep their place; only what runs is cut when the terminal is narrow.
	const left =
		preview !== "" && previewWidth > 0
			? `${head} ${theme.fg("muted", truncateToWidth(preview, previewWidth, "..."))}`
			: head;
	const gap = Math.max(1, width - visibleWidth(left) - statsWidth);
	return truncateToWidth(`${left}${" ".repeat(gap)}${theme.fg("dim", stats)}`, width, "");
}

/** One line naming the call's arguments, so a row says which command it is. */
function paramsPreview(params: unknown): string {
	if (params === null || params === undefined) return "";
	if (typeof params !== "object") return String(params).replace(/\s+/g, " ");
	const parts: string[] = [];
	for (const [key, value] of Object.entries(params)) {
		const text = typeof value === "string" ? value : JSON.stringify(value);
		if (text === undefined) continue;
		parts.push(`${key}=${text}`);
	}
	return parts.join(" ").replace(/\s+/g, " ");
}

function rule(width: number): string {
	return theme.fg("border", "─".repeat(Math.max(1, width)));
}

function hints(): string {
	return [
		keyHint("tui.select.confirm", "open"),
		keyHint("tui.select.cancel", "close"),
		rawKeyHint("↑↓", "select"),
	].join(theme.fg("dim", " · "));
}
