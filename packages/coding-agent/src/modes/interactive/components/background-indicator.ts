/**
 * The one line above the editor that says how many background tasks run and opens their list on a
 * click. With no task running it draws nothing, so the dock keeps the space.
 */

import {
	type Component,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { type BackgroundTask, formatDuration } from "../../../core/background/index.ts";
import { theme } from "../theme/theme.ts";
import { keyText } from "./keybinding-hints.ts";

/** How often the line redraws while a task runs, so the oldest task's elapsed time stays current. */
const TICK_MS = 1000;

export interface BackgroundIndicatorOptions {
	readonly ui: TUI;
	/** Called when the user clicks the line. */
	readonly onOpen: () => void;
}

/** `● 3 background tasks` on the left, the oldest task's elapsed time and the open key on the right. */
export class BackgroundIndicator implements Component {
	private readonly ui: TUI;
	private readonly onOpen: () => void;
	private tasks: readonly BackgroundTask[] = [];
	private ticker: NodeJS.Timeout | undefined;

	constructor(options: BackgroundIndicatorOptions) {
		this.ui = options.ui;
		this.onOpen = options.onOpen;
	}

	/** Show these running tasks; the redraw timer runs only while there is at least one. */
	setTasks(tasks: readonly BackgroundTask[]): void {
		this.tasks = tasks;
		if (tasks.length > 0) this.startTicker();
		else this.stopTicker();
		this.ui.requestRender();
	}

	render(width: number): readonly string[] {
		const oldest = this.tasks[0];
		if (oldest === undefined) return [];
		const count = this.tasks.length;
		const head =
			`${theme.fg("accent", "●")} ${theme.fg("accent", String(count))} ` +
			theme.fg("muted", count === 1 ? "background task" : "background tasks");
		const hint = keyText("app.background.open");
		const measurements = formatDuration(Date.now() - oldest.startedAt);
		const stats = hint === "" ? measurements : `${measurements} · ${hint}`;
		const statsWidth = visibleWidth(stats);
		const headWidth = visibleWidth(head);
		// The count keeps its place; the measurements are cut when the terminal is narrow.
		if (headWidth + statsWidth + 1 > width) return [truncateToWidth(head, width, "...")];
		return [`${head}${" ".repeat(width - headWidth - statsWidth)}${theme.fg("dim", stats)}`];
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "click" || event.button !== "left" || event.y !== 0) return undefined;
		this.onOpen();
		return { handled: true };
	}

	invalidate(): void {
		// The line is derived from the tasks on every render.
	}

	dispose(): void {
		this.stopTicker();
	}

	private startTicker(): void {
		if (this.ticker) return;
		this.ticker = setInterval(() => this.ui.requestRender(), TICK_MS);
		this.ticker.unref();
	}

	private stopTicker(): void {
		if (!this.ticker) return;
		clearInterval(this.ticker);
		this.ticker = undefined;
	}
}
