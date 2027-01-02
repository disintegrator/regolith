// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf, sessionOf } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { Mentions } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { targetPath } from "@earendil-works/pi-roam/v1/testing";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { navigate } from "@earendil-works/pi-roam/v1/web";
import { waitFor, within } from "@testing-library/dom";
import { useMemo } from "react";
import { Board, type Props } from "../../plugins/strata/board-view.tsx";
import {
	BoardKind,
	BoardView,
	type DashboardPlan,
	type DashboardProposal,
	type DashboardResult,
} from "../../plugins/strata/contract.ts";
import type { DashboardCalls } from "../../plugins/strata/dashboard-view.tsx";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import { dashboardWindow } from "../../plugins/strata/source/dashboard-args.ts";
import type { DashboardBinding, DashboardRecipe } from "../../plugins/strata/source/dashboard-recipe.ts";
import { datadogTool } from "../../plugins/strata/source/datadog-template.ts";
import { boardPage } from "../../plugins/strata/web.tsx";

const recipe: DashboardRecipe = {
	version: 1,
	title: "Cloud study",
	minutes: 15,
	refresh: 0,
	filters: [],
	panels: ["Dawn", "Dusk"].map((title) => ({
		id: title,
		title,
		source: "sky",
		group: "Weather",
		display: "line",
		aggregation: "sum",
		unit: "count",
		query: { kind: "datadog", query: `sum:fixture.${title.toLowerCase()}{*}` },
	})),
};
const source = { id: "fixture-a", name: "First fixture" };
const other = { id: "fixture-b", name: "Second fixture" };
const tool = { name: datadogTool, fingerprint: "fixture-schema", inputSchema: '{"type":"object","properties":{}}' };
const press = async (page: ComponentPage, name: string) =>
	page.user.click(await page.screen.findByRole("button", { name }));
const disabled = (el: Element) => el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";

function readings(): DashboardResult {
	const createdAt = epochOf(Date.now());
	const window = dashboardWindow(recipe.minutes, createdAt);
	return {
		window,
		createdAt,
		panels: recipe.panels.map(({ id, title, unit, aggregation }, index) => ({
			id,
			series: [
				{
					id: `${id}.0`,
					label: title,
					unit,
					aggregation,
					stepMs: 60000,
					offsetMs: 0,
					samples: Array.from({ length: 15 }, (_, i) => ({
						at: epochOf(window.from + i * 60000),
						value: 810 + index + i,
					})),
				},
			],
		})),
	};
}

