// Rehearse the actual server wiring with an isolated directory, synthetic bearer and loopback-only TLS.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";
import { BoardKind } from "../contract.ts";
import { strataPlugin } from "../plugin.ts";
import { configuredServer, serverConfig } from "../server-factory.ts";
import type { Permit } from "../source/grant.ts";
import { limits } from "../source/limits.ts";
import { broker } from "./credential-fixture.ts";
import { fixture } from "./transport-fixture.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

it("opts in only on Linux with a canonical absolute directory and a usable socket path", () => {
	assert.deepEqual(serverConfig("darwin", "/tmp/pilot"), {});
	for (const path of [
		undefined,
		"",
		"/",
		"relative",
		"/a/../b",
		"//tmp/pilot",
		"/tmp/pilot/",
		"/tmp/\0pilot",
		`/${"é".repeat(48)}`,
	])
		assert.deepEqual(serverConfig("linux", path), {});
	assert.deepEqual(serverConfig("linux", "/tmp/pilot"), { pilotDirectory: "/tmp/pilot" });
});

it(
	"sends exactly one approved private read through the default pilot gate and broker",
	{ skip: process.platform !== "linux" },
	async (t) => {
		const dir = await mkdtemp("/tmp/strata-path-");
		t.after(() => rm(dir, { recursive: true, force: true }));
		const counts = Array.from({ length: 15 }, (_, i) => 301 + i);
		const { config, calls, transport } = await fixture(t, (reply) => reply.end(JSON.stringify(counts)));
		const server = configuredServer(serverConfig("linux", dir), transport);
		const k = await kindServer({ name: strataPlugin.name, root, server }, BoardKind, context);
		t.after(() => k.close());
		const ann = await k.person("Ann");
		const board = await k.thingIn(k.pi);
		const issuedAt = Date.now();
		const permit: Permit = {
			nonce: "a".repeat(32),
			person: ann.person,
			board,
			home: k.pi,
			hold: k.pi,
			base: 1,
			window: { from: 60000, to: 960000 },
			source: "https.v1",
			origin: config.origin,
			revision: config.revision,
			operation: "event-count.v1",
			service: "sample",
			region: "all",
			issuedAt,
			expiresAt: issuedAt + 120000,
			handle: "b".repeat(32),
		};
		const armed = join(dir, "armed");
		const arm = () => writeFile(armed, permit.nonce, { mode: 0o600, flag: "wx" });
		await writeFile(join(dir, "grant.json"), JSON.stringify(permit), { mode: 0o600 });
		await broker(t, dir, config.token);
		const approved = await k.holding(ann, k.pi, board, async (ref, ctx) => {
			const initial = ref.manifest!.value;
			const prepare = () => ref.preparePilot!({ base: 1 }, ctx);
			assert.equal(await ref.pilotAvailable!({}, ctx), false);
			await arm();
			const stopped = await prepare();
			await rm(armed);
			await assert.rejects(ref.approvePilot!({ plan: stopped }, ctx));
			await assert.rejects(prepare());
			await arm();
			assert.equal(await ref.pilotAvailable!({}, ctx), true);
			const plan = await prepare();
			assert.deepEqual(plan, {
				...limits,
				id: plan.id,
				board,
				base: 1,
				home: k.pi,
				window: permit.window,
				expiresAt: permit.expiresAt,
				source: permit.source,
				origin: permit.origin,
				revision: permit.revision,
				service: permit.service,
				region: permit.region,
			});
			assert.equal(calls.length, 0);
			const answer = await ref.approvePilot!({ plan }, ctx);
			assert.deepEqual(Object.keys(answer), ["snapshot"]);
			for (const privateValue of [config.token, permit.handle, permit.nonce, config.origin])
				assert.ok(!JSON.stringify(answer).includes(privateValue));
			const { snapshot } = answer;
			assert.deepEqual(
				snapshot.frames.series[0]!.samples,
				counts.map((value, i) => ({ at: permit.window.from + i * 60000, value })),
			);
			assert.equal(calls.length, 1);
			const call = calls[0]!;
			assert.equal(call.method, "GET");
			assert.equal(call.url, "/v1/event-count?service=sample&region=all&from=60000&to=960000");
			assert.equal(call.headers.authorization, `Bearer ${config.token}`);
			assert.equal(call.headers["x-source-revision"], permit.revision);
			assert.equal(await ref.pilotCurrent!({ id: plan.id }, ctx), true);
			await assert.rejects(ref.approvePilot!({ plan }, ctx));
			await assert.rejects(ref.shareOnce!({ id: plan.id, confirmation: plan.id }, ctx));
			assert.equal(await ref.capture!({ capture: snapshot.id }, ctx), null);
			assert.deepEqual(ref.manifest!.value, initial);
			return plan;
		});
		// Restart the facet while the permit is still armed. The on-disk claim must block even a new plan.
		assert.match(await readFile(join(dir, "spent"), "utf8"), /^[a-f0-9]{64}$/);
		await k.reload();
		await k.holding(ann, k.pi, board, async (ref, ctx) => {
			assert.equal(await ref.pilotAvailable!({}, ctx), false);
			await assert.rejects(ref.preparePilot!({ base: 1 }, ctx));
			await assert.rejects(ref.approvePilot!({ plan: approved }, ctx));
		});
		assert.equal(calls.length, 1);
	},
);
