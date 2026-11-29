/** CLI entry: serves the capture API and the built UI. */

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createCaptureServer } from "./http.ts";

interface Options {
	dir: string;
	port: number;
	host: string;
	staticDir: string;
}

const options = parseArgs(process.argv.slice(2));
const server = createCaptureServer({ dir: options.dir, staticDir: options.staticDir });
server.listen(options.port, options.host, () => {
	console.log(`capture viewer: http://${options.host}:${options.port}`);
	console.log(`capture dir:   ${resolve(options.dir)}`);
	console.log(`record with:   PI_CAPTURE_DIR=${resolve(options.dir)} pi`);
});

process.on("SIGINT", () => {
	server.close();
	process.exit(0);
});

function parseArgs(args: string[]): Options {
	const defaults: Options = {
		dir: defaultCaptureDir(),
		port: 5175,
		host: "127.0.0.1",
		staticDir: resolve(import.meta.dirname, "../../dist"),
	};
	for (let index = 0; index < args.length; index += 1) {
		const arg = args[index];
		const value = args[index + 1];
		switch (arg) {
			case "--dir":
				if (!value) throw new Error("--dir needs a path");
				defaults.dir = resolve(value);
				index += 1;
				break;
			case "--port":
				if (!value) throw new Error("--port needs a number");
				defaults.port = Number(value);
				index += 1;
				break;
			case "--host":
				if (!value) throw new Error("--host needs a value");
				defaults.host = value;
				index += 1;
				break;
			case "--static":
				if (!value) throw new Error("--static needs a path");
				defaults.staticDir = resolve(value);
				index += 1;
				break;
			case "--help":
				printHelp();
				process.exit(0);
				break;
			default:
				throw new Error(`unknown argument: ${arg}`);
		}
	}
	return defaults;
}

function defaultCaptureDir(): string {
	const envDir = process.env.PI_CAPTURE_DIR?.trim();
	if (envDir && envDir !== "1" && envDir.toLowerCase() !== "true") return resolve(envDir);
	const agentDir = process.env.PI_CODING_AGENT_DIR?.trim() ?? join(homedir(), ".pi", "agent");
	return join(agentDir, "capture");
}

function printHelp(): void {
	console.log(`Usage: node src/server/main.ts [options]

  --dir <path>      capture directory (default: $PI_CAPTURE_DIR or <agent dir>/capture)
  --port <number>   listen port (default: 5175)
  --host <value>    listen host (default: 127.0.0.1)
  --static <path>   built UI directory (default: apps/capture/dist)
`);
}
