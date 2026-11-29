// Runs the capture API and the Vite dev server together; either one exiting stops the other.

import { spawn } from "node:child_process";

const children = [];

function run(entry, args) {
	const child = spawn(process.execPath, [entry, ...args], { stdio: "inherit" });
	children.push(child);
	child.on("exit", (code) => stop(code ?? 0));
	return child;
}

function stop(code) {
	for (const child of children) {
		if (!child.killed) child.kill();
	}
	process.exit(code);
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

run("src/server/main.ts", []);
run("../../node_modules/vite/bin/vite.js", []);
