/** Stream event table: one row per provider event with its offset and delta summary. */

import type { StreamEventView } from "../llm/types.ts";
import { formatMs } from "../format.ts";

export function StreamEventTable({ events }: { events: readonly StreamEventView[] }) {
	if (events.length === 0) return <p className="empty">no events</p>;
	return (
		<table className="timeline">
			<thead>
				<tr>
					<th>#</th>
					<th>offset</th>
					<th>event</th>
					<th>detail</th>
				</tr>
			</thead>
			<tbody>
				{events.map((event, index) => (
					<tr key={index}>
						<td>{index + 1}</td>
						<td>{formatMs(event.t)}</td>
						<td className="event-label">{event.label}</td>
						<td className="preview">{event.detail ?? ""}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}
