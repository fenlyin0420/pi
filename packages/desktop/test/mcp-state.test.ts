// MCP 状态快照的单元测试：扩展推来的形状校验与按会话合并的优先级。

import { describe, expect, it } from "vitest";
import { mcpStateRank, toMcpServerStates } from "../src/main/mcp-state.ts";

describe("toMcpServerStates", () => {
	it("读一份快照，得到按名字索引的状态", () => {
		const states = toMcpServerStates({
			servers: [
				{ name: "docs", enabled: true, state: "connected", error: null, tools: 2 },
				{ name: "broken", enabled: true, state: "failed", error: "spawn npx ENOENT", tools: 0 },
			],
		});
		expect([...(states ?? [])]).toEqual([
			["docs", { state: "connected", error: null }],
			["broken", { state: "failed", error: "spawn npx ENOENT" }],
		]);
	});

	it("没有 error 的条目当作 null", () => {
		expect(toMcpServerStates({ servers: [{ name: "idle", state: "starting" }] })).toEqual(
			new Map([["idle", { state: "starting", error: null }]]),
		);
	});

	it("不认得的形状返回 null，不抛", () => {
		expect(toMcpServerStates(null)).toBeNull();
		expect(toMcpServerStates({})).toBeNull();
		expect(toMcpServerStates({ servers: [{ name: "x", state: "sleeping" }] })).toBeNull();
		expect(toMcpServerStates({ servers: [{ state: "connected" }] })).toBeNull();
		expect(toMcpServerStates({ servers: [{ name: "x", state: "connected", error: 7 }] })).toBeNull();
	});
});

describe("mcpStateRank", () => {
	it("能连上的排在需要人处理的与过渡态前面", () => {
		expect(mcpStateRank("connected")).toBeLessThan(mcpStateRank("needs-auth"));
		expect(mcpStateRank("failed")).toBeLessThan(mcpStateRank("connecting"));
		expect(mcpStateRank("connecting")).toBeLessThan(mcpStateRank("disabled"));
	});
});
