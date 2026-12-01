/** Supervised tool execution: suspending calls that outlive their deadline into background tasks. */

export { assessProgress, formatDuration, type OutputActivity, type ProgressCheck } from "./evidence.ts";
export { type ProcessFacts, probeProcessTree } from "./probe.ts";
export { superviseTool, unwrapSupervisedTool } from "./supervise-tool.ts";
export {
	type BackgroundEvent,
	type BackgroundStopReason,
	type BackgroundTask,
	type BackgroundTaskDetail,
	backgroundSettledNotice,
	DEFAULT_TOOL_SUPERVISION_LIMITS,
	type TaskStopper,
	type ToolSupervisionLimits,
	ToolSupervisor,
	type ToolSupervisorOptions,
} from "./supervisor.ts";
export { createBackgroundToolDefinition } from "./tool.ts";
