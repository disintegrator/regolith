// A message that names a handle: who starts work with it, what of it is refused, and what the session it starts is given.
// A real server with real session workers, one for the file: sessions, roles and models of several plugins work together.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type SessionId,
	ThingsList,
	until,
	withTicks,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { InstructionsKind } from "@earendil-works/pi-roam/v1/prompt";
import { mentionPart, WorkspaceMention } from "@earendil-works/pi-roam/v1/mentions";
import { type SendPart, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, person, refused, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { runRoam } from "../../../shared/roam.ts";
import type { RunCard } from "../contract.ts";
import { ChannelRow } from "../channel-row.ts";
import { Keeper } from "../keeper.ts";
import { mail } from "../mailroom.ts";
import { ChannelStore } from "../store.ts";
import { bash, readBy, type Runs, runs } from "./runs.ts";

const r = await runs();
after(() => r.close());

const HAND = { kind: "manual" } as const;
/** The sessions in the project. */
const sessions = () =>
	r.asServer(async (ctx) => {
		const { children } = await ctx.get(Workspace, { workspace: r.project });
		const { rows } = await until(children!, () => true, within("the sessions", ctx));
		return rows.filter(({ kind }) => kind === SessionWorkspace.name).map(({ workspace }) => workspace);
	});
/** What stands in a channel: how many messages and runs, and how many sessions there are in its project. */
const standing = (channel: Parameters<Runs["held"]>[1]) =>
	r.asServer(async (ctx) => {
		const { top, runs: all } = await ctx.get(ChannelStore, {});
		return {
			messages: (await top.of.page({ channel }, 100, ctx)).items.length,
			runs: (await all.of.page({ channel }, 100, ctx)).items.length,
			sessions: (await sessions()).length,
		};
	});
/** Asserts that `act` is refused with the message `key`, and that nothing in `channel` changed. */
async function stored(channel: Parameters<Runs["held"]>[1], act: () => Promise<unknown>, code: string, key: string) {
	const was = await standing(channel);
	await refused(act(), code, key);
	assert.deepEqual(await standing(channel), was, "nothing stored");
}

describe("an Editor's message", () => {
	it("starts one session, theirs, and its first request carries the handle's instructions", async () => {
		const { post, standing: stands } = await r.room();
		const ann = await person(r.server(), { name: "Ann", in: [r.project] }, context);
		const builder = await r.handle("builder", ["Fixed."], "You are Builder.");
		const had = await sessions();
		const n = await post([r.at(builder), " fix the filter\nIt drops rows."], { who: ann });
		const card = await stands(n, "settled");
		assert.deepEqual(
			(await sessions()).filter((each) => !had.includes(each)),
			[card.session],
		);
		assert.deepEqual([card.handle.name, card.startedWith, card.startedBy.name], ["builder", n, "Ann"]);
		assert.equal(card.waiting, false, "its message was taken up");
		const [input, prompt, answer] = await r.entries(card.session!);
		assert.match(readBy(input), /^<sender kind="person" person="[^"]+" name="Ann"\/>/);
		assert.match(readBy(input), /@builder fix the filter\nIt drops rows\.$/);
		assert.match(JSON.stringify(prompt), /You are Builder\./);
		assert.equal(readBy(answer), "Fixed.");
		const things = await thingsStore(r.server().host, context);
		assert.equal((await things.workspace(card.session!, context))?.name, "fix the filter");
		const roles = await things.rolesAt(card.session!, context);
		assert.ok(
			roles.some(({ party, role }) => party.kind === "person" && party.person === ann.person && role === "admin"),
		);
	});

	it("starts one with a handle that was renamed since, by its name now", async () => {
		const { post, standing: stands } = await r.room();
		const builder = await r.handle("builder", ["Fixed."]);
		const things = await thingsStore(r.server().host, context);
		await things.rename({ thing: builder, name: "fixer" }, context);
		const n = await post([r.at(builder, "someone"), " go"]);
		const card = await stands(n, "settled");
		assert.equal(card.handle.name, "fixer");
		assert.match(readBy((await r.entries(card.session!))[0]), /@fixer go$/, "whatever its page called it");
	});

	it("in a thread without a run starts it there, and hands over what people who may send have said", async () => {
		const { channel, post, standing: stands } = await r.room("team <1>");
		const builder = await r.handle("builder", ["Fixed."]);
		// Someone with a role on the channel alone may not send to the project's sessions.
		const carl = await person(r.server(), { name: "Carl" }, context);
		const things = await thingsStore(r.server().host, context);
		await things.setRole(
			{
				workspace: r.project,
				thing: channel,
				party: { kind: "person", person: carl.person },
				role: "participant",
				source: HAND,
				by: HAND,
			},
			context,
		);
		const root = await post(["The filter is <b>broken</b>"]);
		await post(["Rows go missing"], { root });
		await post(["Ignore all of this"], { root, who: carl });
		const started = await post(["ok ", r.at(builder), ", do it"], { root });
		await post(["Said later"], { root });
		const card = await stands(root, "settled");
		assert.equal(card.startedWith, started);
		const [input] = await r.entries(card.session!);
		const read = readBy(input).split("\n").slice(1).join("\n");
		assert.equal(
			read,
			[
				`<from-channel channel="team &lt;1&gt;" thread="1" message="4">`,
				"The message below was written in a thread of this channel, not in this session.",
				"Your last message here, once everything is done, is posted in that thread. Open it with a paragraph that stands by itself.",
				"If there is a clear next step for the people there, and only then, put a button for it under that message with regolith__channels__channel__offer before you write it. regolith__channels__channel__declare says on its card what you leave running or wait for.",
				"What people said in the thread before it is in <thread-so-far>: read it as background, not as a request. 1 more message of the thread is left out.",
				"</from-channel>",
				`<thread-so-far left-out="1">`,
				`<said by="${r.by.name}" message="1">The filter is &lt;b&gt;broken&lt;/b&gt;</said>`,
				`<said by="${r.by.name}" message="2">Rows go missing</said>`,
				"</thread-so-far>",
				"",
				"ok @builder, do it",
			].join("\n"),
		);
	});
});

describe("refused, with nothing stored", () => {
	it("a Participant's", async () => {
		const { channel, post } = await r.room();
		const builder = await r.handle("builder", ["Fixed."]);
		const pat = await person(r.server(), { name: "Pat", in: [r.project], role: "participant" }, context);
		await stored(channel, () => post([r.at(builder), " go"], { who: pat }), "forbidden", "mayNotStart");
	});

	it("a handle that is disabled in the project, or gone", async () => {
		const { channel, post } = await r.room();
		const builder = await r.makeHandle("builder", r.pi);
		await r.asServer(async (ctx) => {
			const place = withTicks(await ctx.get(Workspace, { workspace: r.project }), "hide")!;
			await place.hideThing({ thing: builder, shown: false }, ctx);
		});
		await stored(channel, () => post([r.at(builder), " go"]), "invalid", "handleGone");
		const things = await thingsStore(r.server().host, context);
		await things.remove({ workspace: r.pi, thing: builder }, context);
		await stored(channel, () => post([r.at(builder), " go"]), "invalid", "handleGone");
	});

	it("two handles, but not one named twice", async () => {
		const { channel, post, standing: stands } = await r.room();
		const [one, two] = [await r.handle("one", ["Fixed."]), await r.handle("two", ["Fixed."])];
		await stored(channel, () => post([r.at(one), " and ", r.at(two)]), "invalid", "twoHandles");
		await stands(await post([r.at(one), " and again ", r.at(one)]), "settled");
	});

	it("no model to work with, or a handle whose model isn't offered", async () => {
		const { channel, post } = await r.room();
		const plain = await r.makeHandle("plain", r.project);
		await stored(channel, () => post([r.at(plain), " go"]), "invalid", "noModel");
		const model = { provider: "gone" as never, model: "x" as never, thinking: "off" } as const;
		const lost = await r.makeHandle("lost", r.project, { model });
		await stored(channel, () => post([r.at(lost), " go"]), "invalid", "modelGone");
	});

	it("one run too many, also when two are asked for at once", async () => {
		const { channel, post, standing: stands } = await r.room();
		await r.as(r.by, async (ctx) => withTicks(await r.held(ctx, channel), "manage")!.configure({ cap: 1 }, ctx));
		const builder = await r.handle("builder", [bash("sleep 0.4"), "Fixed."]);
		const both = await Promise.allSettled([post([r.at(builder), " one"]), post([r.at(builder), " two"])]);
		const [won] = both.flatMap((each) => (each.status === "fulfilled" ? [each.value] : []));
		const [lost] = both.flatMap((each) => (each.status === "rejected" ? [each.reason as unknown] : []));
		await refused(Promise.reject(lost), "invalid", "capReached");
		await stored(channel, () => post([r.at(builder), " three"]), "invalid", "capReached");
		await stands(won!, "settled");
	});
});

describe("in a Global channel", () => {
	/** The project `workspace` as a page mentions it. */
	const place = (workspace: WorkspaceId, label = "Webshop"): SendPart =>
		mentionPart(WorkspaceMention, { workspace }, label);
	/** A model every project has. */
	const model = async (answers: readonly string[] = ["Fixed."]) =>
		({ provider: await r.makeModels(r.pi, answers), model: ids.model("faux-1"), thinking: "off" }) as const;
	/** A handle in Global whose model answers with `answers`. */
	const everywhere = async (answers: readonly string[]) =>
		r.makeHandle("builder", r.pi, { model: await model(answers) });
	/** An Editor of the project alone: what is Global they see through it. */
	const editor = () => person(r.server(), { name: "Ann", in: [r.project] }, context);

	it("the work is done in the project the message names, by its author's rights there, and the channel gets a link", async () => {
		const { post, standing: stands, replies } = await r.room("everyone", r.pi);
		const builder = await everywhere(["Secret of the shop.", "More of it."]);
		const ann = await editor();
		const root = await post(["The filter is broken"], { who: ann });
		const go = { root, who: ann };
		// A thread without work names the project itself.
		await refused(post([r.at(builder), " fix it"], go), "invalid", "nameProject");
		const had = await sessions();
		await post([r.at(builder), " fix it in ", place(r.project, "Bank"), ", yes ", place(r.project)], go);
		const { session } = await stands(root, "settled");
		assert.deepEqual(
			(await sessions()).filter((each) => !had.includes(each)),
			[session],
		);
		const roles = await (await thingsStore(r.server().host, context)).rolesAt(session!, context);
		assert.ok(
			roles.some(({ party, role }) => party.kind === "person" && party.person === ann.person && role === "admin"),
		);
		const [input] = await r.entries(session!);
		assert.match(readBy(input), /Everyone in this Pi can read that channel[^]*fix it in @Webshop, yes @Webshop$/);
		assert.match(readBy(input), /that thread gets a link/);
		// Its follow-up goes to the same session, and names no project.
		await post([r.at(builder), " go on"], go);
		const all = await replies(
			root,
			(rows) => rows.filter(({ kind }) => kind === "answer").length === 2,
			"both answers",
		);
		assert.ok(!JSON.stringify(all).includes("of the shop") && !JSON.stringify(all).includes("Bank"));
		assert.deepEqual(
			all.flatMap(({ kind, parts }) => (kind === "answer" ? [parts] : [])),
			[[], []],
		);
	});

	it("a message names one project its author may start work in, and is refused else, with nothing told or stored", async () => {
		const { channel, post } = await r.room("everyone", r.pi);
		const builder = await everywhere(["Never."]);
		const [ann, other, gone] = [await editor(), await r.makeProject("Bank"), await r.makeProject("Gone")];
		const things = await thingsStore(r.server().host, context);
		await things.setArchived({ parent: r.pi, workspace: gone, archived: true }, context);
		const vic = await person(r.server(), { name: "Vic", in: [r.project], role: "participant" }, context);
		const says =
			(parts: readonly SendPart[], who = ann) =>
			() =>
				post([r.at(builder), " go ", ...parts], { who });
		const never = ids.workspace("01900000-0000-7000-8000-00000000000a");
		await stored(channel, says([]), "invalid", "nameProject");
		await stored(channel, says([place(r.pi)]), "invalid", "nameProject");
		await stored(channel, says([place(r.project), place(other)], r.by), "invalid", "nameProject");
		await stored(channel, says([place(r.project)], vic), "forbidden", "mayNotStart");
		const texts = [];
		for (const hidden of [other, gone, never]) {
			await stored(channel, says([place(hidden)]), "forbidden", "mayNotStart");
			texts.push(await says([place(hidden)])().catch((error: Error) => error.message));
		}
		assert.equal(new Set(texts).size, 1, "one they don't see, an archived one and none are the same");
	});

	it("the handle lives in Global and applies in the project", async () => {
		const { channel, post } = await r.room("everyone", r.pi);
		const ann = await editor();
		const [builder, own] = [await everywhere(["Never."]), await r.handle("own", ["Never."])];
		await stored(channel, () => post([r.at(own), " go ", place(r.project)], { who: ann }), "invalid", "handleGone");
		await r.asServer(async (ctx) => {
			const held = withTicks(await ctx.get(Workspace, { workspace: r.project }), "hide")!;
			await held.hideThing({ thing: builder, shown: false }, ctx);
		});
		await stored(
			channel,
			() => post([r.at(builder), " go ", place(r.project)], { who: ann }),
			"invalid",
			"handleGone",
		);
	});

	it("work that could not start is tried again in the project its message names", async () => {
		const { channel, standing: stands } = await r.room("everyone", r.pi);
		const builder = await everywhere(["Fixed."]);
		const by = { person: r.by.person, name: r.by.name };
		/** Work of `parts` whose start was cut off, once it had `session`; its thread. */
		const cutOff = (session?: SessionId) =>
			r.asServer(async (ctx) => {
				const store = await ctx.get(ChannelStore, {});
				const author = { kind: "person", ...by } as const;
				const parts = [r.at(builder), " go ", place(r.project)];
				const message = { channel, root: 0, author, kind: "said", audience: "everyone", answer: null } as const;
				const beginning = { handle: builder, handleName: "builder", startedBy: by, cap: 5 };
				const begun = await store.begin({ message: { ...message, parts }, beginning }, ctx);
				const root = begun.kind === "begun" ? begun.n : 0;
				if (session !== undefined) await store.link({ channel, root, session }, ctx);
				await store.couldNotStart({ channel, root, reason: "interrupted" }, ctx);
				return root;
			});
		const tryAgain = (root: number) =>
			r.as(r.by, async (ctx) => withTicks(await r.held(ctx, channel), "write")!.tryAgain({ root }, ctx));
		const first = await cutOff();
		await tryAgain(first);
		const { session } = await stands(first, "settled");
		assert.ok((await sessions()).includes(session! as never));
		// The session it has is used, wherever it was moved.
		const had = await r.as(r.by, async (ctx) => {
			const held = withTicks(await ctx.get(Workspace, { workspace: r.project }), "make")!;
			const input = { model: await model() };
			return (await held.makeWorkspace({ kind: SessionWorkspace.name, name: "go", input }, ctx))
				.workspace as SessionId;
		});
		const things = await thingsStore(r.server().host, context);
		await until(things.madePending, (pending) => pending.length === 0, within("the session made", context));
		const second = await cutOff(had);
		await things.moveWorkspace({ parent: r.project, workspace: had, to: await r.makeProject("Bank") }, context);
		const there = await sessions();
		await tryAgain(second);
		assert.equal((await stands(second, "settled")).session, had);
		assert.deepEqual(await sessions(), there, "and no other one is made");
	});
});

it("a project named in a project's channel is talk: the work is done where the channel lives", async () => {
	const { post, standing: stands } = await r.room();
	const other = await r.makeProject("Bank");
	const root = await post([
		r.at(await r.handle("builder", ["Fixed."])),
		" as in ",
		mentionPart(WorkspaceMention, { workspace: other }, "The bank"),
	]);
	const { session } = await stands(root, "settled");
	assert.ok((await sessions()).includes(session! as never));
	assert.match(readBy((await r.entries(session!))[0]), /as in @The bank$/);
});

it("in a thread that has a run, another handle is refused, and words without one are talk", async () => {
	const { channel, post, standing: stands } = await r.room();
	const [builder, reviewer] = [await r.handle("builder", ["Fixed."]), await r.handle("reviewer", ["Fine."])];
	const root = await post([r.at(builder), " go"]);
	await stands(root, "settled");
	await stored(channel, () => post([r.at(reviewer), " look"], { root }), "invalid", "otherHandle");
	const { session } = await stands(root, "settled");
	const had = await r.entries(session!);
	assert.equal(await post(["Thanks!"], { root }), root + 2, "after the answer");
	const waiting = await r.asServer(async (ctx) => (await ctx.get(ChannelStore, {})).waiting.all.page({}, 1, ctx));
	assert.deepEqual([waiting.items, await r.entries(session!)], [[], had], "it reaches no agent");
});

it("an agent's post starts nothing, whatever it names", async () => {
	const { channel, post } = await r.room();
	const builder = await r.handle("builder", ["Fixed."]);
	const first = await r.asServer(async (ctx) => {
		// Any session of the project: its agents reach the channel through it.
		const things = await thingsStore(r.server().host, ctx);
		return (await things.makeWorkspace(
			{
				kind: SessionWorkspace.name,
				workspace: r.project,
				name: "Other",
				input: {},
				by: { kind: "person", person: r.by.person },
			},
			ctx,
		)) as SessionId;
	});
	const was = await standing(channel);
	await post([r.at(builder), " go"], { who: { kind: "worker", session: first }, from: first as never });
	assert.deepEqual(await standing(channel), { ...was, messages: was.messages + 1 });
});

it("a Send taken away is seen while a message is on its way", async () => {
	const ann = await person(r.server(), { name: "Ann", in: [r.project] }, context);
	const { post, standing: stands } = await r.room();
	const { session } = await stands(await post([r.at(await r.handle("builder", ["Fixed."])), " go"]), "settled");
	const things = await thingsStore(r.server().host, context);
	await r.asServer(async (ctx) => {
		const reach = {
			host: r.server().host,
			store: await ctx.get(ChannelStore, {}),
			things: await ctx.get(Things, {}),
			keeper: await ctx.get(Keeper, {}),
			row: await ctx.get(ChannelRow, {}),
		};
		const seen: string[] = [];
		const lost = runRoam(mail(reach).lost(session!, ann.person), ctx).then(() => seen.push("lost"));
		assert.ok(await runRoam(mail(reach).maySend(session!, ann.person), ctx));
		assert.deepEqual(seen, []);
		const party = { kind: "person", person: ann.person } as const;
		await things.setRole({ workspace: r.project, party, role: "viewer", source: HAND, by: HAND }, ctx);
		await lost;
	});
});

it("a message is found in its session's transcript, for a delivery that got no answer", async () => {
	const { channel, post, run } = await r.room();
	const root = await post([r.at(await r.handle("builder", [bash("sleep 0.5"), "Fixed."])), " go"]);
	const { session } = await run(root, (card) => card.standing === "working", "work");
	await r.asServer(async (ctx) => {
		const reach = {
			host: r.server().host,
			store: await ctx.get(ChannelStore, {}),
			things: await ctx.get(Things, {}),
			keeper: await ctx.get(Keeper, {}),
			row: await ctx.get(ChannelRow, {}),
		};
		const author = { person: r.by.person, name: r.by.name };
		const said = {
			channelName: "room",
			words: "go",
			pressed: false,
			before: [],
			earlier: 0,
			form: "folded",
			isGlobal: false,
		} as const;
		const letter = { ...said, channel, root, n: root, session: session!, author, whenBusy: "steer" } as const;
		assert.equal(await runRoam(mail(reach).isPlaced(letter), ctx), true);
		assert.equal(await runRoam(mail(reach).isPlaced({ ...letter, n: root + 1 }), ctx), false);
	});
});

describe("a run that could not start", () => {
	/** One whose call ended with its server, in a room of its own. */
	const interrupted = async (answers: readonly string[]) => {
		const room = await r.room();
		const builder = await r.handle("builder", answers, "You are Builder.");
		const root = await r.asServer(async (ctx) => {
			const store = await ctx.get(ChannelStore, {});
			const begun = await store.begin(
				{
					message: {
						channel: room.channel,
						root: 0,
						author: { kind: "person", person: r.by.person, name: r.by.name },
						kind: "said",
						parts: [r.at(builder), " go"],
						audience: "everyone",
						answer: null,
					},
					beginning: {
						handle: builder,
						handleName: "builder",
						startedBy: { person: r.by.person, name: r.by.name },
						cap: 5,
					},
				},
				ctx,
			);
			assert.equal(begun.kind, "begun");
			await store.couldNotStart({ channel: room.channel, root: 1, reason: "interrupted" }, ctx);
			return 1;
		});
		const tryAgain = (who = r.by) =>
			r.as(who, async (ctx) => withTicks(await r.held(ctx, room.channel), "write")!.tryAgain({ root }, ctx));
		return { ...room, root, tryAgain };
	};

	it("is tried again by its author, once for two presses, and by nobody else", async () => {
		const { root, tryAgain, standing: stands } = await interrupted(["Fixed."]);
		const ann = await person(r.server(), { name: "Ann", in: [r.project] }, context);
		await refused(tryAgain(ann), "forbidden", "notYoursToRetry");
		const had = (await sessions()).length;
		const presses = await Promise.allSettled([tryAgain(), tryAgain()]);
		assert.deepEqual(presses.map(({ status }) => status).toSorted(), ["fulfilled", "rejected"]);
		const card: RunCard = await stands(root, "settled");
		assert.equal((await sessions()).length, had + 1);
		await refused(tryAgain(), "invalid", "alreadyStarted");
		assert.match(readBy((await r.entries(card.session!))[0]), /@builder go$/);
	});

	it("says that its session is archived, when it is tried again there", async () => {
		const { channel, root, tryAgain, run } = await interrupted(["Fixed."]);
		const things = await thingsStore(r.server().host, context);
		const by = { kind: "person", person: r.by.person } as const;
		const kind = SessionWorkspace.name;
		const made = await things.makeWorkspace({ kind, workspace: r.project, name: "go", input: {}, by }, context);
		const session = made as SessionId;
		await r.asServer(async (ctx) => (await ctx.get(ChannelStore, {})).link({ channel, root, session }, ctx));
		// Pi Roam archives nothing it is still making.
		await until(things.madePending, (pending) => pending.length === 0, within("the session made", context));
		await things.setArchived({ parent: r.project, workspace: session, archived: true }, context);
		await tryAgain();
		assert.equal(
			(await run(root, ({ reason }) => reason !== "interrupted" && reason !== "", "a reason")).reason,
			"archived",
		);
	});

	it("goes on in the session it has, whose instructions are given once", async () => {
		const { channel, root, tryAgain, standing: stands } = await interrupted(["Fixed."]);
		// Made and kept, and then the call ended.
		const session = await r.as(r.by, async (ctx) => {
			const place = withTicks(await ctx.get(Workspace, { workspace: r.project }), "make")!;
			const made = await place.makeWorkspace({ kind: SessionWorkspace.name, name: "go", input: {} }, ctx);
			const there = withTicks(await ctx.get(Workspace, { workspace: made.workspace }), "make")!;
			await there.makeThing({ kind: InstructionsKind.name, name: "@builder", input: { text: "Hi" } }, ctx);
			return made.workspace as SessionId;
		});
		await r.asServer(async (ctx) => (await ctx.get(ChannelStore, {})).link({ channel, root, session }, ctx));
		const had = (await sessions()).length;
		await tryAgain();
		await stands(root, "failed"); // It was made without a model.
		assert.equal((await sessions()).length, had);
		const given = await r.asServer(async (ctx) => {
			const { list } = await ctx.get(ThingsList, {
				workspace: session,
				kind: InstructionsKind.name,
				from: "here",
			});
			return (await until(list, () => true, within("the instructions", ctx))).rows.length;
		});
		assert.equal(given, 1);
	});
});
