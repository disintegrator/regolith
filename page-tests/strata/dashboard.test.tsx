// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf, sessionOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { Mentions } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { useState } from "react";
import { BOARD_READ } from "../../plugins/strata/board-view.tsx";
import { type BoardId, BoardKind, type DashboardPlan, type DashboardResult } from "../../plugins/strata/contract.ts";
import {
	Dashboard,
	DashboardEntry,
	type DashboardCalls,
	type DashboardClock,
} from "../../plugins/strata/dashboard-view.tsx";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import type {
	DashboardBinding,
	DashboardPresentation,
	DashboardRecipe,
} from "../../plugins/strata/source/dashboard-recipe.ts";
import facet from "../../plugins/strata/web.tsx";

const facets = [{ name: strataPlugin.name, facet }];
const press = async (page: ComponentPage, name: string) =>
	page.user.click(await page.screen.findByRole("button", { name }));
const disabled = (button: Element) =>
	button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true";
const servers = [
	{ id: "fixture-east", name: "East fixture", tool: "read_metrics", alias: "east" },
	{ id: "fixture-west", name: "West fixture", tool: "get_counts", alias: "west" },
];
function recipe(refresh: DashboardRecipe["refresh"]): DashboardRecipe {
	return {
		version: 1,
		title: "Two skies",
		minutes: 15,
		refresh,
		filters: [],
		panels: servers.map(({ alias }) => ({
			id: `samples-${alias}`,
			title: `Samples ${alias}`,
			group: "Weather",
			source: alias,
			display: "line",
			unit: "count",
			aggregation: "sum",
			query: {
				kind: "json",
				args: JSON.stringify({ start: "${from}", end: "${to}" }),
				rows: "points",
				time: "stamp",
				value: "amount",
				timestamp: "ms",
			},
		})),
	};
}

// Advance just the dashboard scheduler, not browser events, layout or Pi's runtime.
function scheduler() {
	let time = Date.UTC(2026, 0, 1, 12);
	const timers = new Set<{ at: number; run: () => void }>();
	const clock: DashboardClock = {
		now: () => time,
		schedule(run, ms) {
			const pending = { at: time + ms, run };
			timers.add(pending);
			return () => timers.delete(pending);
		},
	};
	return {
		clock,
		advance(ms: number) {
			time += ms;
			const due = [...timers].filter((timer) => timer.at <= time).sort((a, b) => a.at - b.at);
			for (const pending of due) if (timers.delete(pending)) pending.run();
		},
	};
}

function Local({
	session,
	thing,
	calls,
	clock,
	automatic,
}: {
	session: SessionId;
	thing: BoardId;
	calls: DashboardCalls;
	clock: DashboardClock;
	automatic: boolean;
}) {
	const [open, setOpen] = useState(false);
	const board = useThing(BoardKind, session, thing, BOARD_READ);
	if (board.kind !== "ready") return null;
	const { can, data } = board.held;
	const access = can.edit && can.previewOnce;
	if (!open) return <DashboardEntry open={() => setOpen(true)} />;
	return (
		access && (
			<Dashboard
				autoRoute={automatic}
				board={{ workspace: session, thing }}
				base={data.manifest.revision}
				access={{ ...access, ...calls }}
				clock={clock}
				onBack={() => setOpen(false)}
			/>
		)
	);
}

