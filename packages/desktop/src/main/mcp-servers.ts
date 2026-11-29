// MCP 服务器清单：读 pi 的 mcp.json（全局 + 项目覆盖），开关写进 workspace 的项目级 .pi/mcp.json。

import { join } from "node:path";
import { CONFIG_DIR_NAME, loadMcpConfig, updateMcpServerConfig } from "@earendil-works/pi-coding-agent";
import type { McpServerView } from "../shared/contract.ts";
import type { McpServerStateEntry } from "./mcp-state.ts";

/** 项目级 mcp.json：`/mcp` 的开关都落在这里，覆盖全局同名服务器的 enabled。 */
function projectConfigPath(workspace: string): string {
	return join(workspace, CONFIG_DIR_NAME, "mcp.json");
}

/**
 * 生效的 MCP 清单，按名字排序。项目配置与 pi 自己的会话一样按受信读取：桌面端没有信任询问，
 * 建会话时一律受信（见 session-host 的 createAgentSessionServices）。`states` 是会话里那个扩展
 * 报上来的状态；还没报过的（会话正在起来）按"在连"算。
 */
export function listMcpServers(
	agentDir: string,
	workspace: string | null,
	states: ReadonlyMap<string, McpServerStateEntry>,
): McpServerView[] {
	if (workspace === null) return [];
	const loaded = loadMcpConfig({ agentDir, cwd: workspace, projectTrusted: true });
	return loaded.servers
		.map((entry) => {
			const known = states.get(entry.name);
			return {
				name: entry.name,
				enabled: entry.config.enabled !== false,
				state: known?.state ?? "connecting",
				error: known?.error ?? null,
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 开关一个服务器：写项目覆盖，项目文件里没有这条就新建一条只带 enabled 的覆盖——
 * 全局服务器本身不动，换一个 workspace 就是另一份开关。
 */
export function setMcpServerEnabled(workspace: string, name: string, enabled: boolean): void {
	updateMcpServerConfig(projectConfigPath(workspace), name, { enabled }, { override: true });
}
