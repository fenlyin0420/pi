/**
 * Supervises tool execution: a call that outlives its deadline is suspended into a background task
 * that keeps running, and the model decides from the reported evidence whether to wait, kill, or
 * collect the result later.
 */

import type { AgentTool, AgentToolResult, AgentToolUpdateCallback } from "@earendil-works/pi-agent-core";
import { assessProgress, formatDuration, type OutputActivity, type ProgressCheck } from "./evidence.ts";
import { type ProcessFacts, probeProcessTree } from "./probe.ts";

export interface ToolSupervisionLimits {
	/** Deadline of one tool call that declares none. */
	softDeadlineMs: number;
	/** Absolute wall-clock limit of one call; 0 disables it. */
	maxWallMs: number;
	/** Concurrently suspended calls; 0 disables suspension. */
	maxTasks: number;
	/** Longest single `background wait`. */
	maxWaitMs: number;
}

export const DEFAULT_TOOL_SUPERVISION_LIMITS: ToolSupervisionLimits = {
	softDeadlineMs: 120_000,
	maxWallMs: 2_700_000,
	maxTasks: 8,
	maxWaitMs: 600_000,
};

/** Consecutive checks without progress after which a suspended call is stopped. */
const STRIKE_LIMIT = 3;

/** How long a kill waits for the call to settle before reporting it as still terminating. */
const KILL_GRACE_MS = 5000;

/** Settled tasks kept readable by the `background` tool's wait, kill, and output actions. */
const KEPT_TASKS = 8;

/** Why the supervisor stopped a call, as reported in its result. */
export type BackgroundStopReason = "model" | "user" | "deadline" | "no-progress" | "interrupt";

/** Who may stop a running task, which decides how the model is told about it. */
export type TaskStopper = "model" | "user";

/** Trailing characters of a result body kept in a settle notice. */
const NOTICE_BODY_CHARS = 2000;

/** Public view of one supervised call. */
export interface BackgroundTask {
	id: string;
	toolCallId: string;
	toolName: string;
	/** Arguments the call was made with, for a display that names what it runs. */
	params: unknown;
	startedAt: number;
	settledAt: number | undefined;
	/** Output bytes the tool reported so far. */
	outputBytes: number;
	lastOutputAt: number | undefined;
	/** Whether the call was suspended at least once. */
	suspended: boolean;
	/** Why the supervisor stopped the call, when it stopped it. */
	killedBy: BackgroundStopReason | undefined;
	/** Root process the call started, when its tool reported one. */
	pid: number | undefined;
	/** Time the wall-clock limit stops the call, when that limit is enabled. */
	hardDeadlineAt: number | undefined;
	result: AgentToolResult<unknown> | undefined;
}

/** What one task is doing right now, for an app view that follows it. */
export interface BackgroundTaskDetail {
	task: BackgroundTask;
	/** Output text the call printed so far, or its result once it settled. */
	text: string;
	/** Process facts of the call's tree, undefined for a settled call or a platform that cannot report them. */
	facts: ProcessFacts | undefined;
}

/** A change in a supervised call that an app view follows. */
export type BackgroundEvent =
	| { kind: "suspend"; task: BackgroundTask }
	| { kind: "output"; task: BackgroundTask }
	| {
			kind: "settle";
			task: BackgroundTask;
			/** Whether no `background wait` was attached, so the next turn gets a settle notice. */
			unattended: boolean;
	  };

interface Task extends BackgroundTask {
	controller: AbortController;
	promise: Promise<AgentToolResult<unknown>>;
	hardCapTimer: NodeJS.Timeout | undefined;
	/** Bytes and CPU time seen by the previous check, for the next comparison. */
	checkedBytes: number;
	checkedCpuMs: number | undefined;
	/** Whether a previous check recorded a baseline to compare against. */
	hasChecked: boolean;
	strikes: number;
	/** Whether a `background wait` call currently owns this task. */
	waited: boolean;
	lastPartial: AgentToolResult<unknown> | undefined;
}

export interface ToolSupervisorOptions {
	/** Called on each change an app view follows: a call became a task, it wrote output, or it settled. */
	onEvent?: (event: BackgroundEvent) => void;
}

/**
 * Runs tool calls under a deadline. A call that outlives its deadline keeps running as a task while
 * the tool result reports measured progress; the model then waits, kills, or reads it.
 */
export class ToolSupervisor {
	private readonly limits: ToolSupervisionLimits;
	private readonly options: ToolSupervisorOptions;
	private readonly running = new Map<string, Task>();
	/** Every in-flight call, suspended or not, so an interrupt can stop all of them. */
	private readonly active = new Map<string, Task>();
	private readonly finished = new Map<string, Task>();
	private nextId = 0;
	private disposed = false;