// Real inherited session board and web facet. All discovery, private storage and reads stay in memory here.
async function fixture(refresh: DashboardRecipe["refresh"] = 60, saved = true, automatic = false) {
	const page = await componentPage({ as: "owner", facets, viewport: { width: 1440, height: 920, phone: false } });
	const session = sessionOf(
		await page.things.makeWorkspace({
			kind: SessionWorkspace.name,
			workspace: page.team,
			name: "Local session",
			input: { model: null, location: null },
			by: { kind: "person", person: page.person },
		}),
	);
	const thing = await page.make(BoardKind, { name: "Weather board", input: {} });
	for (const type of [Mentions, AgentConversation]) page.calls.refuseHolds(type, "Dashboard must not wake a worker");
	const { clock, advance } = scheduler();
	const binding: DashboardBinding = {
		session,
		recipe: recipe(refresh),
		bindings: servers.map(({ alias, id, tool }) => ({ alias, source: id, tool, fingerprint: `schema-${alias}` })),
	};
	function result(minutes = 15, to = epochOf(clock.now())): DashboardResult {
		const from = epochOf(to - minutes * 60000);
		return {
			window: { from, to },
			createdAt: epochOf(clock.now()),
			panels: binding.recipe.panels.map(({ id, title, unit, aggregation }, index) => ({
				id,
				series: [
					{
						id: id + ".0",
						label: title,
						unit,
						aggregation,
						stepMs: 60000,
						offsetMs: 0,
						samples: Array.from({ length: minutes }, (_, i) => ({
							at: epochOf(from + i * 60000),
							value: i === 1 ? null : index * 100 + i,
						})),
					},
				],
			})),
		};
	}
	const state = {
		presentation: null as DashboardPresentation | null,
		saved: saved ? binding : (null as DashboardBinding | null),
		automatic,
		ranges: [] as { minutes: number; to: number | null }[],
		rangeLeases: [] as AbortSignal[],
		rangeSignal: undefined as AbortSignal | undefined,
		pendingRange: undefined as Promise<void> | undefined,
		permissions: 0,
		leases: [] as AbortSignal[],
		autoApproved: [] as string[],
		paused: [] as string[],
		lists: 0,
		tools: [] as string[],
		changedTool: "",
		prepared: [] as DashboardBinding[],
		approved: [] as DashboardPlan[],
		reads: [] as string[],
		revoked: [] as string[],
		current: true,
		signal: undefined as AbortSignal | undefined,
		answer: () => Promise.resolve(result()),
		prepare: (input: DashboardBinding): Promise<DashboardPlan> =>
			Promise.resolve({
				...input,
				id: `grant-${state.prepared.length}`,
				board: thing,
				home: page.team,
				base: 1,
				expiresAt: epochOf(clock.now() + 3600000),
				timeoutMs: 30000,
				bindings: input.bindings.map((item) => ({
					...item,
					name: servers.find((s) => s.id === item.source)!.name,
					generation: "generation-one",
				})),
			}),
	};
	// The server may still advertise v9. Never use its shared-refresh protocol.
	const obsolete = async () => assert.fail("unexpected shared dashboard visit");
	const v9 = { approveDashboardVisit: obsolete, followDashboard: obsolete };
	const calls: DashboardCalls = {
		...v9,
		dashboardAuto: async () => {
			state.permissions++;
			return state.automatic;
		},
		holdDashboard: async (input, ctx) => {
			assert.equal(input.base, 1);
			const signal = ctx.abortSignal;
			assert.ok(signal);
			(input.automatic ? state.leases : state.rangeLeases).push(signal);
			if (!signal.aborted)
				await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
			return null;
		},
		setDashboardAuto: async ({ enabled }) => {
			state.automatic = enabled;
			return null;
		},
		approveDashboardAuto: async ({ plan }) => {
			state.autoApproved.push(plan.id);
			return { id: plan.id };
		},
		readDashboardRange: async ({ base, binding: registered, minutes, to }, ctx) => {
			assert.equal(base, 1);
			assert.deepEqual(registered, binding);
			state.ranges.push({ minutes, to });
			state.rangeSignal = ctx.abortSignal;
			const answer = {
				id: `snapshot-${state.ranges.length}`,
				snapshot: result(minutes, to ?? epochOf(clock.now())),
			};
			await state.pendingRange;
			return answer;
		},
		loadDashboard: async () => structuredClone(state.saved),
		dashboardPresentation: async () => structuredClone(state.presentation),
		saveDashboardWithViews: async ({ binding, presentation, trustReadOnly }) => {
			assert.equal(trustReadOnly, true);
			state.saved = structuredClone(binding);
			state.presentation = structuredClone(presentation);
			return null;
		},
		saveDashboard: async ({ binding, trustReadOnly }) => {
			assert.equal(trustReadOnly, true);
			state.saved = structuredClone(binding);
			return null;
		},
		removeDashboard: async () => {
			state.saved = null;
			return null;
		},
		dashboardSources: async () => {
			state.lists++;
			return servers.map(({ id, name }) => ({ id, name }));
		},
		dashboardTools: async ({ source }) => {
			state.tools.push(source);
			return servers
				.filter((s) => s.id === source)
				.map(({ alias, tool }) => ({
					name: tool,
					fingerprint: state.changedTool === alias ? "schema-changed" : `schema-${alias}`,
					inputSchema: '{"type":"object","properties":{"start":{"type":"number"},"end":{"type":"number"}}}',
				}));
		},
		prepareDashboard: ({ binding }) => {
			state.prepared.push(binding);
			return state.prepare(binding);
		},
		approveDashboard: async ({ plan }) => {
			state.approved.push(plan);
			return { id: plan.id };
		},
		refreshDashboard: ({ id }, ctx) => {
			state.reads.push(id);
			state.signal = ctx.abortSignal;
			return state.answer();
		},
		dashboardCurrent: async () => state.current,
		pauseDashboard: async ({ id }) => {
			state.paused.push(id);
			return null;
		},
		revokeDashboard: async ({ id }) => {
			state.revoked.push(id);
			return null;
		},
	};
	const view = <Local session={session} thing={thing} calls={calls} clock={clock} automatic={automatic} />;
	page.render(view);
	return { page, state, advance, binding, result, view };
}

