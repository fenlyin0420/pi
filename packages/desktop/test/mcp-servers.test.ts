// MCP 清单的单元测试：全局 mcp.json 与项目覆盖的合并、连接状态，以及开关写进项目 mcp.json。

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listMcpServers, setMcpServerEnabled } from "../src/main/mcp-servers.ts";
import type { McpServerStateEntry } from "../src/main/mcp-state.ts";

/** 没有会话报过状态：清单把每一台都算成"在连"。 */
const NO_STATES: ReadonlyMap<string, McpServerStateEntry> = new Map();

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pi-desktop-mcp-"));
}

/** 一个全局 agent 目录与一个 workspace；两个配置各自可选。 */
function setup(global?: unknown, project?: unknown): { agentDir: string; workspace: string } {
	const agentDir = tempDir();
	const workspace = tempDir();
	if (global !== undefined) writeFileSync(join(agentDir, "mcp.json"), JSON.stringify(global), "utf8");
	if (project !== undefined) {
		mkdirSync(join(workspace, ".pi"), { recursive: true });
		writeFileSync(join(workspace, ".pi", "mcp.json"), JSON.stringify(project), "utf8");
	}
	return { agentDir, workspace };
}

function projectConfig(workspace: string): unknown {
	return JSON.parse(readFileSync(join(workspace, ".pi", "mcp.json"), "utf8"));
}

describe("listMcpServers", () => {
	it("没有 workspace 时清单为空，不读任何文件", () => {
		expect(listMcpServers(tempDir(), null, NO_STATES)).toEqual([]);
	});

	it("没有 mcp.json 时清单为空", () => {
		const { agentDir, workspace } = setup();
		expect(listMcpServers(agentDir, workspace, NO_STATES)).toEqual([]);
	});

	it("全局服务器的缺省状态是启用、还在连，按名字排序", () => {
		const { agentDir, workspace } = setup({
			mcpServers: {
				sentry: { url: "https://mcp.sentry.dev/mcp" },
				filesystem: { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "."] },
			},
		});
		expect(listMcpServers(agentDir, workspace, NO_STATES)).toEqual([
			{ name: "filesystem", enabled: true, state: "connecting", error: null },
			{ name: "sentry", enabled: true, state: "connecting", error: null },
		]);
	});

	it("全局被关掉的服务器仍在清单里，只是开关是关的", () => {
		const { agentDir, workspace } = setup({
			mcpServers: { docs: { url: "https://example.com/mcp", enabled: false } },
		});
		expect(listMcpServers(agentDir, workspace, NO_STATES)).toEqual([
			{ name: "docs", enabled: false, state: "connecting", error: null },
		]);
	});

	it("项目 mcp.json 的覆盖盖住全局那条的 enabled，且项目自己的服务器也在清单里", () => {
		const { agentDir, workspace } = setup(
			{ mcpServers: { docs: { url: "https://example.com/mcp" } } },
			{
				mcpServers: {
					docs: { enabled: false },
					"local-tools": { command: "node", args: ["tools.js"] },
				},
			},
		);
		expect(listMcpServers(agentDir, workspace, NO_STATES)).toEqual([
			{ name: "docs", enabled: false, state: "connecting", error: null },
			{ name: "local-tools", enabled: true, state: "connecting", error: null },
		]);
	});

	it("配置写坏的条目不出现在清单里", () => {
		const { agentDir, workspace } = setup({ mcpServers: { broken: { args: ["x"] } } });
		expect(listMcpServers(agentDir, workspace, NO_STATES)).toEqual([]);
	});

	it("会话报上来的状态与原因跟着清单走", () => {
		const { agentDir, workspace } = setup({
			mcpServers: {
				docs: { url: "https://example.com/mcp" },
				sentry: { url: "https://mcp.sentry.dev/mcp" },
			},
		});
		const states: ReadonlyMap<string, McpServerStateEntry> = new Map([
			["docs", { state: "connected", error: null }],
			["sentry", { state: "failed", error: "spawn npx ENOENT" }],
		]);
		expect(listMcpServers(agentDir, workspace, states)).toEqual([
			{ name: "docs", enabled: true, state: "connected", error: null },
			{ name: "sentry", enabled: true, state: "failed", error: "spawn npx ENOENT" },
		]);
	});
});

describe("setMcpServerEnabled", () => {
	it("关掉一个全局服务器：项目 mcp.json 里新建一条只带 enabled 的覆盖", () => {
		const { agentDir, workspace } = setup({ mcpServers: { docs: { url: "https://example.com/mcp" } } });
		setMcpServerEnabled(workspace, "docs", false);
		expect(projectConfig(workspace)).toEqual({ mcpServers: { docs: { enabled: false } } });
		expect(listMcpServers(agentDir, workspace, NO_STATES)).toEqual([
			{ name: "docs", enabled: false, state: "connecting", error: null },
		]);
	});

	it("再打开：同一条覆盖改成 enabled: true，全局文件不动", () => {
		const global = { mcpServers: { docs: { url: "https://example.com/mcp" } } };
		const { agentDir, workspace } = setup(global);
		setMcpServerEnabled(workspace, "docs", false);
		setMcpServerEnabled(workspace, "docs", true);
		expect(projectConfig(workspace)).toEqual({ mcpServers: { docs: { enabled: true } } });
		expect(JSON.parse(readFileSync(join(agentDir, "mcp.json"), "utf8"))).toEqual(global);
	});

	it("项目自己的服务器直接改它那一条，配置其余字段保留", () => {
		const { agentDir, workspace } = setup(undefined, {
			mcpServers: { "local-tools": { command: "node", args: ["tools.js"] } },
		});
		setMcpServerEnabled(workspace, "local-tools", false);
		expect(projectConfig(workspace)).toEqual({
			mcpServers: { "local-tools": { command: "node", args: ["tools.js"], enabled: false } },
		});
		expect(listMcpServers(agentDir, workspace, NO_STATES)).toEqual([
			{ name: "local-tools", enabled: false, state: "connecting", error: null },
		]);
	});
});
