// Persistent history outlives a checkout, not the session that saw it.
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf, until } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { Store } from "../server.ts";

const repository = await pluginRepository("bearing");
it("merges concurrent additions per machine and clears only a permanently removed session", async (t) => {
	const server = await testServer({ plugins: [repository] }, context);
	t.after(() => server.close(context));
	const things = await thingsStore(server.host, context);
	const { person } = await owner(server, context);
	const make = async (name: string) =>
		sessionOf(
			await things.makeWorkspace(
				{ kind: SessionWorkspace.name, workspace: things.pi, name, input: {}, by: { kind: "person", person } },
				context,
			),
		);
	const first = { session: await make("one"), machine: "a" as MachineId };
	const other = { ...first, machine: "b" as MachineId };
	const second = { ...first, session: await make("two") };
	await until(things.madePending, (pending) => pending.length === 0, within("sessions made", context));
	const pull = {
		url: "https://github.com/a/b/pull/1",
		branch: "one",
		title: "One",
		state: "OPEN",
		active: true,
		current: true,
	};
	const next = { ...pull, url: "https://github.com/a/b/pull/2" };
	await server.host.root(async (ctx) => {
		const store = await ctx.get(Store, {});
		await Promise.all([store.save({ ...first, pulls: [pull] }, ctx), store.save({ ...first, pulls: [next] }, ctx)]);
		assert.deepEqual(await store.load(other, ctx), []);
		await store.save({ ...other, pulls: [next] }, ctx);
		await store.save({ ...second, pulls: [pull] }, ctx);
		await store.save({ ...first, pulls: [{ ...pull, url: pull.url.toUpperCase(), state: "MERGED" }] }, ctx);
		for (const archived of [true, false])
			await things.setArchived({ parent: things.pi, workspace: first.session, archived }, context);
		const saved = await store.load(first, ctx);
		assert.deepEqual(saved.map((p) => p.state).sort(), ["MERGED", "OPEN"]);
		assert.ok(saved.every((p) => !p.current && !p.active));
		await things.removeWorkspace({ workspace: first.session }, context);
		await t.waitFor(async () => assert.deepEqual(await store.load(first, ctx), []), { timeout: 2000 });
		assert.deepEqual(await store.load(other, ctx), []);
		assert.equal((await store.load(second, ctx)).length, 1);
		await store.save({ ...first, pulls: [pull] }, ctx);
		assert.deepEqual(await store.load(first, ctx), [], "a late reply cannot resurrect history");
	}, context);
});