async function importRecipe(page: ComponentPage, draft: DashboardRecipe & { presentation?: DashboardPresentation }) {
	await press(page, "Import JSON");
	const input = await page.screen.findByRole("textbox", { name: "Dashboard JSON" });
	// Paste a full recipe as one edit, not hundreds of individual keystrokes.
	fireEvent.input(input, { target: { value: JSON.stringify(draft) } });
	await press(page, "Check import");
	await press(page, "Replace draft");
}

it("creates and edits a private draft, adds and removes a panel, then imports grouped panels without a source call", async () => {
	const { page, state, binding } = await fixture(60, false);
	await press(page, "Live dashboard");
	const title = await page.screen.findByRole("textbox", { name: "Dashboard title" });
	await page.user.clear(title);
	await page.user.type(title, "Sky");
	await press(page, "Add panel");
	const panel = page.screen.getByRole("textbox", { name: "Panel title" });
	await page.user.type(panel, "Cloud");
	await page.user.type(page.screen.getByRole("textbox", { name: "Group (optional)" }), "Morning");
	await press(page, "Remove panel");
	assert.ok(!page.screen.queryByDisplayValue("Cloud"));
	await importRecipe(page, binding.recipe);
	assert.ok(await page.screen.findByDisplayValue("Two skies"));
	await press(page, "Export recipe");
	const portable = await page.screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Portable JSON" });
	assert.deepEqual(JSON.parse(portable.value), binding.recipe);
	page.setLanguage("de");
	await page.screen.findByRole("textbox", { name: "Portables JSON" });
	await press(page, "Schließen");
	await page.screen.findByRole("button", { name: "Panel hinzufügen" });
	assert.equal(state.saved, null);
	assert.equal(state.lists, 0);
	assert.deepEqual(state.reads, []);
});

async function pick(page: ComponentPage, field: "server" | "tool", alias: string, name: RegExp) {
	const selector = `[data-strata-dashboard-${field}="${alias}"]`;
	const button = await waitFor(() => {
		const el = document.querySelector<HTMLElement>(`${selector}:is(button),${selector} button`);
		assert.ok(el && !disabled(el), selector);
		return el;
	});
	button.focus();
	await page.user.keyboard("{Enter}");
	const item = await page.screen.findByRole("menuitemradio", { name });
	item.focus();
	await page.user.keyboard("{Enter}");
}

it("keeps views and exact source hints through import, editing, registration and export", async () => {
	const { page, state, binding } = await fixture(0, false);
	const presentation: DashboardPresentation = {
		views: [
			{
				id: "combined",
				title: "Total",
				operation: "sum",
				unit: "count",
				display: "line",
				inputs: binding.recipe.panels.map((p) => p.id),
			},
		],
		sourceHints: servers.map(({ alias, name, tool }) => ({ alias, server: name, tool })),
	};
	await press(page, "Live dashboard");
	await importRecipe(page, { ...binding.recipe, presentation });
	await press(page, "Remove panel");
	await page.screen.findByText(/Change not applied/);
	await press(page, "Move down");
	assert.equal(state.lists, 0);
	await press(page, "Find sources");
	for (const { alias, name, tool } of servers) {
		await pick(page, "server", alias, new RegExp(name));
		await pick(page, "tool", alias, new RegExp(tool));
	}
	await press(page, "Review & save");
	for (const checkbox of await page.screen.findAllByRole("checkbox", { name: /I trust this server and tool/ })) {
		checkbox.focus();
		await page.user.keyboard(" ");
	}
	await press(page, "Save privately");
	await press(page, "Back to evidence");
	assert.deepEqual(state.presentation, presentation);
	await press(page, "Live dashboard");
	await press(page, "Edit dashboard");
	await press(page, "Export recipe");
	const portable = await page.screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Portable JSON" });
	assert.deepEqual(JSON.parse(portable.value), {
		...binding.recipe,
		panels: binding.recipe.panels.toReversed(),
		presentation,
	});
	assert.deepEqual(state.reads, []);
});

