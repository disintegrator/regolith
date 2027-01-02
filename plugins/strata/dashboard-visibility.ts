import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

// An intersecting pane can still be in a background tab or under a hidden ancestor. Require a real
// intersection report first. Recheck synchronously at each RPC boundary, not only when the observer fires.
export function useDashboardVisibility(root: RefObject<HTMLElement | null>, suspend: () => void) {
	const intersects = useRef(false);
	const away = useRef(false);
	const [, entered] = useState(0);
	const visible = useCallback(() => {
		const node = root.current;
		return !!(
			intersects.current &&
			!away.current &&
			!document.hidden &&
			document.visibilityState === "visible" &&
			node?.isConnected &&
			node.checkVisibility({ visibilityProperty: true, opacityProperty: true })
		);
	}, [root]);
	useLayoutEffect(() => {
		const node = root.current;
		if (!node) return;
		let present = false;
		let mounted = true;
		const check = () => {
			if (!mounted) return;
			const next = visible();
			if (next === present) return;
			present = next;
			if (next) entered((n) => n + 1);
			else suspend();
		};
		const hide = () => {
			away.current = true;
			check();
		};
		const show = () => {
			away.current = false;
			check();
		};
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (!mounted) return;
					intersects.current = entry.isIntersecting && entry.intersectionRatio > 0;
					check();
				}
			},
			{ threshold: [0, Number.EPSILON] },
		);
		observer.observe(node);
		// CSS visibility alone doesn't change the intersection rectangle.
		const attributes = new MutationObserver(check);
		for (let parent: HTMLElement | null = node; parent; parent = parent.parentElement)
			attributes.observe(parent, { attributes: true, attributeFilter: ["style", "class", "hidden"] });
		document.addEventListener("visibilitychange", check);
		window.addEventListener("pagehide", hide);
		window.addEventListener("pageshow", show);
		return () => {
			mounted = false;
			intersects.current = away.current = false;
			observer.disconnect();
			attributes.disconnect();
			document.removeEventListener("visibilitychange", check);
			window.removeEventListener("pagehide", hide);
			window.removeEventListener("pageshow", show);
			suspend();
		};
	}, [root, suspend, visible]);
	return visible;
}
