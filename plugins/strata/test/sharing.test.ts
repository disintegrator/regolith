// Real places, signed-in readers and live loss of grants. No model or worker is started for the session.
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	isChordError,
	until,
	withTicks,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner,
	type PagePerson,
	person,
	type TestServer,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { checkout, demo } from "../checkout.ts";
import { type BoardId, BoardKind, type Make } from "../contract.ts";
import { templateOf } from "../promotion-template.ts";

const repository = await pluginRepository("strata");
const folder = await realpath(await mkdtemp(join(tmpdir(), "strata-sharing-")));
let server: TestServer;
let maker: PagePerson;
let places: Record<"global" | "project" | "session", WorkspaceId>;

before(async () => {
	server = await testServer({ plugins: [repository] }, context);
	maker = await owner(server, context);
	const by = { kind: "person", person: maker.person } as const;
	places = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const global = await things.pi({}, ctx);
		const { workspace: project } = await makeWorkspace(
			things,
			Project,
			{ workspace: global, by, name: "Trial", input: { folder: ids.folder(folder) } },
			ctx,
		);
		const { workspace: session } = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace: project, by, name: "Run", input: {} },
			ctx,
		);
		return { global, project, session };
	}, context);
});
after(async () => {
	try {
		await server?.close(context);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});

// Make through the workspace as a signed-in person, not the server's privileged Things contract.
async function make(workspace: WorkspaceId, input: Make) {
	const client = await server.client(maker, context);
	return client.root(async (ctx) => {
		const place = await ctx.get(Workspace, { workspace });
		const { thing } = await place.makeThing!({ kind: BoardKind.name, name: "Trial board", input }, ctx);
		return thing as BoardId;
	}, context);
}

async function revoke(who: PagePerson, workspace: WorkspaceId, thing?: BoardId) {
	const store = await thingsStore(server.host, context);
	const by = { kind: "manual" } as const;
	await store.setRole(
		{
			workspace,
			...(thing && { thing }),
			party: { kind: "person", person: who.person },
			role: "none",
			source: by,
			by,
		},
		context,
	);
}
const forbidden = (error: unknown) => isChordError(error, "forbidden");

for (const scope of ["session", "project", "global"] as const) {
	it(`shares supplied ${scope} evidence down to a session viewer until the board grant is revoked`, async () => {
		const {
			definition: { binding: _, ...definition },
			marks,
		} = demo();
		const frames = { ...checkout(definition, false), version: `supplied-${scope}` };
		const thing = await make(places[scope], { publication: { definition, frames, marks: marks! } });
		const where = { workspace: places.session, thing };
		const guest = await person(server, { name: "Reader", in: [places.session], role: "viewer" }, context);
		const client = await server.client(guest, context);
		await client.root(async (ctx) => {
			const ref = await ctx.get(BoardKind.contract, where);
			const board = withTicks(ref, "read")!;
			const capture = board.manifest.value.latest!;
			assert.deepEqual((await board.capture({ capture }, ctx))?.frames, frames);
			assert.equal((await board.review({ capture }, ctx))?.anchors[0]?.note, marks![0]!.note);
			assert.equal(
				templateOf(board.manifest.value.definition, () => "Panel"),
				undefined,
			);
			assert.equal(board.comment, undefined);
			assert.equal(board.revise, undefined);
			const read = board.capture;
			await revoke(guest, places[scope], thing);
			await until(ref.state, ({ kind }) => kind !== "live", within(`loss of ${scope} evidence`, ctx));
			await assert.rejects(read({ capture }, ctx));
		}, context);
		await assert.rejects(
			client.root(async (ctx) => {
				await ctx.get(BoardKind.contract, where);
			}, context),
			forbidden,
		);
	});
}

it("promotes a session recipe to Project and Global without the source evidence or access to the original", async () => {
	const publication = demo();
	publication.definition.panels[0]!.title = "Private caption";
	publication.definition.scope.service = "private-service";
	const original = await make(places.session, { publication });
	const source = { workspace: places.session, thing: original };
	const signedIn = await server.client(maker, context);
	const { template, capture } = await signedIn.root(async (ctx) => {
		const board = withTicks(await ctx.get(BoardKind.contract, source), "read")!;
		const capture = board.manifest.value.latest!;
		assert.ok((await board.review({ capture }, ctx))?.anchors.length);
		const template = templateOf(board.manifest.value.definition, (_, i) => `Panel ${i + 1}`)!;
		assert.doesNotMatch(JSON.stringify(template), /private/i);
		return { template, capture };
	}, context);
	for (const workspace of [places.project, places.global]) {
		const thing = await make(workspace, { template });
		const guest = await person(server, { name: "Recipient", in: [workspace], role: "viewer" }, context);
		await revoke(guest, places.session);
		const client = await server.client(guest, context);
		await assert.rejects(
			client.root(async (ctx) => {
				await ctx.get(BoardKind.contract, source);
			}, context),
			forbidden,
		);
		await client.root(async (ctx) => {
			const board = withTicks(await ctx.get(BoardKind.contract, { workspace, thing }), "read")!;
			assert.deepEqual(board.manifest.value, {
				dashboard: true,
				supplyGeneration: 0,
				revision: 1,
				definition: template,
				captures: [],
				latest: null,
			});
			assert.equal(await board.capture({ capture }, ctx), null);
			assert.equal(await board.review({ capture }, ctx), null);
			const poll = board.poll;
			assert.ok((await poll({ base: 1 }, ctx)).snapshot);
			assert.equal(board.manifest.value.latest, null);
			assert.equal(board.freeze, undefined);
			await revoke(guest, workspace, thing);
			await until(board.state, ({ kind }) => kind !== "live", within("loss of promoted template", ctx));
			await assert.rejects(poll({ base: 1 }, ctx));
		}, context);
	}
});
