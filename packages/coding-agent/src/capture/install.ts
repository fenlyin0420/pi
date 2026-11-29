/** Enables network capture when PI_CAPTURE_DIR is set and hands the recording layer to the HTTP setup. */

import { join } from "node:path";
import type { Dispatcher } from "undici";
import { expandTildePath, getAgentDir, VERSION } from "../config.ts";
import { installNodeHttpCapture, uninstallNodeHttpCapture } from "./node-http-layer.ts";
import { CaptureStore } from "./store.ts";
import type { CaptureLayer } from "./types.ts";
import { captureDispatcher } from "./undici-layer.ts";

/** Set to a directory to record, or to `1` for `<agent dir>/capture`. Unset disables capture entirely. */
export const CAPTURE_DIR_ENV = "PI_CAPTURE_DIR";

const CAPTURE_LAYERS: readonly CaptureLayer[] = ["undici", "node-http"];

let store: CaptureStore | undefined;
let resolved = false;

/** Starts capture on first use; later calls return the same store. No-op without PI_CAPTURE_DIR. */
export function installNetworkCapture(): CaptureStore | undefined {
	if (resolved) return store;
	resolved = true;
	const dir = resolveCaptureDir();
	if (dir === undefined) return undefined;
	try {
		store = new CaptureStore({
			dir,
			version: VERSION,
			cwd: process.cwd(),
			argv: process.argv.slice(2),
			layers: CAPTURE_LAYERS,
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`[capture] disabled: ${message}`);
		return undefined;
	}
	installNodeHttpCapture(store);
	return store;
}

/** Wraps a dispatcher for recording; returns it unchanged when capture is off. */
export function captureDispatcherForStore<T extends Dispatcher>(dispatcher: T): T {
	const active = installNetworkCapture();
	if (!active) return dispatcher;
	return captureDispatcher(dispatcher, active) as unknown as T;
}

/** Stops recording and restores the node:http hooks. Later installs start a new capture session. */
export function closeNetworkCapture(): void {
	uninstallNodeHttpCapture();
	store?.close();
	store = undefined;
	resolved = false;
}

function resolveCaptureDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
	const value = env[CAPTURE_DIR_ENV]?.trim();
	if (!value) return undefined;
	if (value === "1" || value.toLowerCase() === "true") return join(getAgentDir(), "capture");
	return expandTildePath(value);
}
