// Opt-in PHONE touch and Chromium accessibility-tree proof, not a manual screen-reader test. One local Pi,
// two synthetic sessions, phone network profile after initial page load. Timings run from touch dispatch to DOM state plus two frames.
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, inputAuthor, inputMentions } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ROOT_MAIN, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	type OpenedPage,
	openPage,
	owner,
	person,
	PHONE,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { pluginRepository } from "../../../shared/testing.ts";
import { type BoardId, BoardKind, BoardView } from "../contract.ts";
import { EvidenceMention } from "../mention.ts";
import { countTraffic, phoneNetwork } from "./traffic.ts";

const repository = await pluginRepository("strata");
const recipient = "Evidence desk";
const audience = "Review reader";
const question = "Which retries occupied this span?";
const editor = "textarea[data-strata-comment]";
const consent = "[data-strata-ask-consent]";
const check = "I checked the session, audience and evidence.";
const send = "[data-strata-confirm-ask]";
const traffic = countTraffic();
after(() => {
	traffic.close();
});
let transferred: ReturnType<typeof traffic.since>;
let page: OpenedPage;
let fixture: Awaited<ReturnType<typeof setup>>;

async function setup({ server, as }: OpenedPage) {
	const places = await thingsStore(server.host, context);
	const by = { kind: "person", person: as.person } as const;
	const provider = await testModelProvider(
		server,
		{ by: as, workspace: places.pi, script: ["Synthetic response."] },
		context,
	);
	const make = async (name: string) =>
		sessionOf(
			await places.makeWorkspace(
				{
					workspace: places.pi,
					kind: SessionWorkspace.name,
					by,
					name,
					input: { location: null, model: { provider, model: ids.model("faux-1"), thinking: "off" } },
				},
				context,
			),
		);
	const other = await make("Another desk");
	const session = await make(recipient);
	await person(server, { name: audience, in: [session], role: "viewer" }, context);
	const board = (await places.make(
		{ workspace: session, kind: BoardKind.name, by, name: "Synthetic checkout", input: {} },
		context,
	)) as BoardId;
	const client = await server.client(as, context);
	const review = () =>
		client.root(
			async (ctx) => {
				const ref = await ctx.get(BoardKind.contract, { workspace: session, thing: board });
				const capture = ref.manifest!.value.latest!;
				return { capture, review: (await ref.review!({ capture }, ctx))! };
			},
			within("read saved questions", context),
		);
	const { capture, review: initial } = await review();
	const anchor = initial.anchors[1];
	assert.equal(anchor.author.kind, "example");
	assert.equal(anchor.focus.selection.span, "payment");
	return { board, session, other, client, review, capture, anchor: anchor.id };
}
before(async () => {
	page = await openPage({ plugins: [repository, TEST_MODEL_PROVIDER], as: owner, viewport: PHONE }, context);
	fixture = await setup(page);
});
after(async () => page?.close(context));

