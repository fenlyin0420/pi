/**
 * One background task's own page: the call it belongs to, what its measurements say now, and its output
 * as it arrives. It takes the place of the chat viewport, so the whole screen shows the task.
 */

import {
	type Component,
	getKeybindings,
	Text,
	TruncatedText,
	type TUI,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { type BackgroundTask, type BackgroundTaskDetail, formatDuration } from "../../../core/background/index.ts";
import { formatSize } from "../../../core/tools/truncate.ts";
import { type ThemeColor, theme } from "../theme/theme.ts";
import { DynamicBorder } from "./dynamic-border.ts";
import { keyHint, keyText, rawKeyHint } from "./keybinding-hints.ts";

/** How often the view re-reads the task, keeping its output, elapsed time, and process facts current. */
const TICK_MS = 1000;

/** Output rows the view keeps even when the terminal is too short for more. */
const MIN_OUTPUT_ROWS = 3;

export interface BackgroundViewSource {
	/** Running tasks in the order the list shows them, for switching between them. */
	tasks(): readonly BackgroundTask[];
	/** What a task is doing now; undefined once the supervisor has forgotten it. */
	describe(taskId: string): Promise<BackgroundTaskDetail | undefined>;
}

export interface BackgroundViewOptions {
	/** Task the view opens on. */
	readonly taskId: string;
	readonly ui: TUI;
	readonly source: BackgroundViewSource;
	/** Stop the shown task, which the model is told about as a user stop. */
	readonly onStop: (taskId: string) => void;
	/** Leave the view. */
	readonly onClose: () => void;
}

export class BackgroundView implements Component {
	private readonly ui: TUI;
	private readonly source: BackgroundViewSource;
	private readonly onStop: (taskId: string) => void;
	private readonly onClose: () => void;
	/** The page owns the screen while it is open, so the transcript's scroll keys belong to it. */
	readonly capturesViewportInput: boolean = true;
	private taskId: string;
	private description: BackgroundTaskDetail | undefined;
	/** Whether a poll has answered for the shown task; until then the task is not known to be gone. */
	private polled = false;
	private readonly header = new Text("", 1, 0);
	private readonly rule = new DynamicBorder();
	private readonly output = new Text("", 1, 0);
	private hints = new TruncatedText("", 1, 0);
	/** The keys line as last set, so a poll that changes nothing keeps the component. */
	private hintsText = "";
	private readonly bottomRule = new DynamicBorder();
	private scrollTop = 0;
	/** Whether new output keeps the view at its end; false while the user reads older lines. */
	private following = true;
	/** Whether the next stop key press stops the task; the first press only arms it. */
	private stopArmed = false;
	private closed = false;
	private ticker: NodeJS.Timeout | undefined;
	/** Sequence of the latest poll, so a slower earlier one cannot overwrite it. */
	private pollToken = 0;
	/** Sizes of the last rendered output window and content, for scrolling between renders. */
	private outputRows = 0;
	private contentRows = 0;

	constructor(options: BackgroundViewOptions) {
		this.ui = options.ui;
		this.source = options.source;
		this.onStop = options.onStop;
		this.onClose = options.onClose;
		this.taskId = options.taskId;
		this.updateChrome();
		this.startTicker();
		void this.refresh();
	}

	render(width: number): readonly string[] {
		const head = [...this.header.render(width), ...this.rule.render(width)];
		const tail = [...this.bottomRule.render(width), ...this.hints.render(width)];
		const rows = Math.max(head.length + tail.length + MIN_OUTPUT_ROWS, this.ui.terminal.rows);
		this.outputRows = Math.max(MIN_OUTPUT_ROWS, rows - head.length - tail.length);
		const content = this.output.render(width);
		this.contentRows = content.length;
		const maxTop = Math.max(0, content.length - this.outputRows);
		const top = this.following ? maxTop : Math.min(this.scrollTop, maxTop);
		this.scrollTop = top;
		const body = content.slice(top, top + this.outputRows);
		while (body.length < this.outputRows) body.push(" ".repeat(width));
		return [...head, ...body, ...tail];
	}

	handleInput(data: string): void {
		const keybindings = getKeybindings();
		if (keybindings.matches(data, "tui.select.cancel")) {
			this.onClose();
			return;
		}
		if (keybindings.matches(data, "app.background.stop")) {
			if (this.stopArmed) this.onStop(this.taskId);
			this.setStopArmed(!this.stopArmed);
			return;
		}
		this.setStopArmed(false);
		if (keybindings.matches(data, "app.background.next")) this.switchTask(1);
		else if (keybindings.matches(data, "app.background.previous")) this.switchTask(-1);
		else if (keybindings.matches(data, "tui.select.up")) this.scrollBy(-1);
		else if (keybindings.matches(data, "tui.select.down")) this.scrollBy(1);
		else if (keybindings.matches(data, "tui.select.pageUp")) this.scrollBy(-this.outputRows);
		else if (keybindings.matches(data, "tui.select.pageDown")) this.scrollBy(this.outputRows);
		else if (keybindings.matches(data, "tui.altScreen.top")) this.scrollToStart();
		else if (keybindings.matches(data, "tui.altScreen.bottom")) this.followEnd();
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.type !== "wheel" || event.wheelDelta === undefined) return undefined;
		this.scrollBy(event.wheelDelta);
		return { handled: true };
	}

	invalidate(): void {
		this.header.invalidate();
		this.rule.invalidate();
		this.output.invalidate();
		this.hints.invalidate();
		this.bottomRule.invalidate();
	}

	/** Stop polling and ignore a poll still in flight. */
	dispose(): void {
		this.closed = true;
		this.pollToken += 1;
		this.stopTicker();
	}

	private startTicker(): void {
		if (this.ticker) return;
		this.ticker = setInterval(() => void this.refresh(), TICK_MS);
		this.ticker.unref();
	}

	private stopTicker(): void {
		if (!this.ticker) return;
		clearInterval(this.ticker);
		this.ticker = undefined;
	}

	/** Re-read the task; a task that settled or is gone stops the polling. */
	private async refresh(): Promise<void> {
		const token = ++this.pollToken;
		const description = await this.source.describe(this.taskId);
		if (this.closed || token !== this.pollToken) return;
		this.description = description;
		this.polled = true;
		this.updateChrome();
		this.ui.requestRender();
		if (description === undefined || description.task.settledAt !== undefined) this.stopTicker();
	}

	private updateChrome(): void {
		const description = this.description;
		if (description === undefined) {
			const message = this.polled
				? theme.fg("warning", `Background task ${this.taskId} is no longer available`)
				: theme.fg("muted", `Reading background task ${this.taskId}...`);
			this.header.setText(message);
			this.output.setText("");
			this.updateHints();
			return;
		}
		const task = description.task;
		const elapsed = formatDuration((task.settledAt ?? Date.now()) - task.startedAt);
		const status = statusOf(task);
		const title = [
			theme.fg("muted", "Background task"),
			theme.fg("accent", task.id),
			theme.bold(task.toolName),
			theme.fg(status.token, status.label),
			theme.fg("muted", elapsed),
		].join(" · ");
		// Every line above the output: which task, the call it belongs to, and the measurements around it.
		const args = paramsBlock(task.params);
		this.header.setText(
			[
				title,
				...(args === "" ? [] : [theme.fg("muted", args)]),
				theme.fg("muted", evidenceLines(task, description).join("\n")),
			].join("\n"),
		);
		this.output.setText(description.text);
		this.updateHints();
	}

	private updateHints(): void {
		if (this.stopArmed) {
			const again = theme.fg("warning", `Press ${keyText("app.background.stop")} again to stop ${this.taskId}`);
			this.setHints(`${again} · ${keyHint("tui.select.cancel", "close")}`);
			return;
		}
		this.setHints(
			[
				keyHint("tui.select.cancel", "close"),
				keyHint("app.background.next", "next"),
				keyHint("app.background.previous", "prev"),
				keyHint("app.background.stop", "stop"),
				rawKeyHint("↑↓", "scroll"),
			].join(theme.fg("dim", " · ")),
		);
	}

	/** One line that truncates instead of wrapping, because the page has exactly one row for it. */
	private setHints(text: string): void {
		if (text === this.hintsText) return;
		this.hintsText = text;
		this.hints = new TruncatedText(text, 1, 0);
	}

	private setStopArmed(armed: boolean): void {
		if (armed === this.stopArmed) return;
		this.stopArmed = armed;
		this.updateHints();
		this.ui.requestRender();
	}

	private switchTask(delta: number): void {
		const tasks = this.source.tasks();
		if (tasks.length < 2) return;
		const index = tasks.findIndex((task) => task.id === this.taskId);
		const next = tasks[(index + delta + tasks.length) % tasks.length];
		if (!next || next.id === this.taskId) return;
		this.taskId = next.id;
		this.description = undefined;
		this.polled = false;
		this.scrollTop = 0;
		this.following = true;
		this.updateChrome();
		this.startTicker();
		void this.refresh();
	}

	private scrollBy(lines: number): void {
		const maxTop = Math.max(0, this.contentRows - this.outputRows);
		const start = this.following ? maxTop : this.scrollTop;
		this.scrollTop = Math.max(0, Math.min(maxTop, start + lines));
		this.following = this.scrollTop === maxTop;
		this.ui.requestRender();
	}

	private scrollToStart(): void {
		this.scrollTop = 0;
		this.following = false;
		this.ui.requestRender();
	}

	private followEnd(): void {
		this.following = true;
		this.ui.requestRender();
	}
}

