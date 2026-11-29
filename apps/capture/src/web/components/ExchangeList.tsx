/** Request list: one row per captured exchange, newest first. */

import type { Exchange } from "../../shared/format.ts";
import { exchangeDuration, formatBytes, formatMs, modelOf, statusTone } from "../format.ts";

interface ExchangeListProps {
	exchanges: readonly Exchange[];
	selectedId: string | undefined;
	onSelect(id: string): void;
}

export function ExchangeList({ exchanges, selectedId, onSelect }: ExchangeListProps) {
	if (exchanges.length === 0) return <p className="empty list-empty">no requests captured yet</p>;
	return (
		<ul className="exchange-list">
			{[...exchanges].reverse().map((exchange) => (
				<li key={exchange.id}>
					<button
						type="button"
						className={`exchange-row${exchange.id === selectedId ? " selected" : ""}`}
						onClick={() => onSelect(exchange.id)}
					>
						<span className={`status-dot ${statusTone(exchange.status)}`} />
						<span className="exchange-main">
							<span className="exchange-title">
								<span className="method">{exchange.method}</span>
								<span className="model">{modelOf(exchange)}</span>
								{exchange.status !== undefined && <span className={`status ${statusTone(exchange.status)}`}>{exchange.status}</span>}
								{exchange.endT === undefined && <span className="live-pill">open</span>}
							</span>
							<span className="exchange-sub">
								{exchange.host}
								{exchange.path}
							</span>
						</span>
						<span className="exchange-meta">
							<span>{exchangeDuration(exchange) === undefined ? "..." : formatMs(exchangeDuration(exchange) ?? 0)}</span>
							<span>
								{formatBytes(exchange.bytesOut)} up / {formatBytes(exchange.bytesIn)} down
							</span>
						</span>
					</button>
				</li>
			))}
		</ul>
	);
}
