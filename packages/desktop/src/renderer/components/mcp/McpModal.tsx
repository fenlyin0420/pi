// /mcp 模态：上面一个搜索框，紧跟着等宽列表，每行名字前一个状态点、最右侧一个开关。

import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import type { McpServerView } from "../../../shared/contract.ts";
import { IconSearch } from "../../icons.tsx";
import { cx, Switch } from "../../ui.tsx";

/**
 * 渲染 MCP 清单；关闭时什么都不留，打开时清空查询并聚焦搜索框。
 * 清单由 main 推来：点开时取一次，开关与连接状态变化后 main 会再推一份。
 */
export function McpModal({
	open,
	servers,
	onToggle,
	onClose,
}: {
	open: boolean;
	servers: readonly McpServerView[];
	onToggle: (name: string, enabled: boolean) => void;
	onClose: () => void;
}) {
	const [query, setQuery] = useState("");
	const inputRef = useRef<HTMLInputElement | null>(null);

	// 每次打开都回到空查询，并把焦点交给搜索框：这个模态就是用来搜的。
	useEffect(() => {
		if (!open) return;
		setQuery("");
		inputRef.current?.focus();
	}, [open]);

	const shown = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return servers;
		return servers.filter((server) => server.name.toLowerCase().includes(needle));
	}, [query, servers]);

	if (!open) return null;

	const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
		// 输入法组字时 Esc 属于候选框，不归模态。
		if (event.nativeEvent.isComposing) return;
		if (event.key !== "Escape") return;
		event.preventDefault();
		onClose();
	};

	return (
		<div
			className="search-overlay"
			role="presentation"
			onPointerDown={(event) => event.target === event.currentTarget && onClose()}
		>
			<div
				className="search-dialog"
				role="dialog"
				aria-modal="true"
				aria-label="MCP servers"
				onKeyDown={(event) => {
					// 焦点跑到开关上时 Esc 也要能关，不只靠搜索框里的处理。
					if (event.key !== "Escape") return;
					event.preventDefault();
					onClose();
				}}
			>
				<div className="search-input-row">
					<IconSearch size={16} aria-hidden="true" />
					<input
						ref={inputRef}
						className="search-input"
						aria-label="Search MCP servers"
						placeholder="Search mcp..."
						value={query}
						maxLength={200}
						spellCheck={false}
						autoCorrect="off"
						autoCapitalize="off"
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={onKeyDown}
					/>
				</div>
				<ul className="search-results mcp-list" aria-label="MCP servers">
					{shown.map((server) => (
						<li key={server.name} className="mcp-row">
							<span className="mcp-main">
								<span
									className={cx("mcp-status", `is-${server.state}`)}
									role="img"
									aria-label={statusLabel(server)}
									title={statusLabel(server)}
								/>
								<span className="mcp-name" title={server.name}>
									{server.name}
								</span>
							</span>
							<Switch
								label={`Enable ${server.name}`}
								checked={server.enabled}
								onChange={(enabled) => onToggle(server.name, enabled)}
							/>
						</li>
					))}
					{shown.length === 0 ? (
						<li className="search-empty">{servers.length === 0 ? "No MCP servers configured" : "No matches"}</li>
					) : null}
				</ul>
			</div>
		</div>
	);
}

/** 状态点的提示文字：状态加（连不上时的）原因，与 pi 的 `/mcp` 管理器说的是同一件事。 */
function statusLabel(server: McpServerView): string {
	switch (server.state) {
		case "connected":
			return "Connected";
		case "connecting":
		case "starting":
			return "Connecting…";
		case "disconnected":
			return server.error ?? "Disconnected";
		case "needs-auth":
			return "Needs sign-in";
		case "failed":
			return server.error ?? "Failed to connect";
		case "closed":
			return "Closed";
		case "disabled":
			return "Disabled";
	}
}
