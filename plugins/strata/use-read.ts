import { type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { useAction } from "@earendil-works/pi-roam/v1/web";
import { useState, useEffect } from "react";
import type { Reader } from "./board-view.tsx";

/** Only one read of the bytes for a capture on this visit. A pending earlier review can't win over a new one. */
export function useRead<T>(
	read: Reader,
	id: string,
	get: (input: { capture: string }, ctx: Context) => Promise<T | null>,
	version = 0,
) {
	const { overlap } = useAction(read);
	const [attempt, retry] = useState(0);
	const [answer, setAnswer] = useState<{ value?: T | null; error?: string; version: number }>();
	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		// The replay of a mount in strict mode cancels the first visit before it starts a call.
		queueMicrotask(() => {
			if (signal.aborted) return;
			void overlap((ctx) => get({ capture: id }, withAbortSignal(signal, ctx))).then((result) => {
				if (signal.aborted) return;
				if (result.kind === "done") setAnswer({ value: result.value, version });
				else setAnswer((previous) => ({ value: previous?.value, error: result.error, version }));
			});
		});
		return () => controller.abort();
	}, [id, version, get, attempt, overlap]);
	return {
		...answer,
		retry: () => {
			setAnswer((previous) => previous && { ...previous, error: undefined });
			retry((n) => n + 1);
		},
	};
}
