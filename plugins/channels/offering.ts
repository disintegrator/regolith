// What a run's agent offers and declares, checked: a refusal says what to write instead. Pure.
import { ACTIONS_MAX } from "./contract.ts";
import type { Offer } from "./action-rows.ts";
import type { HandleHere } from "./handles.ts";
import { unreadable } from "./wording.ts";

/** A button as an agent offers it: `handle` is the name of the one a press starts new work with, if it does. */
export type Offered = { readonly label: string; readonly text: string; readonly handle?: string | undefined };

const LABEL_MAX = 40;
const TEXT_MAX = 2000;
const DECLARED_MAX = 200;

/** `offered` with each name resolved to one of `here`, the handles there are; or why not. */
export function resolved(offered: readonly Offered[], here: readonly HandleHere[]): Offer[] | string {
	if (offered.length > ACTIONS_MAX) return `At most ${ACTIONS_MAX} buttons.`;
	const found: Offer[] = [];
	for (const { label, text, handle } of offered) {
		const problem =
			unreadable("A label", label, LABEL_MAX, false) ?? unreadable("A button's text", text, TEXT_MAX, true);
		if (problem !== undefined) return problem;
		const name = handle?.replace(/^@/, "");
		const its = name === undefined ? { handle: "", name: "" } : here.find((each) => each.name === name);
		if (its === undefined) {
			const names = here.map((each) => each.name).join(", ");
			return `There is no handle ${JSON.stringify(name)} here. ${names === "" ? "There is none." : `There are: ${names}.`}`;
		}
		found.push({ label, text, handle: its.handle, handleName: its.name });
	}
	return found;
}

/** Why `declared` can't be shown; undefined: it can. "" says that nothing does. */
export function undeclarable(declared: { readonly running: string; readonly waitingFor: string }): string | undefined {
	for (const [what, text] of [
		["What still runs", declared.running],
		["What you wait for", declared.waitingFor],
	] as const) {
		const problem = text === "" ? undefined : unreadable(what, text, DECLARED_MAX, false);
		if (problem !== undefined) return problem;
	}
	return undefined;
}