	constructor(limits: ToolSupervisionLimits, options: ToolSupervisorOptions = {}) {
		this.limits = limits;
		this.options = options;
	}

	/** Tasks that are still running, in start order. */
	listRunning(): BackgroundTask[] {
		return [...this.running.values()].map(snapshot);
	}

	/**
	 * What a kept task is doing now: its latest output and, for a running call with a process, live
	 * process facts. Settled tasks are readable too, so a view opened just before a task finished still
	 * shows its result.
	 */
	async describe(id: string): Promise<BackgroundTaskDetail | undefined> {
		const task = this.get(id);
		if (!task) return undefined;
		const facts =
			task.settledAt === undefined && task.pid !== undefined ? await probeProcessTree(task.pid) : undefined;
		return { task: snapshot(task), text: taskText(task), facts };
	}

	/** Run one tool call, suspending it into a task when it outlives its deadline. */
	async run(
		tool: AgentTool<any>,
		params: unknown,
		toolCallId: string,
		signal: AbortSignal | undefined,
		onUpdate: AgentToolUpdateCallback<unknown> | undefined,
	): Promise<AgentToolResult<unknown>> {
		if (this.disposed || tool.supervision?.suspendable === false || this.limits.maxTasks <= 0) {
			return tool.execute(toolCallId, params, signal, onUpdate);
		}
		const deadlineMs =
			tool.supervision?.deadlineMs?.(params) ?? tool.supervision?.softDeadlineMs ?? this.limits.softDeadlineMs;
		return this.start(tool, params, toolCallId, signal, onUpdate, deadlineMs);
	}

	/** Attach to a running task for up to `timeoutMs`; a call that outlives it is suspended again. */
	async wait(id: string, timeoutMs: number | undefined, _reason: string): Promise<AgentToolResult<unknown>> {
		const task = this.get(id);
		if (!task) return unknownTask(id, this);
		if (task.settledAt !== undefined) return task.result ?? emptyResult();
		if (task.waited) return errorResult(`Another call is already waiting on ${id}.`);
		task.waited = true;
		try {
			const window = Math.min(timeoutMs ?? this.limits.softDeadlineMs, this.limits.maxWaitMs);
			const outcome = await raceTask(task, window);
			if (outcome === "settled") return task.result ?? emptyResult();
			return await this.suspend(task);
		} finally {
			task.waited = false;
		}
	}

	/**
	 * Stop a running task and report what it produced. `by` decides how the model is told who stopped it:
	 * `model` for `background {action:"kill"}`, `user` when the app's background view stopped it.
	 */
	async kill(id: string, by: TaskStopper): Promise<AgentToolResult<unknown>> {
		const task = this.get(id);
		if (!task) return unknownTask(id, this);
		if (task.settledAt !== undefined) return task.result ?? emptyResult();
		if (task.killedBy === undefined) task.killedBy = by;
		task.controller.abort();
		const outcome = await raceTask(task, KILL_GRACE_MS);
		if (outcome === "settled") return task.result ?? emptyResult();
		return {
			content: [
				{
					type: "text",
					text: `Kill sent to ${id}, but the call has not finished yet. It is being stopped; check again with background {action:"output", id:"${id}"}.`,
				},
			],
			details: {},
			isError: true,
		};
	}

	/** Stop a running task because the user asked for it in the app's background view. */
	async stop(id: string): Promise<AgentToolResult<unknown>> {
		return this.kill(id, "user");
	}

	/** Read what a running task reported so far, or the result of a settled one. */
	output(id: string): AgentToolResult<unknown> {
		const task = this.get(id);
		if (!task) return unknownTask(id, this);
		if (task.result) return task.result;
		if (!task.lastPartial)
			return { content: [{ type: "text", text: `${id} has produced no output yet.` }], details: {} };
		const quietMs = task.lastOutputAt === undefined ? undefined : Date.now() - task.lastOutputAt;
		const age = quietMs === undefined ? "no output yet" : `last write ${formatDuration(quietMs)} ago`;
		return {
			content: [{ type: "text", text: `Latest output of ${id} (${age}):\n\n${textOf(task.lastPartial)}` }],
			details: task.lastPartial.details,
		};
	}

	/** Stop every running task, for example when the user interrupts the session. */
	killAll(): void {
		for (const task of this.active.values()) {
			if (task.killedBy === undefined) task.killedBy = "interrupt";
			task.controller.abort();
		}
	}