it("requires both server/tool choices and both trust checks, then reopens a private registration without running it", async () => {
	const { page, state, binding, advance } = await fixture(60, false);
	await press(page, "Live dashboard");
	await importRecipe(page, binding.recipe);
	assert.equal(state.lists, 0);
	await press(page, "Find sources");
	assert.deepEqual(state.tools, []);
	for (const { alias, name, tool } of servers) {
		await pick(page, "server", alias, new RegExp(name));
		await pick(page, "tool", alias, new RegExp(tool));
	}
	assert.deepEqual(
		state.tools,
		servers.map((s) => s.id),
	);
	await press(page, "Review & save");
	const trust = await page.screen.findAllByRole("checkbox", { name: /I trust this server and tool/ });
	assert.equal(trust.length, 2);
	const save = page.screen.getByRole("button", { name: "Save privately" });
	trust[0]!.focus();
	await page.user.keyboard(" ");
	assert.ok(disabled(save));
	assert.equal(state.saved, null);
	trust[1]!.focus();
	await page.user.keyboard(" ");
	save.focus();
	await page.user.keyboard("{Enter}");
	await page.screen.findByRole("button", { name: "Review access" });
	assert.deepEqual(state.saved, binding);
	await press(page, "Back to evidence");
	await press(page, "Live dashboard");
	await page.screen.findByRole("button", { name: "Review access" });
	advance(300000);
	await page.loaded();
	assert.equal(state.lists, 1);
	assert.deepEqual(state.prepared, []);
	assert.deepEqual(state.approved, []);
	assert.deepEqual(state.reads, []);
});

async function start(page: ComponentPage, action = "Start live") {
	await press(page, "Live dashboard");
	await press(page, "Review access");
	const button = await page.screen.findByRole("button", { name: action });
	assert.ok(disabled(button));
	for (const server of servers) {
		assert.ok(document.body.textContent!.includes(server.name));
		assert.ok(document.body.textContent!.includes(server.tool));
	}
	page.screen.getByRole("checkbox", { name: /I reviewed the sources/ }).focus();
	await page.user.keyboard(" ");
	button.focus();
	await page.user.keyboard("{Enter}");
}

it("reviews two sources for one cycle, preserves reported zero and missing buckets, and never schedules a manual run", async () => {
	const { page, state, binding, advance } = await fixture(0);
	// Decoding the same plan can reorder object keys. That must not change its meaning.
	const prepare = state.prepare;
	state.prepare = async (input) => {
		const plan = await prepare(input);
		const { version, ...rest } = plan.recipe;
		return { ...plan, recipe: { ...rest, version } };
	};
	await start(page, "Run once");
	await page.screen.findByRole("button", { name: "Discard result" });
	assert.deepEqual(state.prepared, [binding]);
	assert.equal(state.approved.length, 1);
	assert.deepEqual(
		state.approved[0]!.bindings.map((b) => b.source),
		servers.map((s) => s.id),
	);
	advance(300000);
	await page.loaded();
	const plots = document.querySelectorAll<HTMLElement>("[data-strata-plot]");
	assert.equal(plots.length, 2);
	plots[0].focus();
	await page.user.keyboard("{Home}");
	await waitFor(() => assert.match(plots[1].ariaValueText ?? "", /100 count/));
	assert.match(plots[0].ariaValueText ?? "", /\b0 count/);
	await page.user.keyboard("{ArrowRight}");
	await waitFor(() => assert.match(plots[1].ariaValueText ?? "", /No sample/));
	assert.match(plots[0].ariaValueText ?? "", /No sample/);
	await page.user.keyboard("{ArrowRight}{Enter}");
	await waitFor(() => assert.ok(document.querySelector("[data-strata-selection]"), "private selection"));
	assert.deepEqual(state.reads, ["grant-1"]);
	await press(page, "Discard result");
	await waitFor(() => assert.deepEqual(state.revoked, ["grant-1"]));
});

