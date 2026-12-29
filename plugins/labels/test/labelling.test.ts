import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, isChordError } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import * as Effect from "effect/Effect";
import { refusal, type RoamError, runRoam } from "../../../shared/roam.ts";
import { type Label, Labelled, SessionLabels } from "../contract.ts";
import { labelIdsOf, toggledIds } from "../grouping.ts";
import { addLabel, changeLabel, labelSession, LabelStore, removeLabel } from "../labelling.ts";

const bug: Label = { id: "bugbugbu", name: "Bug", color: "rose", icon: "bug" };
const ship: Label = { id: "shipship", name: "Ship", color: "green", icon: null };
const alpha = ids.workspace("alpha");

/** A store in memory: every write in order; a mark named in `refused` is refused. */
function memory(refused?: string) {
	const saved: (readonly Label[])[] = [];
	const marked: (readonly [mark: string, value: string | boolean])[] = [];
	const store = LabelStore.of({
		saveLabels: (labels) => Effect.sync(() => void saved.push(labels)),
		markSession: (_session, mark, value) =>
			mark === refused
				? Effect.fail(refusal("labels: refused"))
				: Effect.sync(() => void marked.push([mark, value])),
	});
	const run = <A>(effect: Effect.Effect<A, RoamError, LabelStore>) =>
		runRoam(Effect.provideService(effect, LabelStore, store), BACKGROUND_CONTEXT);
	return { saved, marked, run };
}

it("adds a label last, under an id of its own", async () => {
	const { saved, run } = memory();
	const made = await run(addLabel([bug], { name: "Ship", color: "green", icon: null }));
	assert.match(made.id, /^[0-9a-f]{8}$/);
	assert.deepEqual(saved, [[bug, { ...ship, id: made.id }]]);
});

it("changes a label in its place, and deletes it", async () => {
	const { saved, run } = memory();
	await run(changeLabel([bug, ship], { ...bug, name: "Defect" }));
	await run(removeLabel([bug, ship], bug));
	assert.deepEqual(saved, [[{ ...bug, name: "Defect" }, ship], [ship]]);
});

it("marks a session with its labels, the ids before the flag, and reads them back", async () => {
	const { marked, run } = memory();
	await run(labelSession(alpha, [ship.id, bug.id]));
	await run(labelSession(alpha, []));
	assert.deepEqual(marked, [
		[SessionLabels.name, "shipship,bugbugbu"],
		[Labelled.name, true],
		[SessionLabels.name, ""],
		[Labelled.name, false],
	]);
	assert.deepEqual(labelIdsOf(Object.fromEntries(marked.slice(0, 2))), [ship.id, bug.id]);
});

it("doesn't flag a session whose labels were refused", async () => {
	const { marked, run } = memory(SessionLabels.name);
	await assert.rejects(run(labelSession(alpha, [bug.id])), (thrown) => isChordError(thrown, "invalid"));
	assert.deepEqual(marked, []);
});

it("turns a label on and off, dropping the ids of labels deleted since", () => {
	const labels = [bug, ship];
	assert.deepEqual(toggledIds(["gonegone", bug.id], labels, ship, true), [bug.id, ship.id]);
	assert.deepEqual(toggledIds(["gonegone", bug.id, ship.id], labels, bug, false), [ship.id]);
	assert.deepEqual(toggledIds([bug.id], labels, bug, true), [bug.id]);
});