// Keep the real view, session hold, permissions and route. Replace only dashboard RPCs with local answers.
async function fixture(mode: "single" | "ambiguous" | "pending" | "capture" | "home" | "empty" = "single") {
	function Local(props: Props) {
		const { held } = props;
		const access = held.can.previewOnce;
		const previewOnce = useMemo(() => access && { ...access, ...calls }, [access]);
		return <Board {...props} held={{ ...held, can: { ...held.can, previewOnce } }} />;
	}
	const page = await componentPage({
		as: "owner",
		facets: [{ name: strataPlugin.name, facet: boardPage(Local) }],
		viewport: { width: 1440, height: 920, phone: false },
	});
	const by = { kind: "person", person: page.person } as const;
	const project = await page.things.makeWorkspace({
		kind: Project.name,
		workspace: page.team,
		name: "Weather project",
		input: { folder: "/tmp" },
		by,
	});
	const session = sessionOf(
		await page.things.makeWorkspace({
			kind: SessionWorkspace.name,
			workspace: project,
			name: "Local session",
			input: { model: null, location: null },
			by,
		}),
	);
	const thing = await page.things.make({
		kind: BoardKind.name,
		workspace: project,
		by,
		name: "Local board",
		input: {},
	});
	for (const type of [Mentions, AgentConversation]) page.calls.refuseHolds(type, "Proposals must not start a worker");
	const proposal: DashboardProposal = {
		id: "proposal",
		base: 1,
		board: thing as Props["thing"],
		home: project,
		session,
		expiresAt: epochOf(Date.now() + 3600000),
		recipe,
	};
	const binding: DashboardBinding = {
		recipe,
		session,
		bindings: [{ alias: "sky", source: source.id, tool: tool.name, fingerprint: tool.fingerprint }],
	};
	const plan: DashboardPlan = {
		...proposal,
		id: "grant",
		timeoutMs: 30000,
		bindings: [{ ...binding.bindings[0]!, name: source.name, generation: "one" }],
	};
	const pending = Promise.withResolvers<DashboardProposal>();
	const state = {
		offered: mode !== "empty",
		lookups: 0,
		hints: 0,
		dismissed: [] as string[],
		listed: 0,
		listingFails: false,
		checked: [] as string[],
		registered: null as DashboardBinding | null,
		prepared: [] as DashboardBinding[],
		approved: [] as DashboardPlan[],
		reads: [] as string[],
		revoked: [] as string[],
	};
	const calls: DashboardCalls = {
		dashboardProposalSession: async () => {
			state.hints++;
			return mode === "home" && state.offered ? session : null;
		},
		dashboardProposal: async () => {
			state.lookups++;
			return state.offered ? (mode === "pending" ? pending.promise : structuredClone(proposal)) : null;
		},
		dismissDashboardProposal: async ({ id }) => {
			state.offered = false;
			state.dismissed.push(id);
			return null;
		},
		dashboardSources: async () => {
			state.listed++;
			return mode === "ambiguous" || state.listingFails ? [source, other] : [source];
		},
		dashboardTools: async ({ source }) => {
			state.checked.push(source);
			if (state.listingFails && source === other.id) return [];
			return [{ ...tool, name: "read_metrics" }, tool];
		},
		loadDashboard: async () => state.registered,
		registerDashboardProposal: async ({ id, base, binding, trustReadOnly }) => {
			assert.equal(id, proposal.id);
			assert.equal(base, 1);
			assert.equal(trustReadOnly, true);
			state.offered = false;
			state.registered = structuredClone(binding);
			return null;
		},
		saveDashboard: async () => assert.fail("proposal bypassed registration"),
		removeDashboard: async () => assert.fail("unexpected deletion"),
		prepareDashboard: async ({ binding }) => {
			state.prepared.push(binding);
			return plan;
		},
		approveDashboard: async ({ plan }) => {
			state.approved.push(plan);
			return { id: plan.id };
		},
		dashboardCurrent: async () => true,
		refreshDashboard: async ({ id }) => {
			state.reads.push(id);
			return readings();
		},
		revokeDashboard: async ({ id }) => {
			state.revoked.push(id);
			return null;
		},
		pauseDashboard: async () => null,
	};
	const path = targetPath(
		[page.pi, page.team, project, session],
		{ kind: "thing", workspace: session, thing },
		{ kind: "view", view: BoardView },
	);
	page.show(thing, BoardView);
	const home = targetPath(
		[page.pi, page.team, project],
		{ kind: "thing", workspace: project, thing },
		{ kind: "view", view: BoardView },
	);
	if (mode === "capture") {
		navigate(home);
		await page.screen.findByRole("button", { name: "Preview once" });
		const id = document.querySelector<HTMLElement>("[data-strata-capture]")?.dataset.strataCapture;
		assert.ok(id);
		navigate(
			targetPath(
				[page.pi, page.team, project, session],
				{ kind: "thing", workspace: session, thing },
				{ kind: "view", view: BoardView },
				["capture", id],
			),
		);
	} else navigate(mode === "home" ? home : path);
	return { page, path, home, state, binding, plan, proposal, pending };
}

