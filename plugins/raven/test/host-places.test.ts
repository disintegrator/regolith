// When the agents no longer work at a program's place, as the worker's registries tell it.
import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import type { FolderPath, NativeWatchable } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey, Location } from "@earendil-works/pi-roam/v1/harness";
import * as Effect from "effect/Effect";
import { type Harness, placeAt, type Sources } from "../host-places.ts";

type Watch<T> = Awaited<ReturnType<NativeWatchable<T>["watch"]>>;

/** A value to watch that the test sets. */
class Live<T> implements NativeWatchable<T> {
	#listeners = new Set<Parameters<Watch<T>["start"]>[0]>();
	value: T;
	constructor(value: T) {
		this.value = value;
	}
	async watch(context: Parameters<NativeWatchable<T>["watch"]>[0]): Promise<Watch<T>> {
		const ended = Promise.withResolvers<{ kind: "stopped" }>();
		let mine: Parameters<Watch<T>["start"]>[0] | undefined;
		this.context = context;
		return {
			value: this.value,
			start: (listener) => {
				mine = listener;
				this.#listeners.add(listener);
			},
			stop: async () => {
				if (mine !== undefined) this.#listeners.delete(mine);
				ended.resolve({ kind: "stopped" });
				return { kind: "stopped" };
			},
			closed: ended.promise,
		};
	}
	context: Parameters<NativeWatchable<T>["watch"]>[0] | undefined;
	set(value: T) {
		this.value = value;
		for (const listener of this.#listeners) void listener({ kind: "value", value }, this.context!);
	}
}

// Ids of the test's own: nothing here reads them but to compare.
const machine = "machine" as MachineId;
const at: Location = { machine, folder: "/work" as FolderPath };
const main = "1" as ConversationKey;
type Kind = { readonly kind: string };
type Holding = NonNullable<Sources["held"]["value"]>;

function world() {
	const state = new Live<Kind>({ kind: "live" });
	const holding = (...granted: string[]): Holding => ({
		things: new Map([["machines", [{ thing: machine, granted: new Set(granted), ref: { state } }]]]),
	});
	const locations = new Live<Readonly<Record<ConversationKey, Location>>>({ [main]: at });
	const open: Harness = { locations, env: async () => undefined, ready: async () => {} };
	const harness = new Live<Harness | undefined>(open);
	const held = new Live<Holding | undefined | null>(holding("work"));
	const processes = { value: { start: () => Promise.reject(new Error("no program here")) } };
	return { state, holding, locations, open, harness, held, place: placeAt(at, { harness, held, processes }) };
}

const settle = async () => {
	for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
};

/** Follows a place whose agents work there, does `change`, and answers how long after it they have left; none: not. */
async function leftAfter(
	t: TestContext,
	change: (world_: ReturnType<typeof world>) => void | Promise<void>,
): Promise<number | undefined> {
	const here = world();
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let left = false;
	const end = new AbortController();
	const followed = Effect.runPromiseExit(here.place.left, { signal: end.signal }).then(() => (left = true));
	try {
		await settle();
		t.mock.timers.tick(60_000);
		await settle();
		assert.equal(left, false, "they work there");
		await change(here);
		await settle();
		for (let seconds = 0; seconds <= 6; seconds++) {
			if (left) return seconds;
			t.mock.timers.tick(1_000);
			await settle();
		}
		return undefined;
	} finally {
		end.abort();
		await followed;
	}
}

it("they leave at once with the last conversation there", async (t) => {
	assert.equal(await leftAfter(t, ({ locations }) => locations.set({})), 0);
});

it("they stay while another conversation works there", async (t) => {
	const other = "2" as ConversationKey;
	assert.equal(await leftAfter(t, ({ locations }) => locations.set({ [other]: at })), undefined);
});

it("they leave at once when they may no longer work on the machine", async (t) => {
	assert.equal(await leftAfter(t, ({ held, holding }) => held.set(holding("read"))), 0);
});

it("they leave at once when the machine is taken from them", async (t) => {
	assert.equal(await leftAfter(t, ({ held }) => held.set({ things: new Map() })), 0);
});

it("they leave at once when the machine is denied", async (t) => {
	assert.equal(await leftAfter(t, ({ state }) => state.set({ kind: "denied" })), 0);
});

for (const [what, away, back] of [
	["what they hold", (w) => w.held.set(null), (w) => w.held.set(w.holding("work"))],
	["the harness", (w) => w.harness.set(undefined), (w) => w.harness.set(w.open)],
	["the machine", (w) => w.state.set({ kind: "loading" }), (w) => w.state.set({ kind: "live" })],
] satisfies [string, (w: ReturnType<typeof world>) => void, (w: ReturnType<typeof world>) => void][]) {
	it(`they leave when ${what} is gone for 5 seconds`, async (t) => {
		assert.equal(await leftAfter(t, away), 5);
	});
	it(`they stay when ${what} comes back before`, async (t) => {
		const reload = async (w: ReturnType<typeof world>) => {
			away(w);
			await settle();
			t.mock.timers.tick(4_000);
			await settle();
			back(w);
		};
		assert.equal(await leftAfter(t, reload), undefined);
	});
}
