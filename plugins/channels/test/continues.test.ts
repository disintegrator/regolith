// When two messages stand together, as one writer's going on.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { EpochMs, PersonId, SessionId } from "@earendil-works/pi-roam/v1";
import { continues } from "../continues.ts";
import type { Author, Message } from "../contract.ts";

const NOON = new Date(2026, 0, 10, 12).getTime();
const MINUTE = 60_000;
const ANNA: Author = { kind: "person", person: "p1" as PersonId, name: "Anna" };
const BUILDER: Author = { kind: "agent", session: "s1" as SessionId, handle: "builder" };

const by = (author: Author, at = NOON, rest: Partial<Message> = {}): Message => ({
	n: 1,
	root: 0,
	author,
	kind: "said",
	parts: ["Words"],
	audience: "everyone",
	at: at as EpochMs,
	answer: null,
	cut: false,
	notice: null,
	pressed: false,
	...rest,
});

it("goes on by the same writer alone, not by one of the same name", () => {
	for (const author of [ANNA, BUILDER]) assert.ok(continues(by(author), by(author, NOON + MINUTE)));
	assert.equal(continues(by(ANNA), by({ ...ANNA, person: "p2" as PersonId })), false);
	assert.equal(continues(by(BUILDER), by({ ...BUILDER, session: "s2" as SessionId })), false);
	assert.equal(continues(by({ kind: "plugin" }), by({ kind: "plugin" })), false, "the plugin's lines are nobody's");
});

it("goes on for five minutes, and not into another day", () => {
	assert.ok(continues(by(ANNA), by(ANNA, NOON + 5 * MINUTE)));
	assert.equal(continues(by(ANNA), by(ANNA, NOON + 5 * MINUTE + 1)), false);
	const midnight = new Date(2026, 0, 11).getTime();
	assert.equal(continues(by(ANNA, midnight - MINUTE), by(ANNA, midnight)), false);
});

it("leaves what is marked by itself: sent with a button, or for agents", () => {
	const pressed = by(ANNA, NOON, { pressed: true });
	assert.equal(continues(pressed, by(ANNA)), false);
	assert.equal(continues(by(ANNA), pressed), false);
	const forAgents = by(BUILDER, NOON, { audience: "agents" });
	assert.equal(continues(forAgents, forAgents), false);
	assert.equal(continues(by(BUILDER), by(BUILDER, NOON, { audience: "details" })), false);
});
