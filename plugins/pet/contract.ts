import {
	bool,
	editor,
	EpochMs,
	int,
	method,
	num,
	obj,
	oneOf,
	opt,
	participant,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { petPlugin } from "./plugin.ts";

const meter = num({ min: 0, max: 100 });
const fields = {
	food: meter,
	joy: meter,
	hygiene: meter,
	energy: meter,
	growth: int({ min: 0, max: 100 }),
	sleeping: bool(),
	updatedAt: EpochMs,
};
export const snapshotV1 = obj(fields);
export const snapshot = obj({ ...fields, health: meter, grace: bool() });
export const action = oneOf("feed", "play", "wash", "sleep", "wake");
export const petView = petPlugin.view("pet");
export const petV1 = petPlugin.thing("pet", {
	version: 1,
	make: { atLeast: editor },
	state: { snapshot: snapshotV1 },
	methods: { care: method(obj({ action })) },
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["snapshot"], atLeast: viewer },
		write: { label: messages.message("tickWrite"), gives: ["read", "care"], atLeast: participant },
	},
});

export const pet = petV1.evolve((e) =>
	e.state("snapshot", snapshot).args("care", obj({ action, confirmDeath: opt(bool()) })),
);
