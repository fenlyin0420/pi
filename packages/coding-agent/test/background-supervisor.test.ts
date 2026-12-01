import { spawn } from "node:child_process";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import {
	type BackgroundEvent,
	createBackgroundToolDefinition,
	DEFAULT_TOOL_SUPERVISION_LIMITS,
	type ToolSupervisionLimits,
	ToolSupervisor,
	unwrapSupervisedTool,
} from "../src/core/background/index.ts";
import { superviseTool } from "../src/core/background/supervise-tool.ts";
import type { ToolDefinition } from "../src/core/extensions/types.ts";
import { wrapToolDefinition } from "../src/core/tools/tool-definition-wrapper.ts";

const emptyParameters = Type.Object({});

function limits(overrides: Partial<ToolSupervisionLimits> = {}): ToolSupervisionLimits {
	return {
		...DEFAULT_TOOL_SUPERVISION_LIMITS,
		softDeadlineMs: 20,
		maxWallMs: 2000,
		maxTasks: 4,
		maxWaitMs: 100,
		...overrides,
	};
}

/** A tool that settles after `resolveAfterMs`, reporting `pid` so the supervisor can probe it. */
function slowTool(options: {
	name?: string;
	resolveAfterMs: number;
	pid?: number;
	onSettled?: () => void;
	abortResult?: AgentToolResult<unknown>;
}): AgentTool {
	const name = options.name ?? "slow";
	return {
		name,
		label: name,
		description: `${name} test tool`,
		parameters: emptyParameters,
		execute: (_toolCallId, _params, signal, onUpdate) =>
			new Promise<AgentToolResult<unknown>>((resolve) => {
				if (options.pid !== undefined) onUpdate?.({ content: [], details: { pid: options.pid } });
				const timer = setTimeout(() => {
					options.onSettled?.();
					resolve({ content: [{ type: "text", text: `${name} done` }], details: {} });
				}, options.resolveAfterMs);
				signal?.addEventListener("abort", () => {
					clearTimeout(timer);
					resolve(
						options.abortResult ?? {
							content: [{ type: "text", text: `${name} aborted` }],
							details: {},
							isError: true,
						},
					);
				});
			}),
	};
}

/** A tool that reports a line of output every `intervalMs` until it is aborted. */
function talkingTool(intervalMs: number): AgentTool {
	return {
		name: "talkative",
		label: "talkative",
		description: "streams output",
		parameters: emptyParameters,
		execute: (_toolCallId, _params, signal, onUpdate) =>
			new Promise<AgentToolResult<unknown>>((resolve) => {
				let lines = 0;
				const timer = setInterval(() => {
					lines += 1;
					onUpdate?.({ content: [{ type: "text", text: `line ${lines}` }], details: {} });
				}, intervalMs);
				signal?.addEventListener("abort", () => {
					clearInterval(timer);
					resolve({ content: [{ type: "text", text: `line ${lines}` }], details: {}, isError: true });
				});
			}),
	};
}

