// A new channel's own part of the add sheet. It asks for nothing but the name, which the sheet's title has: it opens the
// title for writing and makes the channel on Enter. A make form there must be, though: without one Pi Roam makes the
// channel at once, called "Channel", and the sheet a person has just opened is gone before they can write.
//
// The sheet hands a form no way to either, so this finds the title and the Make button by the sheet's own marks. Were
// these to change, the title would open by its pencil, and Make would be pressed by hand.
import { type MakeProps, useMakeState } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef } from "react";

const STEP = "[data-things-make-step]";
const OPEN_NAME = "[data-things-make-name-open]";
const NAME = "[data-things-make-name]";
const MAKE = "[data-things-make-go]";

export function ChannelMake({ onState }: MakeProps<Record<string, never>>) {
	useMakeState(onState, () => ({ kind: "ready", input: {} }), []);
	const here = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		const step = here.current?.closest<HTMLElement>(STEP);
		if (step === null || step === undefined) return;
		const heard = new AbortController();
		const { signal } = heard;
		// What is typed takes the place of the kind's name, which stands there first.
		step.addEventListener("focusin", ({ target }) => isName(target) && target.select(), { signal, once: true });
		step.addEventListener(
			"keydown",
			(event) => {
				// An Enter that ends a word being composed (Japanese, Chinese) belongs to the word.
				if (event.key !== "Enter" || event.repeat || event.isComposing || !isName(event.target)) return;
				step.querySelector<HTMLButtonElement>(MAKE)?.click();
			},
			{ signal },
		);
		step.querySelector<HTMLButtonElement>(OPEN_NAME)?.click();
		return () => heard.abort();
	}, []);
	return <span hidden ref={here} />;
}

function isName(target: EventTarget | null): target is HTMLInputElement {
	return target instanceof HTMLInputElement && target.matches(NAME);
}
