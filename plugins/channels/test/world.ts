// What the page's tests start from: a project with a channel, people, and what is said in it.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type Ctx,
	type PiRoamPrincipal,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import type { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { pluginRepository } from "../../../shared/testing.ts";
import { type Brief, type ChannelId, ChannelKind, type HandleId, HandleKind } from "../contract.ts";
import { ChannelRow } from "../channel-row.ts";
import { ChannelStore } from "../store.ts";

export const PLUGINS = [await pluginRepository("channels"), TEST_MODEL_PROVIDER];

export async function world(server: TestServer, by: PagePerson) {
	const folder = await mkdtemp(join(tmpdir(), "channels-"));
	after(() => rm(folder, { recursive: true, force: true }));
	const maker = { kind: "person", person: by.person } as const;
	const asServer = <T>(run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) => server.host.root(run, context);
	const pi = await asServer(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx));
	const makeProject = (name: string): Promise<WorkspaceId> =>
		asServer(async (ctx) => {
			const input = { folder: ids.folder(folder) };
			return (
				await makeWorkspace(await ctx.get(Things, {}), Project, { workspace: pi, name, input, by: maker }, ctx)
			).workspace;
		});
	const makeChannel = (name: string, workspace: WorkspaceId): Promise<ChannelId> =>
		asServer(
			async (ctx) =>
				(await makeThing(await ctx.get(Things, {}), ChannelKind, { workspace, name, input: {}, by: maker }, ctx))
					.thing,
		);
	const makeHandle = (name: string, workspace: WorkspaceId, brief: Partial<Brief> = {}): Promise<HandleId> =>
		asServer(
			async (ctx) =>
				(await makeThing(await ctx.get(Things, {}), HandleKind, { workspace, name, input: brief, by: maker }, ctx))
					.thing,
		);
	/** A model provider in `workspace` whose models answer with `script`, one answer after the other. */
	const makeModels = (workspace: WorkspaceId, script: readonly string[] = ["Done."]) =>
		testModelProvider(server, { workspace, by, script }, context);
	const project = await makeProject("Webshop");
	const channel = await makeChannel("general", project);
	/** Posts as `as`, in the thread `root` or at the top level; answers the message's number. */
	const say = (
		said: string | readonly SendPart[],
		{ root = 0, to = channel, as = by }: { root?: number; to?: ChannelId; as?: PagePerson } = {},
	): Promise<number> =>
		asServer(async (ctx) => {
			const store = await ctx.get(ChannelStore, {});
			const n = await store.add(
				{
					channel: to,
					root,
					author: { kind: "person", person: as.person, name: as.name },
					kind: "said",
					parts: typeof said === "string" ? [said] : [...said],
					audience: "everyone",
					answer: null,
				},
				ctx,
			);
			await (await ctx.get(ChannelRow, {})).publish({ channel: to }, ctx);
			return n;
		});
	return { server, by, pi, project, channel, makeProject, makeChannel, makeHandle, makeModels, say, asServer };
}