	/** Stop all tasks and ignore everything that settles afterwards. */
	dispose(): void {
		this.killAll();
		this.disposed = true;
		for (const task of this.active.values()) {
			if (task.hardCapTimer) clearTimeout(task.hardCapTimer);
		}
		this.active.clear();
		this.running.clear();
		this.finished.clear();
	}

	private async start(
		tool: AgentTool<any>,
		params: unknown,
		toolCallId: string,
		signal: AbortSignal | undefined,
		onUpdate: AgentToolUpdateCallback<unknown> | undefined,
		deadlineMs: number,
	): Promise<AgentToolResult<unknown>> {
		const controller = new AbortController();
		const forwardAbort = () => controller.abort();
		if (signal?.aborted) controller.abort();
		else signal?.addEventListener("abort", forwardAbort, { once: true });
		const startedAt = Date.now();
		this.nextId += 1;
		const task: Task = {
			id: `b${this.nextId}`,
			toolCallId,
			toolName: tool.name,
			params,
			startedAt,
			settledAt: undefined,
			outputBytes: 0,
			lastOutputAt: undefined,
			suspended: false,
			killedBy: undefined,
			pid: undefined,
			result: undefined,
			controller,
			promise: Promise.resolve(emptyResult()),
			hardDeadlineAt: this.limits.maxWallMs > 0 ? startedAt + this.limits.maxWallMs : undefined,
			hardCapTimer: undefined,
			checkedBytes: 0,
			checkedCpuMs: undefined,
			hasChecked: false,
			strikes: 0,
			waited: false,
			lastPartial: undefined,
		};
		if (this.limits.maxWallMs > 0) {
			task.hardCapTimer = setTimeout(() => {
				if (task.settledAt !== undefined) return;
				if (task.killedBy === undefined) task.killedBy = "deadline";
				controller.abort();
			}, this.limits.maxWallMs);
			task.hardCapTimer.unref();
		}
		task.promise = this.execute(task, tool, params, onUpdate, () =>
			signal?.removeEventListener("abort", forwardAbort),
		);
		this.active.set(task.id, task);
		const outcome = await raceTask(task, deadlineMs);
		return outcome === "settled" ? (task.result ?? emptyResult()) : await this.suspend(task);
	}

	private async execute(
		task: Task,
		tool: AgentTool<any>,
		params: unknown,
		onUpdate: AgentToolUpdateCallback<unknown> | undefined,
		onDone: () => void,
	): Promise<AgentToolResult<unknown>> {
		let result: AgentToolResult<unknown>;
		try {
			result = await tool.execute(task.toolCallId, params, task.controller.signal, (partial) => {
				task.outputBytes = Math.max(task.outputBytes, bytesOf(textOf(partial)));
				task.lastOutputAt = Date.now();
				task.lastPartial = partial;
				const pid = pidOf(partial.details);
				if (pid !== undefined) task.pid = pid;
				if (task.suspended) this.emit({ kind: "output", task: snapshot(task) });
				onUpdate?.(partial);
			});
		} catch (error) {
			result = errorResult(error instanceof Error ? error.message : String(error), {});
		}
		onDone();
		if (task.hardCapTimer) clearTimeout(task.hardCapTimer);
		task.settledAt = Date.now();
		task.result = this.killNote(task, result);
		this.active.delete(task.id);
		this.running.delete(task.id);
		this.remember(task);
		if (task.suspended) this.emit({ kind: "settle", task: snapshot(task), unattended: !task.waited });
		return task.result;
	}

	/**
	 * Suspend a running call: probe what it is doing, record a no-progress strike, and report the
	 * evidence. A call with too many strikes is stopped instead.
	 */
	private async suspend(task: Task): Promise<AgentToolResult<unknown>> {
		if (task.settledAt !== undefined) return task.result ?? emptyResult();
		const otherTasks = [...this.running.keys()].filter((id) => id !== task.id).length;
		if (otherTasks >= this.limits.maxTasks) {
			// No room for another live task: keep waiting, bounded by the hard cap.
			await task.promise;
			return task.result ?? emptyResult();
		}
		this.running.set(task.id, task);
		const firstSuspension = !task.suspended;
		task.suspended = true;
		if (firstSuspension) this.emit({ kind: "suspend", task: snapshot(task) });
		const now = Date.now();
		const facts = task.pid === undefined ? undefined : await probeProcessTree(task.pid);
		const activity: OutputActivity = {
			bytes: task.outputBytes,
			quietMs: task.lastOutputAt === undefined ? undefined : now - task.lastOutputAt,
			bytesSinceLastCheck: task.hasChecked ? task.outputBytes - task.checkedBytes : undefined,
		};
		const check = assessProgress(activity, facts, task.checkedCpuMs, now - task.startedAt);
		if (check.stalled && task.checkedCpuMs !== undefined) task.strikes += 1;
		task.checkedBytes = task.outputBytes;
		if (facts) task.checkedCpuMs = facts.cpuMs;
		task.hasChecked = true;

		if (task.strikes >= STRIKE_LIMIT) return this.stopStalled(task, check, facts);
		return {
			content: [{ type: "text", text: suspendText(task, check, facts, this) }],
			details: task.lastPartial?.details ?? {},
		};
	}

