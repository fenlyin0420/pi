// MCP 状态快照：扩展在会话总线上推来的 servers 数组，折成桌面端认的状态。

import type { McpServerState } from "../shared/contract.ts";

/** 一个 server 现在的状态，以及连不上时的一行原因。 */
export type McpServerStateEntry = { state: McpServerState; error: string | null };

const STATES: readonly McpServerState[] = [
	"connected",
	"connecting",
	"starting",
	"disconnected",
	"needs-auth",
	"failed",
	"closed",
	"disabled",
];

/**
 * 同一个 server 在多个会话里状态不同时取哪一个：能连上的最优先，其次是需要人处理的，
 * 最后才是过渡态和关掉的。
 */
const STATE_RANK: Record<McpServerState, number> = {
	connected: 0,
	"needs-auth": 1,
	failed: 2,
	connecting: 3,
	starting: 4,
	disconnected: 5,
	disabled: 6,
	closed: 7,
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMcpServerState(value: unknown): value is McpServerState {
	return typeof value === "string" && (STATES as readonly string[]).includes(value);
}

export function mcpStateRank(state: McpServerState): number {
	return STATE_RANK[state];
}

/**
 * 读一份总线上推来的快照，得到按名字索引的状态；不是我们认得的形状就返回 null。
 * 数据来自别的扩展，这里是信任边界，只认字段齐全的条目。
 */
export function toMcpServerStates(data: unknown): Map<string, McpServerStateEntry> | null {
	if (!isRecord(data) || !Array.isArray(data.servers)) return null;
	const states = new Map<string, McpServerStateEntry>();
	for (const entry of data.servers) {
		if (!isRecord(entry)) return null;
		const { name, state, error } = entry;
		if (typeof name !== "string" || name === "" || !isMcpServerState(state)) return null;
		if (error !== undefined && error !== null && typeof error !== "string") return null;
		states.set(name, { state, error: typeof error === "string" ? error : null });
	}
	return states;
}