it("refreshes only on cadence, never overlaps, and aborts a pending cycle when the tab hides", async () => {
	const { page, state, advance, result } = await fixture();
	await start(page);
	await page.screen.findByRole("button", { name: "Pause" });
	assert.deepEqual(state.reads, ["grant-1"]);
	advance(59999);
	await page.loaded();
	assert.equal(state.reads.length, 1);
	advance(1);
	const time = new Date(result().createdAt).toISOString();
	await waitFor(() => assert.ok(document.querySelector(`time[datetime="${time}"]`), "next rolling window"));
	assert.equal(state.reads.length, 2);
	const late = Promise.withResolvers<DashboardResult>();
	state.answer = () => late.promise;
	advance(60000);
	await waitFor(() => assert.equal(state.reads.length, 3));
	advance(60000);
	await page.loaded();
	assert.equal(state.reads.length, 3);
	const show = (value: DocumentVisibilityState) => {
		Object.defineProperty(document, "visibilityState", { configurable: true, value });
		document.dispatchEvent(new Event("visibilitychange"));
	};
	try {
		show("hidden");
		await waitFor(() => assert.ok(state.signal?.aborted));
		late.resolve(result());
		await waitFor(() => assert.deepEqual(state.revoked, ["grant-1"]));
	} finally {
		show("visible");
		Reflect.deleteProperty(document, "visibilityState");
	}
	advance(120000);
	await page.loaded();
	assert.deepEqual(state.reads, ["grant-1", "grant-1", "grant-1"]);
	assert.equal(document.querySelector("[data-strata-plot]"), null);
	assert.ok(!page.screen.queryByRole("button", { name: "Pause" }));
});

for (const reason of ["expiry", "error", "close", "edit"] as const) {
	it(`stops live reads on ${reason} and does not retry or resume`, async () => {
		const { page, state, advance } = await fixture();
		await start(page);
		await page.screen.findByRole("button", { name: "Pause" });
		switch (reason) {
			case "close":
				await press(page, "Back to evidence");
				break;
			case "edit":
				await press(page, "Edit dashboard");
				break;
			case "error":
				state.answer = async () => {
					throw new Error("private-source-diagnostic");
				};
				advance(60000);
				break;
			case "expiry":
				advance(3600000);
				break;
		}
		await waitFor(() => assert.deepEqual(state.revoked, ["grant-1"]));
		advance(300000);
		await page.loaded();
		assert.equal(state.reads.length, reason === "error" ? 2 : 1);
		assert.ok(!document.body.textContent!.includes("private-source-diagnostic"));
		assert.ok(!page.screen.queryByRole("button", { name: "Pause" }));
	});
}

it("drops a late access review after leaving the dashboard and revokes its unused ticket", async () => {
	const { page, state, binding } = await fixture();
	const late = Promise.withResolvers<DashboardPlan>();
	const prepare = state.prepare;
	state.prepare = () => late.promise;
	await press(page, "Live dashboard");
	await press(page, "Review access");
	await waitFor(() => assert.equal(state.prepared.length, 1));
	await press(page, "Back to evidence");
	late.resolve(await prepare(binding));
	await waitFor(() => assert.deepEqual(state.revoked, ["grant-1"]));
	await page.screen.findByRole("button", { name: "Live dashboard" });
	assert.deepEqual(state.approved, []);
	assert.deepEqual(state.reads, []);
});

it("pauses reading on intentional inspection, keeps the selected value and clears it if access disappears", async () => {
	const { page, state, advance } = await fixture();
	await start(page);
	await page.screen.findByRole("button", { name: "Pause" });
	const plot = document.querySelector<HTMLElement>("[data-strata-plot]");
	assert.ok(plot);
	plot.focus();
	await page.user.keyboard("{Home}{Enter}");
	await waitFor(() => assert.deepEqual(state.paused, ["grant-1"]));
	advance(120000);
	await page.loaded();
	assert.deepEqual(state.reads, ["grant-1"]);
	assert.ok(document.querySelector("[data-strata-selection]"));
	state.current = false;
	advance(60000);
	await waitFor(() => assert.deepEqual(state.revoked, ["grant-1"]));
	assert.ok(!document.querySelector("[data-strata-selection],[data-strata-plot]"));
});

it("shows both queries and the live policy in German but never reads on denial", async () => {
	const { page, state, advance } = await fixture();
	page.setLanguage("de");
	await press(page, "Live-Dashboard");
	await press(page, "Zugriff prüfen");
	const start = await page.screen.findByRole("button", { name: "Live starten" });
	assert.ok(disabled(start));
	assert.match(document.body.textContent!, /Werkzeugaufrufe je Durchlauf: 2/);
	assert.match(document.body.textContent!, /Alle 60 Sekunden/);
	await page.user.click(page.screen.getByRole("checkbox", { name: /Quellen, Abfragen und Aktualisierung geprüft/ }));
	advance(120000);
	await page.loaded();
	await press(page, "Ablehnen");
	await waitFor(() => assert.deepEqual(state.revoked, ["grant-1"]));
	assert.deepEqual(state.approved, []);
	assert.deepEqual(state.reads, []);
});