	private async stopStalled(
		task: Task,
		check: ProgressCheck,
		facts: ProcessFacts | undefined,
	): Promise<AgentToolResult<unknown>> {
		task.killedBy = "no-progress";
		task.controller.abort();
		const outcome = await raceTask(task, KILL_GRACE_MS);
		const summary = `No progress in ${STRIKE_LIMIT} consecutive checks (${check.basis})`;
		if (outcome === "settled") {
			const result = task.result ?? emptyResult();
			return { ...result, content: prepend(`${summary}; the call was stopped.`, result.content), isError: true };
		}
		return {
			content: [
				{
					type: "text",
					text: `${summary}; the call is being stopped.\n\n${evidenceLines(task, check, facts).join("\n")}`,
				},
			],
			details: {},
			isError: true,
		};
	}

	/** Rewrite the result of a call the supervisor stopped, so the model sees why. */
	private killNote(task: Task, result: AgentToolResult<unknown>): AgentToolResult<unknown> {
		if (task.killedBy === undefined) return result;
		const elapsed = formatDuration((task.settledAt ?? Date.now()) - task.startedAt);
		return {
			...result,
			content: prepend(`${killReasonText(task.killedBy, this.limits.maxWallMs)} after ${elapsed}.`, result.content),
			isError: true,
		};
	}

	private remember(task: Task): void {
		this.finished.delete(task.id);
		this.finished.set(task.id, task);
		while (this.finished.size > KEPT_TASKS) {
			const oldest = this.finished.keys().next();
			if (oldest.done) break;
			this.finished.delete(oldest.value);
		}
	}

	private get(id: string): Task | undefined {
		return this.running.get(id) ?? this.finished.get(id);
	}

	/** Report a change to the app view; nothing is reported once the supervisor is disposed. */
	private emit(event: BackgroundEvent): void {
		if (this.disposed) return;
		this.options.onEvent?.(event);
	}
}

/** Why a stopped call was stopped, for its result and its settle notice. */
function killReasonText(reason: BackgroundStopReason, maxWallMs: number): string {
	const reasons: Record<BackgroundStopReason, string> = {
		deadline: `Stopped at the ${formatDuration(maxWallMs)} wall-clock limit`,
		model: "Stopped at your request",
		user: "Stopped because the user stopped it",
		interrupt: "Stopped because the session was interrupted",
		"no-progress": "Stopped after no progress",
	};
	return reasons[reason];
}

/** Wait for a task for at most `windowMs`; resolves "window" when the window closes first. */
function raceTask(task: Task, windowMs: number): Promise<"settled" | "window"> {
	return new Promise((resolve) => {
		let timer: NodeJS.Timeout | undefined = setTimeout(
			() => {
				timer = undefined;
				resolve("window");
			},
			Math.max(0, windowMs),
		);
		void task.promise.then(() => {
			if (timer) clearTimeout(timer);
			timer = undefined;
			resolve("settled");
		});
	});
}

/** The text a suspended tool call returns: what is still running, what it is doing, what to do next. */
function suspendText(
	task: Task,
	check: ProgressCheck,
	facts: ProcessFacts | undefined,
	supervisor: ToolSupervisor,
): string {
	const elapsed = formatDuration(Date.now() - task.startedAt);
	const header = `Tool ${task.toolName} is still running after ${elapsed} and was suspended as background task ${task.id}. It keeps running.`;
	const limits: string[] = [];
	if (task.hardDeadlineAt !== undefined) {
		limits.push(
			`${formatDuration(Math.max(0, task.hardDeadlineAt - Date.now()))} left before the wall-clock limit stops it`,
		);
	}
	const others = supervisor.listRunning().filter((running) => running.id !== task.id);
	limits.push(
		others.length === 0
			? "no other background task is running"
			: `${others.length} other background task(s) running: ${others.map((running) => running.id).join(", ")}`,
	);
	return [
		header,
		...evidenceLines(task, check, facts),
		`Limits: ${limits.join("; ")}.`,
		`Next: background {action:"wait", id:"${task.id}", timeout:<seconds>, reason:"<the evidence you acted on>"} keeps waiting; {action:"kill"} stops it; {action:"output"} reads what it wrote. Continuing other work is also fine: the result arrives when it finishes.`,
	].join("\n");
}

