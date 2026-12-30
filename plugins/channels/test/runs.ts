// What the tests of runs start from: a real server with real session workers, a channel with a handle, and models that
// answer by a script. The plugin's own waits are short in it, so that a test needn't sit them out.
import { readdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	BACKGROUND_CONTEXT as context,
	type Ctx,
	type PiRoamPrincipal,
	type SessionId,
	until,
	uuidv7,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { mentionPart } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, type SendPart, type SessionSummary } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	owner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { pluginRepository } from "../../../shared/testing.ts";
import {
	type ChannelId,
	ChannelKind,
	type HandleId,
	HandleMention,
	type Message,
	type RunCard,
	Thread,
} from "../contract.ts";
import { world } from "./world.ts";

export const REPOSITORY = await pluginRepository("channels");
const QUIET = 150;
await writeFile(
	join(REPOSITORY, "plugins/channels/pace.ts"),
	[
		`QUIET_MS = ${QUIET}`,
		"LOOK_MS = 200",
		"DELIVERY_MS = 5000",
		"AGAIN_MS = [50, 100]",
		"ACCESS_MS = 2000",
		"TOOLS_MS = 2000",
	]
		.map((line) => `export const ${line};`)
		.join("\n"),
);

/** A script's answer that runs `code` in the agent's code mode. */
export const script = (code: string) => callAnswer("codemode", { code });
export const bash = (command: string) => callAnswer("bash", { command });

/** Pi's own plugins that channels' server side does without. A server of all of them takes longer to start. */
export const NOT_NEEDED: readonly string[] = (() => {
	const kept =
		"auth chrome coding control environments files harness layout mentions prompt providers runner secrets sessions sign-in things tools transcript".split(
			" ",
		);
	const folder = join(import.meta.dirname, "../../../node_modules/@earendil-works/pi-roam/plugins");
	return readdirSync(folder, { withFileTypes: true }).flatMap((each) =>
		each.isDirectory() && !kept.includes(each.name) ? [each.name] : [],
	);
})();

export async function runs({
	idleMs = 60_000,
	plugins = [] as readonly string[],
	leaveOut = [] as readonly string[],
} = {}) {
	let server = await testServer({ plugins: [REPOSITORY, TEST_MODEL_PROVIDER, ...plugins], idleMs, leaveOut }, context);
	const by = await owner(server, context);
	const w = await world(server, by);
	const as = async <T>(who: PiRoamPrincipal, run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> =>
		(await server.client(who, context)).root(run, context);
	const asServer = <T>(run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> => server.host.root(run, context);
	const held = (ctx: Ctx<PiRoamPrincipal>, channel: ChannelId, workspace = w.project) =>
		ctx.get(ChannelKind.contract, { workspace, thing: channel });
	/** A handle in the project whose model answers with `answers` in turn. */
	const handle = async (name: string, answers: readonly string[], instructions = ""): Promise<HandleId> => {
		const provider = await w.makeModels(w.project, answers);
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		return w.makeHandle(name, w.project, { instructions, model });
	};
	const at = (id: HandleId, label = "builder"): SendPart =>
		mentionPart(HandleMention, { workspace: w.project, thing: id }, label);
	/** What is done in one channel. */
	const inside = (channel: ChannelId) => {
		/** Posts as a person does, over their own link. */
		const post = (
			parts: readonly SendPart[],
			{ root = 0, who = by as PiRoamPrincipal, from = w.project } = {},
		): Promise<number> =>
			as(who, async (ctx) =>
				withTicks(await held(ctx, channel, from), "write")!.post(
					{ root, parts: [...parts], audience: "everyone" },
					ctx,
				),
			);
		/** The run of thread `root`, once `done`. */
		const run = (root: number, done: (card: RunCard) => boolean, what: string): Promise<RunCard> =>
			as(by, async (ctx) => {
				const { runs } = await held(ctx, channel);
				const found = (rows: readonly RunCard[]) => rows.find((card) => card.root === root);
				const { rows } = await until(
					runs!,
					(list) => {
						const card = found(list.rows);
						return card !== undefined && done(card);
					},
					within(what, ctx),
				);
				return found(rows)!;
			});
		const standing = (root: number, wanted: RunCard["standing"]) =>
			run(root, (card) => card.standing === wanted, `the run of thread ${root} to be ${wanted}`);
		/** Every standing of thread `root`'s run from now on, until `stop`. */
		const record = async (root: number) => {
			const seen: string[] = [];
			const end = Promise.withResolvers<void>();
			const ready = Promise.withResolvers<void>();
			const recording = as(by, async (ctx) => {
				const watch = await (await held(ctx, channel)).runs!.watch(ctx);
				const see = (rows: readonly RunCard[]) => {
					const card = rows.find((each) => each.root === root);
					if (card !== undefined && seen.at(-1) !== card.standing) seen.push(card.standing);
				};
				see(watch.value.rows);
				watch.start(async (call) => {
					if (call.kind === "value") see(call.value.rows);
				});
				ready.resolve();
				await end.promise;
				await watch.stop();
			});
			await ready.promise;
			return {
				seen,
				stop: async () => {
					end.resolve();
					await recording;
					return seen;
				},
			};
		};
		/** The replies of thread `root` as a page gets them, oldest first, once `done`. */
		const replies = (
			root: number,
			done: (rows: readonly Message[]) => boolean = () => true,
			what = "the replies",
		): Promise<Message[]> =>
			as(by, async (ctx) => {
				const thread = await ctx.get(Thread, { workspace: w.project, channel, root, screen: "test" });
				return (await until(thread.replies, ({ rows }) => done(rows), within(what, ctx))).rows.toReversed();
			});
		return { channel, post, run, standing, record, replies };
	};
	/** A channel of a test's own on the file's server. */
	const room = async (name = "room", place = w.project) => inside(await w.makeChannel(name, place));
	/** Writes in `session` itself, as a person does in its composer. */
	const type = (session: SessionId, words: string, who: PiRoamPrincipal = by) =>
		as(who, async (ctx) => {
			const place = await ctx.get(Workspace, { workspace: session });
			const { summary } = await until(place.activity!, (now) => now.summary !== null, within("a summary", ctx));
			const { main } = summary as SessionSummary;
			const feed = withTicks(await ctx.get(AgentConversation, { session, conversation: main }), "send")!;
			await feed.submit({ parts: [words], whenBusy: "steer", requestId: uuidv7() }, ctx);
		});
	/** The entries of `session`'s main conversation, oldest first. */
	const entries = (session: SessionId): Promise<EntryRecord[]> =>
		asServer(async (ctx) => {
			const place = await ctx.get(Workspace, { workspace: session });
			const { summary } = await until(place.activity!, (now) => now.summary !== null, within("a summary", ctx));
			const { main } = summary as SessionSummary;
			const feed = withTicks(await ctx.get(AgentConversation, { session, conversation: main }), "read")!;
			return (await feed.entries({ limit: 100 }, ctx)).items as EntryRecord[];
		});
	return {
		...w,
		by: by as PagePerson,
		as,
		asServer,
		held,
		handle,
		at,
		room,
		entries,
		type,
		server: () => server,
		restart: async () => {
			server = await server.restart(context);
		},
		close: () => server.close(context),
	};
}

export type Runs = Awaited<ReturnType<typeof runs>>;

/** The text the model reads of an entry. */
export function readBy(entry: EntryRecord | undefined): string {
	const content = entry?.model?.[0]?.content;
	if (content === undefined) return "";
	if (typeof content === "string") return content;
	return content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}