for (const mode of ["empty", "all-null"] as const) {
	it(`labels an ${mode} panel without borrowing its neighbor’s zero`, async () => {
		const { page, state, result } = await fixture(0);
		const partial = result();
		const missing = partial.panels[1]!;
		if (mode === "empty") missing.series = [];
		else for (const sample of missing.series[0]!.samples) sample.value = null;
		state.answer = () => Promise.resolve(partial);
		await start(page, "Run once");
		await page.screen.findByRole("button", { name: "Discard result" });
		const west = document.querySelector('[data-strata-panel="samples-west"]');
		const east = document.querySelector<HTMLElement>('[data-strata-panel="samples-east"] [data-strata-plot]');
		assert.ok(west && east);
		assert.match(west.textContent!, /No data/);
		east.focus();
		await page.user.keyboard("{Home}");
		await waitFor(() => assert.match(east.ariaValueText ?? "", /\b0 count/));
		const plot = west.querySelector("[data-strata-plot]");
		if (mode === "empty") assert.equal(plot, null);
		else assert.match(plot?.ariaValueText ?? "", /No sample/);
		page.setLanguage("de");
		await waitFor(() => assert.match(west.textContent!, /Keine Daten/));
	});
}

it("rechecks saved tool versions, rejects drift and drops choices on import even with identical aliases", async () => {
	const { page, state, binding } = await fixture();
	await press(page, "Live dashboard");
	await press(page, "Edit dashboard");
	const canSave = () => !disabled(page.screen.getByRole("button", { name: "Review & save" }));
	state.changedTool = "west";
	await press(page, "Reuse saved sources");
	await page.screen.findByText(/Some saved tools are missing/);
	assert.equal(canSave(), false);
	assert.deepEqual(
		state.tools,
		servers.map((server) => server.id),
	);
	state.changedTool = "";
	await press(page, "Reuse saved sources");
	await waitFor(() => assert.ok(canSave(), "same fingerprints"));
	await importRecipe(page, binding.recipe);
	assert.equal(canSave(), false);
	assert.ok(!page.screen.queryByRole("button", { name: "Reuse saved sources" }));
	assert.deepEqual(state.reads, []);
});

it("clears the prior result on lost access without waiting for a pending refresh", async () => {
	const { page, state, advance, result } = await fixture();
	await start(page);
	await page.screen.findByRole("button", { name: "Pause" });
	const late = Promise.withResolvers<DashboardResult>();
	state.answer = () => late.promise;
	advance(60000);
	await page.screen.findByText(/Refreshing · previous result shown/);
	assert.ok(document.querySelector("[data-strata-plot]"));
	state.current = false;
	advance(1000);
	await page.screen.findByText(/Couldn’t verify access/);
	assert.ok(state.signal?.aborted);
	assert.ok(!document.querySelector("[data-strata-plot]"));
	late.resolve(result());
	await page.loaded();
	assert.ok(!document.querySelector("[data-strata-plot]"));
	assert.deepEqual(state.revoked, ["grant-1"]);
});

it("revokes a substituted query before offering approval", async () => {
	const { page, state } = await fixture();
	const prepare = state.prepare;
	state.prepare = async (input) => {
		const plan = structuredClone(await prepare(input));
		const query = plan.recipe.panels[1]!.query;
		assert.ok(query.kind === "json");
		query.args = JSON.stringify({ start: "${from}", end: "${to}", mode: "changed" });
		return plan;
	};
	await press(page, "Live dashboard");
	await press(page, "Review access");
	await waitFor(() => assert.deepEqual(state.revoked, ["grant-1"]));
	assert.ok(!page.screen.queryByRole("dialog"));
	assert.deepEqual(state.approved, []);
	assert.deepEqual(state.reads, []);
});

it("does not start a hidden dashboard; renews visible leases only while still opted in", async () => {
	const { page, state, advance } = await fixture(60, true, true);
	const visibility = (value: DocumentVisibilityState) => {
		Object.defineProperty(document, "visibilityState", { configurable: true, value });
		document.dispatchEvent(new Event("visibilitychange"));
	};
	try {
		visibility("hidden");
		await press(page, "Live dashboard");
		await waitFor(() => assert.ok(state.permissions, "loaded the saved preference"));
		await page.loaded();
		assert.equal(state.leases.length, 0);
		assert.deepEqual(state.prepared, []);
		visibility("visible");
		await waitFor(() => assert.ok(document.querySelector("[data-strata-plot]"), "first result"));
		const permissions = state.permissions;
		advance(3600000);
		await waitFor(() => assert.deepEqual(state.reads, ["grant-1", "grant-2"]));
		assert.ok(state.leases[0]?.aborted);
		assert.ok(state.permissions > permissions);
		assert.deepEqual(state.autoApproved, state.reads);
		assert.deepEqual(state.approved, []);
		await waitFor(() => assert.ok(document.querySelector("[data-strata-plot]"), "renewed result"));
		state.automatic = false;
		advance(3600000);
		await waitFor(() => assert.deepEqual(state.revoked, ["grant-1", "grant-2"]));
		await page.loaded();
		assert.ok(state.leases[1]?.aborted);
		assert.equal(state.leases.length, 2);
		assert.equal(state.prepared.length, 2);
		assert.equal(state.reads.length, 2);
	} finally {
		Reflect.deleteProperty(document, "visibilityState");
	}
});

