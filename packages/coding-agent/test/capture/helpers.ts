import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CaptureEvent } from "../../src/capture/types.ts";

/** Temp directory that is removed by {@link removeTempDirs}. */
export function createTempDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

export function removeTempDirs(dirs: string[]): void {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

/** Reads the single JSONL file a capture session writes into `dir`. */
export function readCaptureEvents(dir: string): CaptureEvent[] {
	const file = readdirSync(dir).find((name) => name.endsWith(".jsonl"));
	if (!file) throw new Error(`no capture file in ${dir}`);
	return readFileSync(join(dir, file), "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as CaptureEvent);
}

export function eventsOfKind<K extends CaptureEvent["kind"]>(
	events: readonly CaptureEvent[],
	kind: K,
): Extract<CaptureEvent, { kind: K }>[] {
	return events.filter((event): event is Extract<CaptureEvent, { kind: K }> => event.kind === kind);
}
