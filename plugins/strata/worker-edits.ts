// Worker edit receipts never echo a second definition. Keys compare the current board with the proposal,
// not a history of the edits a person made since base. A panel proposal only addresses its own ID.
import { arr, bool, int, lit, obj, opt, type Static, str } from "@earendil-works/pi-roam/v1";
import { differences } from "./authoring.ts";
import type { Revision } from "./contract.ts";
import { Definition, type Panel } from "./model.ts";
import { untrusted } from "./worker-pages.ts";

const limit = 32;
export const EditResult = obj({
	warning: lit(untrusted),
	applied: bool(),
	revision: int({ min: 1 }),
	definition: Definition,
	diff: opt(obj({ keys: arr(str({ max: 106 }), { max: limit }), more: bool() })),
});

/** Replacing a whole panel intentionally clears omitted optional fields. Neither add nor rename a panel. */
export function replacing(definition: Definition, panel: Panel): Definition | undefined {
	const index = definition.panels.findIndex((item) => item.id === panel.id);
	if (index < 0) return;
	return { ...definition, panels: definition.panels.with(index, panel) };
}

function diffKeys(current: Definition, proposal: Definition | Panel) {
	if ("id" in proposal) {
		const draft = replacing(current, proposal);
		return draft ? differences(current, draft).map((change) => change.key) : [`panel/${proposal.id}`];
	}
	const draft = proposal;
	// CAS may reject a stale definition before validating its dates. Never format invalid epochs as ISO.
	const { from, to } = draft.scope.window;
	if (!Number.isFinite(new Date(from).valueOf()) || !Number.isFinite(new Date(to).valueOf())) {
		return ["scope", ...differences(current, { ...draft, scope: current.scope }).map((change) => change.key)];
	}
	return differences(current, draft).map((change) => change.key);
}

export function edited(
	{ applied, revision, definition }: Static<typeof Revision>,
	proposal: Definition | Panel,
): Static<typeof EditResult> {
	const receipt = { warning: untrusted, applied, revision, definition } as const;
	if (applied) return receipt;
	const keys = diffKeys(definition, proposal);
	return { ...receipt, diff: { keys: keys.slice(0, limit), more: keys.length > limit } };
}
