import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackgroundViewEvent } from "../../src/core/agent-session.ts";
import { createHarness, getMessageText, type Harness } from "./harness.ts";

const skipOnWindows = process.platform === "win32" ? it.skip : it;

describe("session tool supervision", () => {
	let harness: Harness;

	afterEach(() => {
		harness?.cleanup();
	});

	skipOnWindows(
		"hands a suspended bash call back as a background task the model decides on",
		async () => {
			harness = await createHarness({
				settings: { toolSupervision: { softDeadlineMs: 50 } },
				initialActiveToolNames: ["bash"],
			});
			// The decision surface is active without being listed: a suspension without it has no way out.
			expect(harness.session.getActiveToolNames()).not.toContain("background");

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "sleep 0.4; echo done" }), { stopReason: "toolUse" }),
				fauxAssistantMessage(
					fauxToolCall("background", { action: "wait", id: "b1", timeout: 10, reason: "no output yet" }),
					{
						stopReason: "toolUse",
					},
				),
				fauxAssistantMessage("finished"),
			]);

			await harness.session.prompt("run it");

			const toolResults = harness.session.messages.filter((message) => message.role === "toolResult");
			expect(toolResults).toHaveLength(2);
			expect(harness.session.getActiveToolNames()).toContain("background");
			const suspended = getMessageText(toolResults[0]);
			expect(suspended).toContain("was suspended as background task b1");
			expect(suspended).toContain("Assessment:");
			expect(getMessageText(toolResults[1])).toContain("done");
		},
		30_000,
	);

	skipOnWindows(
		"stops a suspended command when the model kills it",
		async () => {
			harness = await createHarness({
				settings: { toolSupervision: { softDeadlineMs: 50 } },
				initialActiveToolNames: ["bash"],
			});

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "sleep 30" }), { stopReason: "toolUse" }),
				fauxAssistantMessage(
					fauxToolCall("background", { action: "kill", id: "b1", reason: "no output, no CPU" }),
					{
						stopReason: "toolUse",
					},
				),
				fauxAssistantMessage("finished"),
			]);

			await harness.session.prompt("run it");

			const toolResults = harness.session.messages.filter((message) => message.role === "toolResult");
			expect(getMessageText(toolResults[0])).toContain("was suspended as background task b1");
			expect(getMessageText(toolResults[1])).toContain("Stopped at your request");
		},
		30_000,
	);

	skipOnWindows(
		"lets an app view follow a task and stop it on the user's behalf",
		async () => {
			harness = await createHarness({
				settings: { toolSupervision: { softDeadlineMs: 50 } },
				initialActiveToolNames: ["bash"],
			});
			const events: BackgroundViewEvent[] = [];
			harness.session.subscribeToBackgroundTasks((event) => events.push(event));

			harness.setResponses([
				fauxAssistantMessage(fauxToolCall("bash", { command: "sleep 30" }), { stopReason: "toolUse" }),
				fauxAssistantMessage("waiting"),
			]);
			await harness.session.prompt("run it");

			expect(events.map((event) => event.kind)).toEqual(["suspend"]);
			expect(harness.session.listBackgroundTasks().map((task) => task.id)).toEqual(["b1"]);
			const description = await harness.session.describeBackgroundTask("b1");
			expect(description?.task.toolName).toBe("bash");
			expect(description?.text).toBe("");

			await harness.session.stopBackgroundTask("b1");
			await vi.waitFor(() => expect(harness.session.listBackgroundTasks()).toEqual([]), { timeout: 10_000 });
			const settled = events.find((event) => event.kind === "settle");
			expect(settled?.task.killedBy).toBe("user");
		},
		30_000,
	);
});