it("does not restart an unsuccessful automatic read on page return or a timer", async () => {
	const { page, state, advance } = await fixture(60, true, true);
	state.answer = async () => {
		throw new Error("private failure");
	};
	await press(page, "Live dashboard");
	await waitFor(() => assert.deepEqual(state.revoked, ["grant-1"]));
	assert.ok(state.leases[0]?.aborted);
	window.dispatchEvent(new PageTransitionEvent("pagehide"));
	window.dispatchEvent(new PageTransitionEvent("pageshow"));
	advance(3600000);
	await page.loaded();
	assert.deepEqual(state.reads, ["grant-1"]);
	assert.equal(state.leases.length, 1);
	assert.doesNotMatch(document.body.textContent ?? "", /private failure/);
});

it("keeps the completion-based cadence across a lease boundary", async () => {
	const { page, state, advance } = await fixture(300, true, true);
	await press(page, "Live dashboard");
	await waitFor(() => assert.ok(document.querySelector("[data-strata-plot]"), "first result"));
	// A late timer leaves two minutes on the grant, less than a full interval after delivery.
	advance(58 * 60000);
	await waitFor(() => assert.equal(state.reads.length, 2));
	await page.loaded();
	advance(2 * 60000);
	await waitFor(() => assert.deepEqual(state.revoked, ["grant-1"]));
	await page.loaded();
	assert.equal(state.leases.length, 1);
	advance(3 * 60000);
	await waitFor(() => assert.deepEqual(state.reads, ["grant-1", "grant-1", "grant-2"]));
});

it("shows a UTC snapshot only on request and returns to the saved live cadence", async () => {
	const { page, state, advance } = await fixture(60, true, true);
	await press(page, "Live dashboard");
	await page.screen.findByText("Live");
	await press(page, "30 min");
	await press(page, "At time");
	const input = page.screen.getByLabelText("End (UTC)");
	const show = page.screen.getByRole("button", { name: "Show range" });
	for (const value of ["2025-12-02T11:59", "2026-01-01T12:01", ""]) {
		fireEvent.input(input, { target: { value } });
		await waitFor(() => assert.ok(disabled(show), `rejected ${value}`));
	}
	fireEvent.input(input, { target: { value: "2025-12-03T00:05" } });
	await waitFor(() => assert.ok(!disabled(show), "valid end time"));
	assert.deepEqual(state.ranges, []);
	await page.user.click(show);
	await page.screen.findByText("Snapshot");
	await page.screen.findByText("2025-12-02 23:35–2025-12-03 00:05 UTC");
	assert.ok(document.querySelector("[data-strata-plot]"));
	assert.ok(state.leases[0]?.aborted);
	advance(60000);
	await page.loaded();
	assert.deepEqual(state.ranges, [{ minutes: 30, to: Date.UTC(2025, 11, 3, 0, 5) }]);
	assert.deepEqual(state.reads, ["grant-1"]);
	await press(page, "Return to live");
	await page.screen.findByText("Live");
	assert.deepEqual(state.reads, ["grant-1", "grant-2"]);
	assert.deepEqual(state.revoked, ["grant-1", "snapshot-1"]);
	assert.ok(state.rangeLeases[0]?.aborted);
});

it("discards a snapshot without opting into live refresh, including after access loss", async () => {
	const { page, state, advance } = await fixture(60, true, true);
	state.automatic = false;
	await press(page, "Live dashboard");
	await press(page, "60 min");
	await press(page, "Show range");
	await page.screen.findByText("Snapshot");
	assert.ok(document.querySelector("[data-strata-plot]"));
	assert.deepEqual(state.ranges, [{ minutes: 60, to: null }]);
	state.current = false;
	advance(1000);
	await page.screen.findByText(/Couldn’t verify access/);
	assert.ok(!document.querySelector("[data-strata-plot]"));
	await press(page, "Discard range");
	assert.equal(state.automatic, false);
	assert.deepEqual(state.reads, []);
	assert.deepEqual(state.leases, []);
	assert.deepEqual(state.revoked, ["snapshot-1"]);
});

