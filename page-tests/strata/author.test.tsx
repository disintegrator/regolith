// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT, idOf } from "@earendil-works/pi-roam/v1";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor, within } from "@testing-library/dom";
import { demo } from "../../plugins/strata/checkout.ts";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import type { Definition } from "../../plugins/strata/model.ts";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import facet from "../../plugins/strata/web.tsx";

const facets = [{ name: strataPlugin.name, facet }];
const button = async (page: ComponentPage, name: string) =>
	page.user.click(await page.screen.findByRole("button", { name }));
const reviseCount = (page: ComponentPage) => page.calls.log.filter((call) => call.method === "revise").length;

async function open(page: ComponentPage, definition?: Definition) {
	const thing = await page.make(BoardKind, { name: "Demo", input: definition ? { publication: { definition } } : {} });
	page.show(thing, BoardView);
	await button(page, "Boards");
	await page.screen.findByRole("link", { name: /Demo/ });
	await page.loaded();
	return thing;
}

it("lists permitted local and inherited boards by title, and removes editing when the role is lost", async () => {
	const page = await componentPage({ facets });
	const by = { kind: "plugin", plugin: strataPlugin.name } as const;
	const inherited = await page.things.make({
		workspace: page.pi,
		kind: BoardKind.name,
		name: "Overview",
		input: {},
		by,
	});
	const other = await page.make(BoardKind, { name: "Similar", input: {} });
	const hidden = await page.make(BoardKind, { name: "Restricted", input: {} });
	await page.things.setRole({
		workspace: page.team,
		thing: hidden,
		party: { kind: "person", person: page.person },
		role: "none",
		source: by,
		by,
	});
	await open(page);
	assert.ok(!page.screen.queryByRole("link", { name: /Restricted/ }));
	const link = await page.screen.findByRole("link", { name: /Similar/ });
	assert.ok(link.getAttribute("href")?.includes(other));
	const above = await page.screen.findByRole("link", { name: /Overview/ });
	assert.ok(above.getAttribute("href")?.includes(inherited));
	await page.user.click(await page.screen.findByText("Only boards made here"));
	await waitFor(() => assert.ok(!page.screen.queryByRole("link", { name: /Overview/ })));
	await button(page, "Edit definition");
	await page.screen.findByLabelText("Service");
	await page.setRole("viewer");
	await waitFor(() => assert.ok(!page.screen.queryByLabelText("Service")));
	assert.ok(!page.screen.queryByRole("button", { name: "Promote as template" }));
});

it("reviews the current shared revision before saving without capturing or polling", async () => {
	const page = await componentPage({ facets });
	await open(page);
	await button(page, "Edit definition");
	await page.user.type(await page.screen.findByLabelText("Service"), "2");
	await button(page, "Review revision");
	assert.equal(reviseCount(page), 0);
	await button(page, "Save revision");
	await page.screen.findByText(/Saved revision 2/);
	assert.equal(reviseCount(page), 1);
	assert.ok(!page.calls.log.some(({ method }) => ["poll", "rerun", "freeze"].includes(method)));
});

it("keeps the same panel through a keyboard edit and move on a phone", async () => {
	const page = await componentPage({ facets, viewport: { width: 360, height: 720, phone: true } });
	await open(page);
	await button(page, "Edit definition");
	const summary = await page.screen.findByText(/1\. Checkout p99 · Series/);
	summary.focus();
	await page.user.keyboard("{Enter}");
	const controls = within(summary.closest("details")!);
	assert.equal(controls.queryByText("Panel group"), null);
	const title = controls.getByLabelText("Panel title");
	await page.user.clear(title);
	await page.user.type(title, "Timing");
	await page.user.click(controls.getByText("Start collapsed"));
	await page.user.click(controls.getByRole("button", { name: "Move down" }));
	await page.screen.findByText(/2\. Timing · Series/);
	await button(page, "Review revision");
	await page.screen.findByText(/2\. Timing · Series · Full width · Start collapsed/);
	assert.equal(reviseCount(page), 0);
});

