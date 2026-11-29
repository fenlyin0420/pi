/** Capture viewer shell: session picker, request list, and detail pane. */

import { useEffect, useMemo, useState } from "react";
import type { Exchange, SessionMeta } from "../shared/format.ts";
import { fetchSessions, openSessionStream } from "./api.ts";
import { ExchangeDetail } from "./components/ExchangeDetail.tsx";
import { ExchangeList } from "./components/ExchangeList.tsx";
import { matchesFilter } from "./format.ts";
import { useTheme } from "./theme.ts";

export function App() {
	const theme = useTheme();
	const [sessions, setSessions] = useState<SessionMeta[]>([]);
	const [sessionId, setSessionId] = useState<string>();
	const [exchanges, setExchanges] = useState<Exchange[]>([]);
	const [selectedId, setSelectedId] = useState<string>();
	const [filter, setFilter] = useState("");
	const [live, setLive] = useState(true);
	const [streamError, setStreamError] = useState<string>();

	useEffect(() => {
		let cancelled = false;
		const load = () => {
			fetchSessions()
				.then((list) => {
					if (cancelled) return;
					setSessions(list);
					setSessionId((current) => current ?? list[0]?.id);
				})
				.catch(() => {});
		};
		load();
		const timer = setInterval(load, 5000);
		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, []);

	useEffect(() => {
		if (!sessionId || !live) return;
		setExchanges([]);
		setSelectedId(undefined);
		let initialised = false;
		const close = openSessionStream(sessionId, {
			onInit(list) {
				setExchanges(list);
				initialised = true;
				const last = list.at(-1);
				if (last) setSelectedId(last.id);
			},
			onExchange(list) {
				setExchanges((previous) => merge(previous, list));
				if (!initialised) {
					initialised = true;
					const last = list.at(-1);
					if (last) setSelectedId(last.id);
				}
			},
			onError(message) {
				setStreamError(message);
			},
		});
		return close;
	}, [sessionId, live]);

	const session = sessions.find((entry) => entry.id === sessionId);
	const filtered = useMemo(() => exchanges.filter((exchange) => matchesFilter(exchange, filter)), [exchanges, filter]);
	const selected = exchanges.find((exchange) => exchange.id === selectedId) ?? filtered.at(-1);

	return (
		<div className="app">
			<header className="topbar">
				<h1>pi capture</h1>
				<select value={sessionId ?? ""} onChange={(event) => setSessionId(event.target.value)}>
					{sessions.length === 0 && <option value="">no captures yet</option>}
					{sessions.map((entry) => (
						<option key={entry.id} value={entry.id}>
							{entry.startedAt.replace("T", " ").slice(0, 19)} · pid {entry.pid} · v{entry.version}
						</option>
					))}
				</select>
				<input
					className="filter"
					placeholder="filter url, model, status"
					value={filter}
					onChange={(event) => setFilter(event.target.value)}
				/>
				<label className="live-toggle">
					<input type="checkbox" checked={live} onChange={(event) => setLive(event.target.checked)} /> live
				</label>
				<button type="button" className="theme-toggle" onClick={theme.cycle} title="Theme: system, light, dark">
					{theme.mode}
				</button>
			</header>

			{sessions.length === 0 ? (
				<main className="welcome">
					<p>No capture files found.</p>
					<pre className="body">PI_CAPTURE_DIR=~/.pi/agent/capture pi</pre>
					<p>Then point this viewer at the same directory with `--dir`.</p>
				</main>
			) : (
				<>
					<main className="content">
						<aside className="sidebar">
							<div className="sidebar-head">
								<span>{filtered.length} requests</span>
								<span>{exchanges.filter((exchange) => exchange.endT === undefined).length} open</span>
								<span>{exchanges.filter((exchange) => (exchange.status ?? 0) >= 400).length} failed</span>
							</div>
							<ExchangeList exchanges={filtered} selectedId={selected?.id} onSelect={setSelectedId} />
						</aside>
						{selected ? (
							<ExchangeDetail key={selected.id} sessionId={sessionId ?? ""} exchange={selected} />
						) : (
							<p className="empty detail-empty">select a request</p>
						)}
					</main>
					<footer className="statusbar">
						{session && (
							<span>
								cwd {session.cwd} · layers {session.layers.join(", ")} · {Math.round(session.size / 1024)} KB
							</span>
						)}
						{streamError && <span className="error-line">{streamError}</span>}
						{!live && <span className="note-line">paused</span>}
					</footer>
				</>
			)}
		</div>
	);
}

function merge(previous: readonly Exchange[], updates: readonly Exchange[]): Exchange[] {
	const byId = new Map(previous.map((exchange) => [exchange.id, exchange]));
	for (const exchange of updates) byId.set(exchange.id, exchange);
	return [...byId.values()];
}