function text(result: AgentToolResult<unknown>): string {
	return result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

describe("ToolSupervisor", () => {
	it("suspends a call past its deadline into a background task that keeps running", async () => {
		const supervisor = new ToolSupervisor(limits());
		const tool = slowTool({ resolveAfterMs: 120 });
		const suspended = await supervisor.run(tool, {}, "call-1", undefined, undefined);

		expect(text(suspended)).toContain("is still running");
		expect(text(suspended)).toContain("suspended as background task b1");
		expect(text(suspended)).toContain("Next: background ");
		expect(supervisor.listRunning().map((task) => task.id)).toEqual(["b1"]);

		const finished = await supervisor.wait("b1", 2000, "output and CPU moved");
		expect(text(finished)).toBe("slow done");
		expect(supervisor.listRunning()).toEqual([]);
	});

	it("reports the evidence the model decides on", async () => {
		const supervisor = new ToolSupervisor(limits());
		const suspended = await supervisor.run(slowTool({ resolveAfterMs: 80 }), {}, "call-2", undefined, undefined);
		const body = text(suspended);

		expect(body).toContain("Output:");
		expect(body).toContain("Assessment:");
		expect(body).toMatch(/left before the wall-clock limit stops it/);
		await supervisor.kill("b1", "model");
	});

	it("keeps waiting when no task slot is free", async () => {
		const supervisor = new ToolSupervisor(limits({ maxTasks: 1 }));
		const first = supervisor.run(
			slowTool({ name: "first", resolveAfterMs: 200 }),
			{},
			"call-1",
			undefined,
			undefined,
		);
		await new Promise((resolve) => setTimeout(resolve, 5));
		// The second call cannot become a task and runs to completion instead.
		const second = await supervisor.run(
			slowTool({ name: "second", resolveAfterMs: 10 }),
			{},
			"call-2",
			undefined,
			undefined,
		);
		expect(text(second)).toBe("second done");
		await supervisor.kill("b1", "model");
		await first;
		supervisor.dispose();
	});

	it("stops a call at the wall-clock limit", async () => {
		const supervisor = new ToolSupervisor(limits({ maxWallMs: 60, maxWaitMs: 200 }));
		await supervisor.run(slowTool({ resolveAfterMs: 220 }), {}, "call-3", undefined, undefined);
		const result = await supervisor.wait("b1", 200, "still no progress");
		expect(result.isError).toBe(true);
		expect(text(result)).toContain("wall-clock limit");
	});

	it("stops a call that makes no progress for three checks", async () => {
		const sleeper = spawn("sleep", ["30"]);
		const pid = sleeper.pid;
		const supervisor = new ToolSupervisor(limits({ softDeadlineMs: 10, maxWaitMs: 10, maxWallMs: 5000 }));
		try {
			await supervisor.run(slowTool({ resolveAfterMs: 10_000, pid }), {}, "call-4", undefined, undefined);
			await supervisor.wait("b1", 10, "no output");
			await supervisor.wait("b1", 10, "no output");
			const stopped = await supervisor.wait("b1", 10, "no output");
			expect(stopped.isError).toBe(true);
			expect(text(stopped)).toContain("No progress in 3 consecutive checks");
		} finally {
			sleeper.kill("SIGKILL");
			supervisor.dispose();
		}
	});

	it("reads the latest output of a running task", async () => {
		const supervisor = new ToolSupervisor(limits());
		await supervisor.run(talkingTool(10), {}, "call-5", undefined, undefined);

		const output = supervisor.output("b1");
		expect(text(output)).toContain("Latest output of b1");
		expect(text(output)).toContain("line 1");
		await supervisor.kill("b1", "model");
	});

	it("describes a running task with its output and its process facts", async () => {
		const supervisor = new ToolSupervisor(limits());
		await supervisor.run(talkingTool(10), {}, "call-6", undefined, undefined);
		await new Promise((resolve) => setTimeout(resolve, 40));

		const description = await supervisor.describe("b1");
		expect(description?.task.id).toBe("b1");
		expect(description?.task.toolName).toBe("talkative");
		expect(description?.text).toContain("line");
		// No pid was reported, so there is no process tree to measure.
		expect(description?.facts).toBeUndefined();
		await supervisor.kill("b1", "model");
	});

	it("describes a settled task with its result", async () => {
		const supervisor = new ToolSupervisor(limits({ softDeadlineMs: 5 }));
		await supervisor.run(slowTool({ resolveAfterMs: 30 }), {}, "call-7", undefined, undefined);
		await new Promise((resolve) => setTimeout(resolve, 60));

		const description = await supervisor.describe("b1");
		expect(description?.task.settledAt).toBeTypeOf("number");
		expect(description?.text).toBe("slow done");
		expect(description?.facts).toBeUndefined();
	});

	it("reports no description for a task it never had", async () => {
		const supervisor = new ToolSupervisor(limits());
		expect(await supervisor.describe("b9")).toBeUndefined();
		supervisor.dispose();
	});

	it("notifies once when a suspended task settles in the background", async () => {
		const events: BackgroundEvent[] = [];
		const supervisor = new ToolSupervisor(limits({ softDeadlineMs: 10 }), { onEvent: (event) => events.push(event) });
		await supervisor.run(slowTool({ resolveAfterMs: 80 }), {}, "call-8", undefined, undefined);
		expect(events.map((event) => event.kind)).toEqual(["suspend"]);

		await new Promise((resolve) => setTimeout(resolve, 200));
		const settle = events.filter((event) => event.kind === "settle");
		expect(settle).toHaveLength(1);
		const task = settle[0]?.task;
		expect(task?.result?.isError).toBeUndefined();
		expect(settle[0]).toMatchObject({ unattended: true });
	});

	it("reports output of a suspended task to the app view", async () => {
		const events: BackgroundEvent[] = [];
		const supervisor = new ToolSupervisor(limits({ softDeadlineMs: 10 }), { onEvent: (event) => events.push(event) });
		await supervisor.run(talkingTool(15), {}, "call-9", undefined, undefined);
		await new Promise((resolve) => setTimeout(resolve, 60));

		const output = events.filter((event) => event.kind === "output");
		expect(output.length).toBeGreaterThan(0);
		expect(output.at(-1)?.task.outputBytes).toBeGreaterThan(0);
		await supervisor.kill("b1", "model");
	});

	it("stops every task on interrupt", async () => {
		const supervisor = new ToolSupervisor(limits({ softDeadlineMs: 1000 }));
		const running = supervisor.run(slowTool({ resolveAfterMs: 10_000 }), {}, "call-10", undefined, undefined);
		await new Promise((resolve) => setTimeout(resolve, 10));
		supervisor.killAll();
		const result = await running;
		expect(result.isError).toBe(true);
		expect(text(result)).toContain("session was interrupted");
	});

	it("stops a task on the user's behalf and says who stopped it", async () => {
		const supervisor = new ToolSupervisor(limits());
		await supervisor.run(slowTool({ resolveAfterMs: 10_000 }), {}, "call-11", undefined, undefined);
		const stopped = await supervisor.stop("b1");

		expect(text(stopped)).toContain("Stopped because the user stopped it");
		const description = await supervisor.describe("b1");
		expect(description?.task.killedBy).toBe("user");
	});

	it("wraps a tool and unwraps it again", () => {
		const definition: ToolDefinition = {
			name: "wrapme",
			label: "wrapme",
			description: "wrapped",
			parameters: emptyParameters,
			execute: async () => ({ content: [], details: {} }),
		};
		const tool = wrapToolDefinition(definition);
		const supervisor = new ToolSupervisor(limits());
		const supervised = superviseTool(tool, supervisor);

		expect(supervised).not.toBe(tool);
		expect(supervised.name).toBe("wrapme");
		expect(unwrapSupervisedTool(supervised)).toBe(tool);
		expect(unwrapSupervisedTool(tool)).toBe(tool);
		expect(superviseTool(tool, undefined)).toBe(tool);
		supervisor.dispose();
	});

	it("leaves calls it may not suspend to the tool", async () => {
		const supervisor = new ToolSupervisor(limits({ softDeadlineMs: 1 }));
		const tool: AgentTool = {
			...slowTool({ resolveAfterMs: 40 }),
			supervision: { suspendable: false },
		};
		const result = await supervisor.run(tool, {}, "call-12", undefined, undefined);
		expect(text(result)).toBe("slow done");
	});

	it("forgets a task whose parent session disposed it", async () => {
		const supervisor = new ToolSupervisor(limits());
		await supervisor.run(slowTool({ resolveAfterMs: 10_000 }), {}, "call-13", undefined, undefined);
		supervisor.dispose();
		expect(supervisor.listRunning()).toEqual([]);
		expect(await supervisor.describe("b1")).toBeUndefined();
	});
});

describe("background tool", () => {
	const backgroundTool = (supervisor: ToolSupervisor) => {
		const definition = createBackgroundToolDefinition(supervisor);
		return { definition, tool: wrapToolDefinition(definition) };
	};

	it("requires the evidence a decision was based on", async () => {
		const supervisor = new ToolSupervisor(limits());
		const { tool } = backgroundTool(supervisor);
		const result = await tool.execute("call-1", { action: "wait", id: "b1" }, undefined, undefined);
		expect(result.isError).toBe(true);
		expect(text(result)).toContain("needs `reason`");
		supervisor.dispose();
	});

	it("reports unknown tasks with the ones that are running", async () => {
		const supervisor = new ToolSupervisor(limits());
		await supervisor.run(slowTool({ resolveAfterMs: 90 }), {}, "call-2", undefined, undefined);
		const { tool } = backgroundTool(supervisor);
		const result = await tool.execute("call-3", { action: "output", id: "b9" }, undefined, undefined);
		expect(result.isError).toBe(true);
		expect(text(result)).toContain("Running background tasks: b1");
		await supervisor.kill("b1", "model");
		supervisor.dispose();
	});

	it("waits in seconds and returns the finished result", async () => {
		const supervisor = new ToolSupervisor(limits());
		await supervisor.run(slowTool({ resolveAfterMs: 120 }), {}, "call-4", undefined, undefined);
		const { tool } = backgroundTool(supervisor);
		const result = await tool.execute(
			"call-5",
			{ action: "wait", id: "b1", timeout: 2, reason: "output moved" },
			undefined,
			undefined,
		);
		expect(text(result)).toBe("slow done");
		supervisor.dispose();
	});
});
