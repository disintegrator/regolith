// A handle as a thing: where it comes down to, who may do what with it, and which one a caller means at a place.
// `kindServer`: who may do what and what is stored, without a page.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Caller,
	callerKeyOf,
	BACKGROUND_CONTEXT as context,
	type Context,
	type PiRoamPrincipal,
	type Reference,
	until,
	withTicks,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Gives } from "@earendil-works/pi-roam/v1/server";
import { ids, type KindServer, kindServer, type PagePerson, within } from "@earendil-works/pi-roam/v1/testing";
import { ChannelKind, HandleKind } from "../contract.ts";
import { type Given, handleHere, handleNamed } from "../handles.ts";
import { channelsPlugin } from "../plugin.ts";
import channelsServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SESSION = ids.session("01900000-0000-7000-8000-000000000001");

const AGENTS = { kind: "worker", session: SESSION } as const;

let k: KindServer<typeof HandleKind>;
/** A place below Pi, as a project is. */
let project: WorkspaceId;
let ann: PagePerson;
beforeEach(async () => {
	k = await kindServer({ name: channelsPlugin.name, root: ROOT, server: channelsServer }, HandleKind, context);
	project = await k.workspace(SESSION);
	ann = await k.person("Ann", project);
});
afterEach(() => k.close());

/** What `who` gets at `place`, once `done` says so. */
const given = (who: PagePerson, place: WorkspaceId, done: (now: Given) => boolean = () => true): Promise<Given> => {
	const caller: Caller = { kind: "person", person: who.person };
	return k.host.root(async (ctx) => {
		const { answers } = await ctx.get(Gives, { workspace: place, callerKey: callerKeyOf(caller) });
		return until(answers as { value: Given } & typeof answers, done as never, within("the answers", ctx));
	}, context);
};
/** Runs `run` with `place` held as `who` holds it. */
const inPlace = <T>(
	who: PiRoamPrincipal,
	place: WorkspaceId,
	run: (held: Reference<typeof Workspace>, ctx: Context) => Promise<T>,
): Promise<T> =>
	k.host.root(async (ctx) => run(await ctx.get(Workspace, { workspace: place }), ctx), context, { principal: who });

it("comes down from Global and from its project, and is theirs to read there", async () => {
	const everywhere = await k.thingIn(k.pi, "reviewer");
	const here = await k.thingIn(project, "builder");
	const now = await given(ann, project);
	assert.deepEqual(handleHere(now, everywhere), { handle: everywhere, name: "reviewer" });
	assert.deepEqual(handleHere(now, here), { handle: here, name: "builder" });
});

it("is gone where someone disabled it, and there alone", async () => {
	const other = await k.workspace(ids.session("01900000-0000-7000-8000-000000000002"));
	const handle = await k.thingIn(k.pi, "builder");
	await k.role(other, other, { kind: "person", person: ann.person }, "editor");
	await inPlace(ann, project, async (place, ctx) => {
		await withTicks(place, "hide")!.hideThing({ thing: handle, shown: false }, ctx);
	});
	assert.equal(handleHere(await given(ann, project, (now) => !(handle in now)), handle), undefined);
	assert.equal(handleHere(await given(ann, other), handle)?.name, "builder");
});

it("keeps its id through a rename", async () => {
	const handle = await k.thingIn(project, "builder");
	await k.things.rename({ thing: handle, name: "fixer" }, context);
	const now = await given(ann, project, (answers) => answers[handle]?.name === "fixer");
	assert.deepEqual(handleHere(now, handle), { handle, name: "fixer" });
	assert.equal(handleNamed(now, "builder"), undefined);
});

it("of two with one name, the nearest is meant", async () => {
	await k.thingIn(k.pi, "builder");
	const near = await k.thingIn(project, "builder");
	await k.thingIn(project, "builder");
	assert.equal(handleNamed(await given(ann, project), "builder")?.handle, near);
});

it("of two with one name in one place, the first one made is meant", () => {
	const here = { kind: HandleKind.name, name: "builder", depth: 0, ticks: ["read"] };
	const [first, later] = [ids.thing("0190-1", HandleKind), ids.thing("0190-2", HandleKind)];
	assert.equal(handleNamed({ [later]: here, [first]: here }, "builder")?.handle, first);
});

it("keeps its brief, each field changed alone", async () => {
	const model = { provider: "p" as never, model: ids.model("m"), thinking: "high" } as const;
	const handle = await k.thingIn(project, "builder", { instructions: "Small steps." });
	await k.holding(ann, project, handle, async (ref, ctx) => {
		await withTicks(ref, "edit")!.change({ model }, ctx);
		const brief = await until(ref.brief!, (now) => now.model !== null, within("the model", ctx));
		assert.deepEqual(brief, { instructions: "Small steps.", model });
		await withTicks(ref, "edit")!.change({ model: null, instructions: "" }, ctx);
		const empty = await until(ref.brief!, (now) => now.model === null, within("no model", ctx));
		assert.deepEqual(empty, { instructions: "", model: null });
	});
});

it("is read by a Viewer, changed by an Editor, and by agents only at Admin", async () => {
	const handle = await k.thingIn(project, "builder");
	const viewer = await k.person("Vic", project);
	await k.role(project, project, { kind: "person", person: viewer.person }, "viewer");
	const READ = ["brief", "read"];
	const EDIT = ["brief", "change", "edit", "read"];
	assert.deepEqual(await k.granted(viewer, project, handle), READ);
	assert.deepEqual(await k.granted(ann, project, handle), EDIT);
	assert.deepEqual(await k.granted(AGENTS, project, handle), READ);
	await k.role(project, project, { kind: "agent", session: SESSION }, "admin");
	assert.deepEqual(await k.granted(AGENTS, project, handle), EDIT);
});

it("is offered to an Editor to make, and to agents only at Admin", async () => {
	const makes = await inPlace(ann, project, async (place) => place.makes!.value);
	assert.ok(makes.includes(HandleKind.name));
	const agents = await inPlace(AGENTS, project, async (place) => place.makes!.value);
	assert.ok(agents.includes(ChannelKind.name));
	assert.ok(!agents.includes(HandleKind.name));
});