it("shows a simulated proposal on session open, then plots only approved readings without editing", async () => {
	const { page, state, binding, plan } = await fixture();
	const sample = await page.screen.findByRole("region", { name: "Simulated layout" });
	assert.equal(sample.querySelectorAll("[data-strata-plot]").length, 2);
	assert.equal(within(sample).getAllByRole("button", { name: "Simulated A" }).length, 2);
	assert.match(sample.textContent!, /invented.*runs no queries/);
	assert.ok(page.screen.getByText("SIMULATED"));
	assert.ok(!page.screen.queryByRole("textbox", { name: "Dashboard title" }));
	await page.loaded();
	assert.equal(state.listed, 0);
	assert.deepEqual(state.checked, []);
	assert.deepEqual(state.reads, []);
	await press(page, "Find compatible sources");
	const review = await page.screen.findByRole("button", { name: "Review & save" });
	await waitFor(() => assert.ok(!disabled(review), "only matching source selected"));
	assert.deepEqual(state.checked, [source.id]);
	assert.ok(page.screen.getByText(/one matching Datadog tool/i));
	await page.user.click(review);
	const save = await page.screen.findByRole("button", { name: "Save privately" });
	assert.ok(disabled(save));
	assert.equal(state.registered, null);
	const dialog = page.screen.getByRole("dialog");
	assert.ok(dialog.textContent!.includes(source.name));
	assert.ok(dialog.textContent!.includes(tool.name));
	await page.user.click(page.screen.getByRole("checkbox", { name: /I trust this server/ }));
	await page.user.click(save);
	await page.screen.findByRole("button", { name: "Review access" });
	assert.deepEqual(state.registered, binding);
	assert.deepEqual(state.prepared, []);
	assert.deepEqual(state.reads, []);
	await press(page, "Review access");
	const run = await page.screen.findByRole("button", { name: "Run once" });
	assert.ok(disabled(run));
	assert.deepEqual(state.prepared, [binding]);
	await page.user.click(page.screen.getByRole("checkbox", { name: /I reviewed the sources/ }));
	assert.deepEqual(state.approved, []);
	assert.deepEqual(state.reads, []);
	await page.user.click(run);
	await page.screen.findByRole("button", { name: "Discard result" });
	assert.deepEqual(state.approved, [plan]);
	assert.deepEqual(state.reads, [plan.id]);
	assert.ok(!document.querySelector("[data-strata-sample]"));
	const plots = document.querySelectorAll<HTMLElement>("[data-strata-dashboard] [data-strata-plot]");
	assert.equal(plots.length, 2);
	plots[0].focus();
	await page.user.keyboard("{Home}");
	await waitFor(() => assert.match(plots[1].ariaValueText ?? "", /811 count/));
	assert.match(plots[0].ariaValueText ?? "", /810 count/);
	assert.ok(!decodeURIComponent(location.href).includes(recipe.title));
	assert.ok(
		!page.calls.log.some(({ method }) => /mcp|dashboardSources|refreshDashboard|supply|revise|freeze/i.test(method)),
	);
});

it("keeps deep-linked evidence open until review and dismisses a proposal without discovery", async () => {
	const { page, path, home, state, proposal } = await fixture("capture");
	const open = await page.screen.findByRole("button", { name: "Review proposed dashboard" });
	const capture = document.querySelector<HTMLElement>("[data-strata-capture]")?.dataset.strataCapture;
	assert.ok(capture);
	assert.ok(!document.querySelector("[data-strata-sample]"));
	await page.user.click(open);
	await page.screen.findByRole("region", { name: "Simulated layout" });
	page.setLanguage("de");
	const sample = await page.screen.findByRole("region", { name: "Simuliertes Layout" });
	assert.match(sample.textContent!, /erfunden.*keine Abfragen/);
	await press(page, "Vorschlag verwerfen");
	await waitFor(() => assert.deepEqual(state.dismissed, [proposal.id]));
	await waitFor(() =>
		assert.equal(document.querySelector<HTMLElement>("[data-strata-capture]")?.dataset.strataCapture, capture),
	);
	navigate(home);
	await page.loaded();
	navigate(path);
	await page.screen.findByRole("button", { name: "Live-Dashboard" });
	assert.ok(!document.querySelector("[data-strata-sample]"));
	assert.equal(state.listed, 0);
	assert.equal(state.registered, null);
	assert.deepEqual(state.reads, []);
});