/** What the task's state is called, and the color that says whether it still runs. */
function statusOf(task: BackgroundTask): { label: string; token: ThemeColor } {
	if (task.settledAt !== undefined) {
		if (task.killedBy !== undefined) return { label: `stopped (${killReason(task.killedBy)})`, token: "error" };
		if (task.result?.isError) return { label: "failed", token: "error" };
		return { label: "finished", token: "success" };
	}
	if (task.killedBy !== undefined) return { label: "stopping", token: "warning" };
	return { label: "running", token: "accent" };
}

function killReason(reason: NonNullable<BackgroundTask["killedBy"]>): string {
	switch (reason) {
		case "model":
			return "by the model";
		case "user":
			return "by you";
		case "deadline":
			return "at the wall-clock limit";
		case "no-progress":
			return "after no progress";
		case "interrupt":
			return "on interrupt";
	}
}

/** The measurements the model decides on, read now: output, process activity, and the wall-clock limit. */
function evidenceLines(task: BackgroundTask, description: BackgroundTaskDetail): string[] {
	const quietMs = task.lastOutputAt === undefined ? undefined : Date.now() - task.lastOutputAt;
	const lines = [
		quietMs === undefined
			? `Output ${formatSize(task.outputBytes)} · no output yet`
			: `Output ${formatSize(task.outputBytes)} · last write ${formatDuration(quietMs)} ago`,
	];
	const facts = description.facts;
	if (facts?.unavailable !== undefined) {
		lines.push(`Process facts unavailable (${facts.unavailable})`);
	} else if (facts) {
		const channel = facts.wchan ? ` · waiting in ${facts.wchan}` : "";
		lines.push(`Processes ${facts.processes} · state ${facts.state} · CPU ${formatDuration(facts.cpuMs)}${channel}`);
	}
	if (task.settledAt === undefined && task.hardDeadlineAt !== undefined) {
		const left = Math.max(0, task.hardDeadlineAt - Date.now());
		lines.push(`${formatDuration(left)} left before the wall-clock limit stops it`);
	}
	return lines;
}

/** The call's arguments, one `key: value` line each, so the command is readable in full. */
function paramsBlock(params: unknown): string {
	if (params === null || params === undefined) return "";
	if (typeof params !== "object") return String(params);
	const lines: string[] = [];
	for (const [key, value] of Object.entries(params)) {
		const text = typeof value === "string" ? value : JSON.stringify(value);
		if (text === undefined) continue;
		lines.push(`${key}: ${text}`);
	}
	return lines.join("\n");
}
