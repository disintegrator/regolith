/** A visit owns one request at a time. There is no interval backlog: regain visibility, catch up once.
 * The target is supplied by the page, never by a remote definition. */
export function follow(target: Element, everyMs: number | undefined, refresh: (signal: AbortSignal) => Promise<void>) {
	let onScreen = false;
	let active: AbortController | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const stop = () => {
		active?.abort();
		active = undefined;
		clearTimeout(timer);
		timer = undefined;
	};
	const tick = () => {
		timer = undefined;
		if (!onScreen || document.hidden) return;
		const controller = new AbortController();
		active = controller;
		void refresh(controller.signal).finally(() => {
			if (controller !== active) return;
			active = undefined;
			if (everyMs) timer = setTimeout(tick, everyMs);
		});
	};
	const changed = () => {
		if (!onScreen || document.hidden) stop();
		else if (!active && timer === undefined) tick();
	};
	const observer = new IntersectionObserver((records) => {
		const visible = records.at(-1)?.isIntersecting === true;
		if (visible === onScreen) return;
		onScreen = visible;
		changed();
	});
	document.addEventListener("visibilitychange", changed);
	observer.observe(target);
	return () => {
		onScreen = false;
		observer.disconnect();
		document.removeEventListener("visibilitychange", changed);
		stop();
	};
}