it("does not treat an ambiguous or incomplete listing as one compatible tool", async () => {
	const { page, state } = await fixture("ambiguous");
	await press(page, "Find compatible sources");
	await page.screen.findByText(/Several servers offer/);
	assert.equal(state.checked.length, 2);
	assert.ok(disabled(page.screen.getByRole("button", { name: "Review & save" })));
	state.listingFails = true;
	await press(page, "Find compatible sources");
	await page.screen.findByText(/Couldn’t verify sources/);
	assert.equal(state.checked.length, 4);
	assert.ok(!page.screen.queryByText(/one matching Datadog tool/i));
	assert.ok(disabled(page.screen.getByRole("button", { name: "Review & save" })));
	assert.ok(!page.screen.queryByRole("dialog"));
	assert.equal(state.registered, null);
	assert.deepEqual(state.prepared, []);
	assert.deepEqual(state.reads, []);
});

it("does not reveal a delayed session proposal on the home board", async () => {
	const { page, home, pending, proposal, state } = await fixture("pending");
	await waitFor(() => assert.ok(state.lookups > 0, "session lookup"));
	navigate(home);
	await page.screen.findByRole("button", { name: "Preview once" });
	pending.resolve(proposal);
	await page.loaded();
	assert.ok(!document.body.textContent!.includes(recipe.title));
	assert.ok(!document.querySelector("[data-strata-sample]"));
	assert.equal(state.listed, 0);
	assert.deepEqual(state.reads, []);
});

it("exposes only a link at home and requests the proposal through the session hold", async () => {
	const { page, path, state } = await fixture("home");
	const link = await page.screen.findByRole("button", { name: "Review proposed dashboard" });
	assert.ok(state.hints > 0);
	assert.equal(state.lookups, 0);
	assert.ok(document.querySelector("[data-strata-evidence]"));
	assert.ok(!document.body.textContent!.includes(recipe.title));
	assert.ok(!document.querySelector("[data-strata-sample]"));
	await page.user.click(link);
	await page.screen.findByRole("heading", { name: "Proposed dashboard" }, { timeout: 1800 });
	assert.equal(location.pathname + location.search, path);
	assert.equal(state.listed, 0);
	assert.deepEqual(state.reads, []);
});

it("keeps ordinary evidence available to a session with no proposal", async () => {
	const { page, state } = await fixture("empty");
	await page.screen.findByRole("button", { name: "Live dashboard" });
	await page.loaded();
	assert.ok(document.querySelector("[data-strata-evidence]"));
	assert.ok(!page.screen.queryByRole("button", { name: "Review proposed dashboard" }));
	assert.equal(state.listed, 0);
	assert.deepEqual(state.reads, []);
});

it("ignores a late proposal for a different board revision", async () => {
	const { page, pending, proposal, state } = await fixture("pending");
	await waitFor(() => assert.ok(state.lookups > 0, "proposal lookup"));
	pending.resolve({ ...proposal, base: proposal.base + 1 });
	await page.screen.findByRole("button", { name: "Live dashboard" });
	await page.loaded();
	assert.ok(!page.screen.queryByRole("button", { name: "Review proposed dashboard" }));
	assert.ok(!document.body.textContent!.includes(recipe.title));
	assert.equal(state.listed, 0);
	assert.deepEqual(state.dismissed, []);
});

it("rechecks a capture’s invitation before revealing the draft", async () => {
	const { page, state } = await fixture("capture");
	const open = await page.screen.findByRole("button", { name: "Review proposed dashboard" });
	const before = state.lookups;
	state.offered = false;
	await page.user.click(open);
	await page.screen.findByText(/The proposal changed, expired/);
	assert.ok(state.lookups > before);
	assert.ok(!document.querySelector("[data-strata-sample]"));
	assert.ok(!document.body.textContent!.includes(recipe.title));
	assert.equal(state.listed, 0);
	assert.equal(state.registered, null);
});
