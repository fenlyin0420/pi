/** Theme mode (system, light, dark) applied to the document and persisted locally. */

import { useEffect, useState } from "react";

export type ThemeMode = "system" | "light" | "dark";

const STORAGE_KEY = "pi-capture-theme";

/** Applies the stored theme before the first render so the page does not flash the wrong palette. */
export function applyInitialTheme(): void {
	const stored = localStorage.getItem(STORAGE_KEY);
	const mode = stored === "light" || stored === "dark" ? stored : "system";
	const resolved =
		mode === "system" ? (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : mode;
	document.documentElement.dataset.theme = resolved;
}

export interface ThemeState {
	mode: ThemeMode;
	resolved: "light" | "dark";
	cycle(): void;
}

export function useTheme(): ThemeState {
	const [mode, setMode] = useState<ThemeMode>(readMode);
	const [systemLight, setSystemLight] = useState(() => window.matchMedia("(prefers-color-scheme: light)").matches);

	useEffect(() => {
		const query = window.matchMedia("(prefers-color-scheme: light)");
		const listener = (event: MediaQueryListEvent) => setSystemLight(event.matches);
		query.addEventListener("change", listener);
		return () => query.removeEventListener("change", listener);
	}, []);

	const resolved = mode === "system" ? (systemLight ? "light" : "dark") : mode;

	useEffect(() => {
		document.documentElement.dataset.theme = resolved;
	}, [resolved]);

	return {
		mode,
		resolved,
		cycle() {
			setMode((current) => {
				const next: ThemeMode = current === "system" ? "light" : current === "light" ? "dark" : "system";
				localStorage.setItem(STORAGE_KEY, next);
				return next;
			});
		},
	};
}

function readMode(): ThemeMode {
	const stored = localStorage.getItem(STORAGE_KEY);
	return stored === "light" || stored === "dark" ? stored : "system";
}