function evidenceLines(task: Task, check: ProgressCheck, facts: ProcessFacts | undefined): string[] {
	const quietMs = task.lastOutputAt === undefined ? undefined : Date.now() - task.lastOutputAt;
	const lines = [
		quietMs === undefined
			? `Output: none yet (${formatBytes(task.outputBytes)}).`
			: `Output: ${formatBytes(task.outputBytes)} total, last write ${formatDuration(quietMs)} ago.`,
	];
	if (facts && !facts.unavailable) {
		lines.push(
			`Process: ${facts.processes} process(es), state ${facts.state}, CPU ${formatDuration(facts.cpuMs)} total${facts.wchan ? `, waiting in ${facts.wchan}` : ""}.`,
		);
	} else if (facts?.unavailable) {
		lines.push(`Process: unknown (${facts.unavailable}).`);
	}
	lines.push(`Assessment: ${check.verdict} — ${check.basis}.`);
	return lines;
}

function snapshot(task: Task): BackgroundTask {
	return {
		id: task.id,
		toolCallId: task.toolCallId,
		toolName: task.toolName,
		params: task.params,
		startedAt: task.startedAt,
		settledAt: task.settledAt,
		outputBytes: task.outputBytes,
		lastOutputAt: task.lastOutputAt,
		suspended: task.suspended,
		killedBy: task.killedBy,
		pid: task.pid,
		hardDeadlineAt: task.hardDeadlineAt,
		result: task.result,
	};
}

/** What a task printed: the result once it settled, else its latest streamed output. */
function taskText(task: Task): string {
	if (task.result) return textOf(task.result);
	return task.lastPartial ? textOf(task.lastPartial) : "";
}

function unknownTask(id: string, supervisor: ToolSupervisor): AgentToolResult<unknown> {
	const known = supervisor.listRunning().map((task) => task.id);
	return errorResult(
		`No background task ${id}.${known.length > 0 ? ` Running background tasks: ${known.join(", ")}.` : " No background task is running."}`,
		{},
	);
}

/**
 * The message a background task that finished leaves for the next turn: what ran, what it cost, and
 * the tail of its result so most follow-ups need no extra tool call.
 */
export function backgroundSettledNotice(task: BackgroundTask): string {
	const elapsed = formatDuration((task.settledAt ?? Date.now()) - task.startedAt);
	const status =
		task.killedBy === undefined ? (task.result?.isError ? "failed" : "finished") : `was stopped (${task.killedBy})`;
	const body = task.result ? textOf(task.result) : "";
	const tail = body.length > NOTICE_BODY_CHARS ? `[...]${body.slice(-NOTICE_BODY_CHARS)}` : body;
	return [
		`[background ${task.id}] ${task.toolName} ${status} after ${elapsed}.`,
		`Read the full result with background {action:"output", id:"${task.id}"}.`,
		tail ? `\n${tail}` : "",
	]
		.filter((line) => line !== "")
		.join("\n");
}

function formatBytes(bytes: number): string {
	if (bytes === 0) return "0B";
	if (bytes < 1024) return `${bytes}B`;
	return `${Math.round((bytes / 1024) * 10) / 10}KB`;
}

function textOf(result: AgentToolResult<unknown>): string {
	return result.content?.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n") ?? "";
}

function bytesOf(text: string): number {
	return Buffer.byteLength(text, "utf8");
}

function pidOf(details: unknown): number | undefined {
	if (!details || typeof details !== "object" || !("pid" in details)) return undefined;
	const pid = (details as { pid?: unknown }).pid;
	return typeof pid === "number" && Number.isFinite(pid) ? pid : undefined;
}

function prepend(
	note: string,
	content: AgentToolResult<unknown>["content"] | undefined,
): AgentToolResult<unknown>["content"] {
	return [{ type: "text", text: `${note}\n\n` }, ...(content ?? [])];
}

function emptyResult(): AgentToolResult<unknown> {
	return { content: [], details: {} };
}

function errorResult(message: string, details: unknown = {}): AgentToolResult<unknown> {
	return { content: [{ type: "text", text: message }], details, isError: true };
}
