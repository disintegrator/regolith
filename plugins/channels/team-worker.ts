// A team's seat on its session's worker: the tools of its role, what they read of Durable for the server, and what the
// server is told of the seat's work. Every session's worker asks once whether it has a seat, and does nothing more if not.
import {
	agentKind,
	agentTool,
	arr,
	awaitWithContext,
	BACKGROUND_CONTEXT,
	contribute,
	type Context,
	epochNow,
	type FacetHost,
	int,
	obj,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	SessionRequests,
	str,
	until,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, conversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	chord,
	type ConversationId,
	type Cursor,
	defineExtension,
	type EntryId,
	type EntryRecord,
	GenerationTask,
	hook,
	InboxDoc,
	LiveDoc,
	type Tx,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	HarnessPlugins,
	type OpenHarness,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { StopsDoc } from "@earendil-works/pi-roam/v1/worker/sessions";
import * as Stream from "effect/Stream";
import { fromRoam, runRoam } from "../../shared/roam.ts";
import { valuesOf } from "../../shared/watching.ts";
import { channelsPlugin } from "./plugin.ts";
import { guideFor } from "./seat-guide.ts";
import { Batch, FacilitatorBrief, MemberBrief, type Proof, type Role, SeatDesk, WakeEntry } from "./team-own.ts";

/** What a tool has: its conversation, and a commit to read all of it at once. */
type Reader = {
	readonly conversationId: ConversationId;
	commit(read: (tx: Tx) => Promise<undefined>, context: Context): Promise<unknown>;
};
type Heard = Proof["heard"][number];

/**
 * An input from outside the team; undefined: none, or the seat's own doing (a helper's report, an answered request).
 * `where`: the helper it was said to; "": the seat itself.
 */
function heardIn(
	entry: { readonly kind: string; readonly data?: unknown } | undefined,
	id: number,
	where: string,
): Heard | undefined {
	const author = inputAuthor(entry);
	if (author === undefined || entry?.kind === WakeEntry.kind) return undefined;
	const to = where === "" ? "" : ` to its helper ${where}`;
	switch (author.kind) {
		case "person":
		case "agent":
			return { entry: id, by: author.kind, who: `${author.name}${to}` };
		case "plugin":
			return { entry: id, by: "plugin", who: `${author.plugin}${to}` };
		default:
			return undefined;
	}
}

/** The seat's helpers, by their conversations. What is said to one of them steers the seat's work as well. */
type Helpers = ReadonlyMap<ConversationKey, string>;

async function proofOf(api: Reader, helpers: Helpers, heardUpTo: number, context: Context): Promise<Proof> {
	const id = api.conversationId;
	let first: EntryId | undefined;
	let stops = 0;
	const queued: (Heard | undefined)[] = [];
	const found: EntryRecord[] = [];
	const helped: EntryRecord[] = [];
	const names = new Map<ConversationId, string>();
	// All of it in one commit: entries are numbered through the whole session, so one mark is good for every conversation.
	await api.commit(async (tx) => {
		first = (await tx.doc(LiveDoc, id)).run?.first;
		stops = (await tx.doc(StopsDoc, id)).count;
		const read = async (conversation: ConversationId, from: number, where: string, into: EntryRecord[]) => {
			for (const item of (await tx.doc(InboxDoc, conversation)).items)
				if (item.mode !== "write") queued.push(heardIn(item.entry, 0, where));
			for (let cursor: Cursor | undefined; ;) {
				const query = {
					conversationId: conversation,
					minEntryId: Math.max(1, from) as EntryId,
					order: "ascending",
				} as const;
				const { items, next } = await tx.scanEntries(query, 100, cursor);
				into.push(...items);
				if (next === undefined) return;
				cursor = next;
			}
		};
		await read(id, Math.min(first ?? heardUpTo + 1, heardUpTo + 1), "", found);
		for (const [key, name] of helpers) {
			names.set(conversationId(key), name);
			await read(conversationId(key), heardUpTo + 1, name, helped);
		}
		return undefined;
	}, context);
	// A forked helper begins with what the seat itself read: those entries are the seat's.
	const byHelpers = helped.flatMap((entry) => {
		const name = names.get(entry.conversationId);
		return name === undefined ? [] : [heardIn(entry, entry.id, name)];
	});
	return {
		conversation: conversationKey(id),
		stops,
		heard: [
			...found.filter((entry) => entry.id > heardUpTo).map((entry) => heardIn(entry, entry.id, "")),
			...byHelpers,
			...queued,
		].filter((each) => each !== undefined),
		upTo: Math.max(heardUpTo, found.at(-1)?.id ?? 0, ...byHelpers.map((each) => each?.entry ?? 0)),
		wakes: found
			.filter(({ id: entry, kind }) => kind === WakeEntry.kind && first !== undefined && entry >= first)
			// The plugin's own data, under the harness's mark (`drawnInput`).
			.map(({ data }) => (data as { drawn: Proof["wakes"][number] }).drawn),
	};
}

const WORK = { work: int(), attempt: int() };
const STATE = obj({ state: str() });
const SEAT = channelsPlugin.id("seat");
const namespace = { name: agentKind(SEAT), description: "Your seat in a team: get your work, and hand it in." };

type Desk = <A>(call: (desk: Reference<typeof SeatDesk>, ctx: Context) => Promise<A>, context: Context) => Promise<A>;
type Prove = (api: Reader, context: Context) => Promise<Proof>;

/** The tools of a role, and how to use them. `isMain`: whether a conversation is the session's main one. */
function seatTools(role: Role, desk: Desk, prove: Prove, isMain: (conversation: ConversationId) => boolean) {
	const own = { namespace, scope: "main" } as const;
	const claim = {
		...own,
		name: agentTool(SEAT, "claim"),
		description: "Gets what waits for you in your team, or again what you have.",
		parameters: obj({}),
	};
	const got = async (api: Reader, context: Context) => {
		const proof = await prove(api, context);
		return desk((seat, ctx) => seat.claim(proof, ctx), context);
	};
	const member = [
		defineTool({
			...claim,
			structuredOutputSchema: MemberBrief,
			execute: async (_args, api, context) => {
				const { work, attempt, brief, check, writes, given, duplicate } = await got(api, context);
				return answered({ work, attempt, brief, check, writes, given, duplicate });
			},
		}),
		defineTool({
			...own,
			name: agentTool(SEAT, "submit"),
			description:
				"Hands in the result of your work, word for word. Answers `submitted`, or `held` or `aside`: it is kept for a " +
				"person to look at. Either way your part is done.",
			parameters: obj({ ...WORK, result: str({ min: 1 }) }),
			structuredOutputSchema: STATE,
			replay: "safe",
			execute: async (args, api, context) => {
				const proof = await prove(api, context);
				return answered(await desk((seat, ctx) => seat.submit({ proof, ...args }, ctx), context));
			},
		}),
		defineTool({
			...own,
			name: agentTool(SEAT, "block"),
			description: "Says `why` you can't do your work: what is missing, and what you found until then.",
			parameters: obj({ ...WORK, why: str({ min: 1 }) }),
			structuredOutputSchema: STATE,
			execute: async (args, api, context) => {
				const proof = await prove(api, context);
				return answered(await desk((seat, ctx) => seat.block({ proof, ...args }, ctx), context));
			},
		}),
	];
	const facilitator = [
		defineTool({
			...claim,
			structuredOutputSchema: FacilitatorBrief,
			execute: async (_args, api, context) => {
				const { work, attempt, goal, brief, given, said, members, duplicate } = await got(api, context);
				return answered({ work, attempt, goal, brief, given, said, members, duplicate });
			},
		}),
		defineTool({
			...own,
			name: agentTool(SEAT, "assign"),
			description:
				"Gives work to members, each named as `claim` gave it: `steps` at once, then `next` (or null) by itself with all " +
				'their results. `check` names the check a step does ("" for none).',
			parameters: Batch,
			structuredOutputSchema: obj({ works: arr(int()) }),
			execute: async (args, api, context) => {
				const proof = await prove(api, context);
				return answered(await desk((seat, ctx) => seat.assign({ proof, ...args }, ctx), context));
			},
		}),
	];
	return defineExtension({
		name: channelsPlugin.id("seat"),
		tools: [...(role === "facilitator" ? facilitator : []), ...(role === "member" ? member : [])],
		// Its helpers have none of it.
		sections: [
			{
				key: "team-seat",
				render: ({ conversationId: its }) => (isMain(its) ? guideFor(role) : undefined),
			},
		],
	});
}

export function serveTeamWorker(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, channelsPlugin.id("seat"), (self) => {
		const { session } = self.registry(WorkerRuntime).value;
		const harness = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const mine = self.get(SeatDesk, { session });
		const requests = self.get(SessionRequests, { session });
		const desk: Desk = (call, context) =>
			chord(async (ctx) => call(await ctx.get(SeatDesk, { session }), ctx), context);
		let role: Role | undefined;
		let heardUpTo = 0;
		let isHere = false;
		const prove: Prove = (api, context) => proofOf(api, helpersOf(settings.value), heardUpTo, context);
		const isMain = (conversation: ConversationId) =>
			settings.value?.known === true && conversationId(settings.value.main) === conversation;
		/** The server said whether there is a seat, and a seat's tools are there. */
		const known = Promise.withResolvers<void>();
		// Before Pi takes up a run that the worker before this one left: such a run waits for the tools of its role.
		const first = defineExtension({
			name: channelsPlugin.id("seat-known"),
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async (_request, _api, context) => {
						await awaitWithContext(known.promise, context);
						return undefined;
					},
				}),
			],
		});
		const installed = self.writable<readonly ReturnType<typeof defineExtension>[]>([first]);
		self.contribute(HarnessPlugins, installed);
		self.on(mine.seat, async ({ value }, ctx) => {
			heardUpTo = value?.heardUpTo ?? heardUpTo;
			const now = value === null || value.retired ? undefined : value.role;
			if (value !== null && !isHere) {
				isHere = true;
				// Never answered while this worker is there: it ends with the worker's link.
				mine.here(BACKGROUND_CONTEXT).catch(() => {});
			}
			if (now === role) return known.resolve();
			role = now;
			installed.set(now === undefined ? [first] : [first, seatTools(now, desk, prove, isMain)]);
			if (now === undefined) return;
			const open = await until(harness, (its) => its !== undefined, ctx);
			await open!.ready(ctx);
			known.resolve();
			await mine.installed(ctx);
		});
		const watched = valuesOf(harness).pipe(
			Stream.switchMap((open) =>
				open === undefined ? Stream.empty : Stream.map(valuesOf(open.active), (active) => ({ open, active })),
			),
			Stream.zipLatest(valuesOf(mine.seat)),
			Stream.filter(([, seat]) => seat !== null),
			Stream.runForEach(([{ open, active }]) => fromRoam((ctx) => told(open, active, mine, requests, ctx))),
		);
		self.onLive((ctx) =>
			runRoam(watched, ctx).catch((error: unknown) => {
				if (ctx.abortSignal?.aborted !== true)
					reportError(`channels: what the seat of ${session} does`, error, ctx);
			}),
		);
	});
}

function helpersOf(settings: SessionSettings | undefined | null): Helpers {
	const all = settings?.known === true ? [...settings.conversations] : [];
	return new Map(all.flatMap(([key, { name }]) => (name === undefined ? [] : [[key, name] as const])));
}

/** Tells the server what the seat does, what it waits for, and its Stops. */
async function told(
	open: OpenHarness,
	active: boolean,
	desk: Pick<Reference<typeof SeatDesk>, "tell">,
	requests: Pick<Reference<typeof SessionRequests>, "page">,
	ctx: Context,
) {
	const { id } = await open.durable.root(ctx);
	const seen = await open.durable.commit(
		async (tx) => ({
			stops: (await tx.doc(StopsDoc, id)).count,
			waits: (await tx.doc(LiveDoc, id)).run !== undefined,
		}),
		ctx,
	);
	const { rows } = await requests.page({ closed: false, limit: 100 }, ctx);
	const now = active ? "running" : seen.waits ? "parked" : "idle";
	await desk.tell({ now, asks: rows.map(({ type }) => type), stops: seen.stops, at: epochNow() }, ctx);
}