const element = (selector: string) => `document.querySelector(${JSON.stringify(selector)})`;
async function tap(selector: string) {
	const { browser } = page;
	await browser.wait(`${element(selector)}?.checkVisibility()`);
	await browser.evaluate(`${element(selector)}.scrollIntoView({block:'center',behavior:'instant'})`);
	await browser.settled(selector);
	const { x, y, width, height } = await browser.box(selector);
	const start = performance.now();
	await browser.call("Input.dispatchTouchEvent", {
		type: "touchStart",
		touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
	});
	await browser.call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	return start;
}
async function elapsed(start: number, condition: string) {
	await page.browser.wait(condition);
	await page.browser.evaluate("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
	return Math.round((performance.now() - start) * 10) / 10;
}

type AXNode = {
	ignored: boolean;
	role?: { value: string };
	name?: { value: string };
	properties?: { name: string; value: { value: unknown } }[];
};
async function accessibility() {
	const { nodes } = (await page.browser.call("Accessibility.getFullAXTree")) as { nodes: AXNode[] };
	const visible = nodes.filter((node) => !node.ignored);
	return {
		text: visible
			.filter((node) => node.role?.value === "StaticText")
			.map((node) => node.name?.value)
			.join(" "),
		control(role: string, name: string) {
			const node = visible.find((node) => node.role?.value === role && node.name?.value === name);
			assert.ok(node, `missing accessible ${role}: ${name}`);
			return (key: string) => node.properties?.find((p) => p.name === key)?.value.value;
		},
	};
}
async function privateUntilSend() {
	const { review } = await fixture.review();
	assert.equal(review.threads.length, 0);
	assert.equal(review.questions?.length ?? 0, 0);
	assert.deepEqual(await page.server.workers(context), {});
}

it("opens the original trace mark by touch and drafts without posting or starting a worker", async (t) => {
	const { browser } = page;
	const { session, board, capture, anchor } = fixture;
	await page.open(`/at/w/${session}/t/${board}/-/capture/${capture}?view=${BoardView}`);
	await browser.call("Accessibility.enable");
	const marker = `[data-strata-marker="${anchor}"]`;
	await browser.wait(`${element(marker)}?.checkVisibility()`);
	const viewport = await browser.evaluate<{ width: number; height: number; touch: number }>(
		"({width:innerWidth,height:innerHeight,touch:navigator.maxTouchPoints})",
	);
	assert.equal(viewport.width, PHONE.width);
	assert.ok(viewport.touch > 0);
	(await accessibility()).control("button", "Open evidence 2");
	await browser.call("Network.enable");
	await browser.call("Network.emulateNetworkConditions", { ...phoneNetwork, offline: false });
	transferred = traffic.since(page.server.port);
	const markMs = await elapsed(
		await tap(marker),
		`${element(`[data-strata-review="${anchor}"] ${editor}`)}?.checkVisibility()`,
	);
	assert.equal(
		await browser.evaluate(`document.querySelectorAll('[data-strata-log][aria-pressed="true"]').length`),
		2,
	);
	const ax = await accessibility();
	ax.control("textbox", "Start a thread");
	ax.control("button", "Ask agent");
	await tap(editor);
	await browser.call("Input.insertText", { text: question });
	await browser.wait(`${element(editor)}.value===${JSON.stringify(question)}`);
	await privateUntilSend();
	t.diagnostic(JSON.stringify({ viewport, markMs, linkedLogs: 2, private: true }));
});

it("shows the chosen recipient, audience and exact reference, with Send disabled until consent", async (t) => {
	const { session, other, board, capture, anchor } = fixture;
	const choose = "[data-strata-ask-destination]";
	const askMs = await elapsed(await tap('[data-strata-ask=""]'), `${element(choose)}?.checkVisibility()`);
	await tap(choose);
	await page.browser.wait(`${element(`[data-pick-option="${other}"]`)}?.checkVisibility()`);
	const previewMs = await elapsed(
		await tap(`[data-pick-option="${session}"]`),
		`${element(send)}?.checkVisibility() && !document.querySelector('[data-pick-sheet]')`,
	);
	const ax = await accessibility();
	for (const item of [
		question,
		recipient,
		session,
		audience,
		board,
		capture,
		anchor,
		"Visible to board readers",
		"Session readers can see this message",
		"A selection is not a privacy boundary",
		"Strata question",
	])
		assert.ok(ax.text.includes(item), `missing preview text: ${item}`);
	assert.equal(ax.control("checkbox", check)("checked"), "false");
	assert.equal(ax.control("button", "Send request")("disabled"), true);
	await privateUntilSend();
	const consentMs = await elapsed(
		await tap(consent),
		`${element(consent)}?.getAttribute('aria-checked')==='true' && !${element(send)}.disabled && ${element(send)}.getAttribute('aria-disabled')!=='true'`,
	);
	const checked = await accessibility();
	assert.equal(checked.control("checkbox", check)("checked"), "true");
	assert.notEqual(checked.control("button", "Send request")("disabled"), true);
	await privateUntilSend();
	t.diagnostic(JSON.stringify({ askMs, previewMs, consentMs, axChecked: true, workersBeforeSend: 0 }));
});

it("submits exactly one native input to the intended session and preserves the question on the frozen mark", async (t) => {
	const { session, other, client, board, capture, anchor } = fixture;
	assert.equal((await accessibility()).control("checkbox", check)("checked"), "true");
	const sendMs = await elapsed(await tap(send), "document.body.innerText.includes('Request submitted to Pi')");
	const saved = await fixture.review();
	assert.equal(saved.capture, capture);
	const { threads, questions } = saved.review;
	assert.equal(threads.length, 1);
	assert.equal(threads[0].anchor, anchor);
	assert.equal(threads[0].comments.length, 1);
	const comment = threads[0].comments[0];
	assert.equal(comment.text, question);
	assert.ok(comment.author.kind === "person" && comment.author.person === page.as.person);
	assert.equal(questions?.length, 1);
	const invitation = questions![0];
	assert.deepEqual(invitation.author, comment.author);
	assert.equal(invitation.session, session);
	assert.equal(invitation.thread, threads[0].id);
	assert.equal(invitation.comment, comment.id);
	assert.equal((await page.server.workers(context))[other], undefined);
	const entries = await client.root(
		async (ctx) => {
			const conversation = await ctx.get(AgentConversation, { session, conversation: ROOT_MAIN });
			return (await conversation.entries!({ limit: 100 }, ctx)).items as EntryRecord[];
		},
		within("the selected session’s native input", context),
	);
	const inputs = entries.filter((entry) => entry.kind === INPUT_ENTRY);
	assert.equal(inputs.length, 1);
	const sender = inputAuthor(inputs[0]);
	assert.ok(sender?.kind === "person" && sender.person === page.as.person);
	const mentions = inputMentions(inputs[0]);
	assert.equal(mentions.length, 1);
	const [chip] = mentions;
	assert.equal(chip.type, EvidenceMention.name);
	assert.equal(chip.outcome, "expanded");
	assert.deepEqual(chip.subject, {
		workspace: session,
		board,
		capture,
		anchor,
		thread: invitation.thread,
		comment: comment.id,
		question: invitation.id,
	});
	assert.ok(!JSON.stringify(inputs).includes(question));
	assert.match((await accessibility()).text, /Request submitted to Pi/);
	t.diagnostic(
		JSON.stringify({
			sendMs,
			questions: questions?.length,
			inputs: inputs.length,
			mention: chip.outcome,
			wire: transferred(),
		}),
	);
	assert.deepEqual(await page.browser.leave(), []);
	assert.deepEqual(page.browser.errors, []);
	assert.deepEqual(page.server.errors, []);
});