it("drops late historical replies after returning to live or hiding the dashboard", async () => {
	const { page, state, advance } = await fixture(60, true, true);
	await press(page, "Live dashboard");
	await page.screen.findByText("Live");
	await press(page, "30 min");
	for (const [i, action] of ["return", "hide"].entries()) {
		const late = Promise.withResolvers<void>();
		state.pendingRange = late.promise;
		await press(page, "Show range");
		await waitFor(() => assert.equal(state.ranges.length, i + 1));
		assert.equal(document.querySelector("[data-strata-plot]"), null, "clear the prior window during lookup");
		if (action === "return") {
			await press(page, "Return to live");
			await page.screen.findByText("Live");
		} else {
			window.dispatchEvent(new PageTransitionEvent("pagehide"));
			window.dispatchEvent(new PageTransitionEvent("pageshow"));
		}
		await waitFor(() => assert.ok(state.rangeSignal?.aborted, "canceled lookup"));
		assert.ok(state.rangeLeases[i]?.aborted);
		late.resolve();
		await waitFor(() => assert.ok(state.revoked.includes(`snapshot-${i + 1}`), "late ticket revoked"));
		assert.equal(page.screen.queryByText("Snapshot"), null);
		assert.equal(!!document.querySelector("[data-strata-plot]"), action === "return");
	}
	advance(60000);
	await page.loaded();
	assert.deepEqual(state.reads, ["grant-1", "grant-2"]);
	assert.deepEqual(state.revoked, ["grant-1", "snapshot-1", "grant-2", "snapshot-2"]);
});

it("reads immediately per visible dashboard and isolates refresh, hide and pause on the same board", async () => {
	const { page, view, state, advance, result } = await fixture(300, true, true);
	page.render(
		<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", height: "100%" }}>
			<section aria-label="First screen">{view}</section>
			<section aria-label="Second screen">{view}</section>
		</div>,
	);
	const first = await page.screen.findByRole("region", { name: "First screen" });
	const second = page.screen.getByRole("region", { name: "Second screen" });
	const open = async (screen: HTMLElement) =>
		page.user.click(await within(screen).findByRole("button", { name: "Live dashboard" }));
	const plotted = async (screen: HTMLElement, value: number) =>
		waitFor(() =>
			assert.ok(
				screen.querySelector<HTMLElement>("[data-strata-plot]")?.ariaValueText?.endsWith(`${value} count`),
				`${screen.ariaLabel} shows ${value}`,
			),
		);
	// The first screen's second read stalls while the other stays live.
	const late = Promise.withResolvers<DashboardResult>();
	state.answer = async () => {
		if (state.reads.length === 3) return late.promise;
		const snapshot = result();
		snapshot.panels[0].series[0].samples[0].value = 700 + state.reads.length;
		return snapshot;
	};
	await open(first);
	await plotted(first, 701);
	advance(60000);
	await open(second);
	await plotted(second, 702);
	assert.deepEqual(state.autoApproved, ["grant-1", "grant-2"]);
	assert.deepEqual(state.reads, state.autoApproved);
	assert.doesNotMatch(document.body.innerText, /Live on another screen|Waiting for next update/);
	advance(240000);
	await waitFor(() => assert.deepEqual(state.reads, ["grant-1", "grant-2", "grant-1"]));
	const pending = state.signal;
	advance(60000);
	await plotted(second, 704);
	assert.ok(pending && !pending.aborted);
	first.style.visibility = "hidden";
	await waitFor(() => assert.ok(pending?.aborted, "only the hidden screen cancels"));
	late.resolve(result());
	assert.ok(!state.leases[1].aborted);
	advance(300000);
	await plotted(second, 705);
	assert.ok(!first.querySelector("[data-strata-plot]"));
	assert.deepEqual(state.revoked, ["grant-1"]);
	await page.user.click(within(second).getByRole("button", { name: "Pause" }));
	await waitFor(() => assert.deepEqual(state.paused, ["grant-2"]));
	first.style.removeProperty("visibility");
	await plotted(first, 706);
	advance(300000);
	await plotted(first, 707);
	await plotted(second, 705);
	assert.deepEqual(state.autoApproved, ["grant-1", "grant-2", "grant-3"]);
	assert.deepEqual(state.reads, ["grant-1", "grant-2", "grant-1", "grant-2", "grant-2", "grant-3", "grant-3"]);
});