it("shows a concurrent revision beside the draft and does not overwrite it", async () => {
	const page = await componentPage({ facets });
	const thing = await open(page);
	await button(page, "Edit definition");
	const field = await page.screen.findByLabelText("Region");
	await page.user.clear(field);
	await page.user.type(field, "draft");
	await button(page, "Review revision");
	const held = page.calls.hold(BoardKind, "revise");
	await button(page, "Save revision");
	await held.made;
	await page.host.root(async (ctx) => {
		const board = await ctx.get(BoardKind.contract, { thing, workspace: page.team });
		const { definition } = demo();
		await board.revise!(
			{ base: 1, definition: { ...definition, scope: { ...definition.scope, region: "other" } } },
			ctx,
		);
	}, BACKGROUND_CONTEXT);
	held.release();
	await page.screen.findByText(/Revision 1 has changed/);
	await page.screen.findByText(/· other ·/);
	await page.screen.findByText(/· draft ·/);
	assert.ok(!page.screen.queryByRole("button", { name: "Save revision" }));
	await button(page, "Discard draft and load current");
	assert.equal((await page.screen.findByLabelText<HTMLInputElement>("Region")).value, "other");
});

it("requires a destination and explicit audience confirmation before making a data-free template", async () => {
	const page = await componentPage({ facets, as: "owner" });
	await open(page);
	await button(page, "Promote as template");
	await page.user.click(await page.screen.findByText("Choose a workspace"));
	await page.user.click(await page.screen.findByText("Global"));
	await page.screen.findByText(/inherit access at Global/);
	await page.user.type(await page.screen.findByLabelText("New board name"), "Shared");
	const confirm = await page.screen.findByRole("button", { name: "Create template board" });
	assert.ok(confirm.hasAttribute("disabled") || confirm.getAttribute("aria-disabled") === "true");
	await page.user.click(await page.screen.findByText("I have checked the audience and template."));
	await button(page, "Create template board");
	await waitFor(() => assert.ok(!page.screen.queryByText("Create template board")));
	const created = (await page.things.placesIn(page.pi)).find((row) => row.name === "Shared");
	assert.ok(created);
	const thing = idOf(BoardKind, created);
	assert.ok(thing);
	await waitFor(() => assert.ok(page.moves.some((move) => move.to.includes(thing))));
	await page.host.root(async (ctx) => {
		const board = await ctx.get(BoardKind.contract, { thing, workspace: page.pi });
		const manifest = board.manifest!.value;
		assert.equal(manifest.revision, 1);
		assert.equal(manifest.latest, null);
		assert.deepEqual(manifest.captures, []);
	}, BACKGROUND_CONTEXT);
	const makes = page.calls.log.filter(({ method }) => method === "makeThing");
	assert.equal(makes.length, 1);
	const request = JSON.stringify(makes[0]?.args);
	assert.match(request, /"template":\{/);
	assert.doesNotMatch(request, /"frames"|"marks"|"publication"|Checkout p99/);
});

for (const remove of [false, true]) {
	it(`reviews and ${remove ? "removes" : "saves"} a panel description and group without changing the captured evidence`, async () => {
		const page = await componentPage({ facets });
		const { definition } = demo();
		definition.groups = [{ id: "timing", title: "Latency", layout: "grid" }];
		const plot = definition.panels[0]!;
		assert.ok(plot.kind === "plot");
		plot.series = ["current", "previous"];
		plot.width = "half";
		const description = "Watch retries";
		const assigned = { ...plot, group: "timing", description };
		if (remove) definition.panels[0] = assigned;
		const thing = await open(page, definition);
		await button(page, "Edit definition");
		const summary = await page.screen.findByText(/1\. Checkout p99 · Series/);
		await page.user.click(summary);
		const controls = within(summary.closest("details")!);
		const field = controls.getByLabelText<HTMLTextAreaElement>(/^Description/);
		assert.equal(field.maxLength, 400);
		if (remove) await page.user.click(controls.getByText("Remove description"));
		else await page.user.type(field, description);
		assert.equal(field.value, remove ? "" : description);
		await page.user.click(controls.getByText("Panel group"));
		await page.user.click(
			await page.screen.findByRole("menuitemradio", { name: remove ? "Ungrouped" : "Latency · timing" }),
		);
		await button(page, "Review revision");
		const review = (await page.screen.findByText(remove ? "Current" : "Draft", { selector: "b" })).parentElement!;
		assert.ok(within(review).getByText(description));
		assert.match(review.textContent!, /Group: timing/);
		assert.equal(reviseCount(page), 0);
		await button(page, "Save revision");
		await page.screen.findByText(/Saved revision 2/);
		await page.host.root(async (ctx) => {
			const board = await ctx.get(BoardKind.contract, { thing, workspace: page.team });
			const { definition: saved, captures, latest } = board.manifest!.value;
			assert.deepEqual(saved, { ...definition, panels: definition.panels.with(0, remove ? plot : assigned) });
			assert.equal(captures.length, 1);
			assert.deepEqual((await board.capture!({ capture: latest! }, ctx))?.definition, definition);
		}, BACKGROUND_CONTEXT);
	});
}
