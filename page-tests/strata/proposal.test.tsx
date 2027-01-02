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
import { waitFor } from "@testing-library/dom";
import { type ComponentProps, useMemo } from "react";
import { Board, type Props } from "../../plugins/strata/board-view.tsx";
import {
	BoardKind,
	BoardView,
	type DashboardPlan,
	type DashboardProposal,
	type DashboardResult,
} from "../../plugins/strata/contract.ts";
import { type DashboardCalls, SessionDashboard } from "../../plugins/strata/dashboard-view.tsx";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import { dashboardWindow } from "../../plugins/strata/source/dashboard-args.ts";
import type {
	DashboardBinding,
	DashboardPresentation,
	DashboardRecipe,
} from "../../plugins/strata/source/dashboard-recipe.ts";
import { datadogTool } from "../../plugins/strata/source/datadog-template.ts";
import { boardPage } from "../../plugins/strata/web.tsx";

const recipe: DashboardRecipe = {
	version: 1,
	title: "Cloud study",
	minutes: 15,
	refresh: 60,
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
type Mode =
	| "home"
	| "mixed"
	| "stale"
	| "cold"
	| "ambiguous"
	| "incomplete"
	| "unsupported"
	| "capture"
	| "empty"
	| "saved"
	| "disabled"
	| "denied"
	| "pending"
	| "delayed"
	| "registering";
async function fixture(mode: Mode = "home") {
	function LocalSessionDashboard(props: ComponentProps<typeof SessionDashboard>) {
		assert.equal(props.board.workspace, session, "the inherited session, never project authority");
		const access = useMemo(() => ({ ...props.access, ...calls }), [props.access]);
		return <SessionDashboard {...props} access={access} />;
	}
	function Local(props: Props) {
		const { held } = props;
		const access = held.can.previewOnce;
		const previewOnce = useMemo(() => access && { ...access, dashboardSession: calls.dashboardSession }, [access]);
		return (
			<Board
				{...props}
				held={{ ...held, can: { ...held.can, previewOnce } }}
				sessionDashboard={LocalSessionDashboard}
			/>
		);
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
	for (const type of [Mentions, AgentConversation])
		page.calls.refuseHolds(type, "Dashboard must not open a conversation");
	const configured = structuredClone(recipe);
	const presentation: DashboardPresentation = {
		sourceHints: [
			{ alias: "sky", server: source.name, tool: tool.name },
			{ alias: "field", server: other.name, tool: "read_metrics" },
		],
		views: [
			{
				id: "total",
				title: "Combined samples",
				group: "Derived",
				display: "line",
				operation: "sum",
				align: "singleton",
				unit: "count",
				inputs: ["Dawn", "Dusk"],
			},
		],
	};
	if (mode === "mixed")
		configured.panels[1] = {
			...configured.panels[1],
			source: "field",
			query: {
				kind: "json",
				args: '{"from":"${from}","to":"${to}"}',
				rows: "rows",
				time: "time",
				value: "value",
				timestamp: "ms",
			},
		};
	const proposal: DashboardProposal = {
		id: "proposal",
		base: mode === "stale" ? 2 : 1,
		board: thing as Props["thing"],
		home: project,
		session,
		expiresAt: epochOf(Date.now() + 3600000),
		recipe: configured,
	};
	const binding: DashboardBinding = {
		recipe: configured,
		session,
		bindings: [{ alias: "sky", source: source.id, tool: tool.name, fingerprint: tool.fingerprint }],
	};
	if (mode === "mixed")
		binding.bindings.push({ alias: "field", source: other.id, tool: "read_metrics", fingerprint: tool.fingerprint });
	const visibility = (shown: boolean) =>
		page.things.setSwitch({ workspace: session, item: { kind: "thing", thing }, shown });
	if (mode === "denied") await visibility(false);
	const saved = mode === "saved" || mode === "disabled" || mode === "denied";
	const late = Promise.withResolvers<DashboardResult>();
	const delayed = Promise.withResolvers<DashboardProposal>();
	const registration = Promise.withResolvers<void>();
	const state = {
		offered: !saved && mode !== "empty",
		dismissed: [] as string[],
		listed: 0,
		checked: [] as string[],
		registered: saved ? binding : (null as DashboardBinding | null),
		enabled: saved && mode !== "disabled",
		events: [] as string[],
		reads: [] as string[],
		revoked: [] as string[],
		signal: undefined as AbortSignal | undefined,
		grants: 0,
		proposalSignal: undefined as AbortSignal | undefined,
		registrationSignal: undefined as AbortSignal | undefined,
		holds: [] as AbortSignal[],
	};
	const calls: DashboardCalls &
		Pick<NonNullable<Props["held"]["can"]["previewOnce"]>, "dashboardSession" | "holdDashboard"> = {
		dashboardSession: async () => (state.offered || state.registered ? session : null),
		holdDashboard: async ({ automatic }, ctx) => {
			const signal = ctx.abortSignal;
			assert.ok(signal);
			if (automatic) assert.ok(state.enabled, "automatic session hold requires opt-in");
			else assert.equal(mode, "cold");
			state.holds.push(signal);
			if (!signal.aborted)
				await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
			return null;
		},
		dashboardProposal: async (_, ctx) => {
			state.proposalSignal = ctx.abortSignal;
			return mode === "delayed" ? delayed.promise : state.offered ? structuredClone(proposal) : null;
		},
		dismissDashboardProposal: async ({ id }) => {
			state.offered = false;
			state.dismissed.push(id);
			return null;
		},
		dashboardSources: async () => {
			state.listed++;
			if (mode === "cold" && !state.holds.length) return [];
			return mode === "mixed" || mode === "ambiguous" || mode === "incomplete" ? [source, other] : [source];
		},
		dashboardTools: async ({ source }) => {
			state.checked.push(source);
			if (mode === "incomplete" && source === other.id) return [];
			const generic = { ...tool, name: "read_metrics" };
			return mode === "unsupported" ? [generic] : [generic, tool];
		},
		loadDashboard: async () => structuredClone(state.registered),
		dashboardPresentation: async ({ recipe: input }) => {
			assert.deepEqual(input, configured);
			return mode === "mixed" ? presentation : null;
		},
		registerDashboardProposalWithViews: async ({ presentation: shown, ...input }, ctx) => {
			assert.equal(mode, "mixed");
			assert.deepEqual(shown, presentation);
			state.events.push("views");
			return calls.registerDashboardProposal!(input, ctx);
		},
		registerDashboardProposal: async ({ id, base, binding: input, trustReadOnly }, ctx) => {
			state.events.push("register");
			if (mode === "registering") {
				state.registrationSignal = ctx.abortSignal;
				await registration.promise;
			}
			assert.equal(id, proposal.id);
			assert.equal(base, 1);
			assert.equal(trustReadOnly, true);
			assert.deepEqual(input, binding);
			state.offered = false;
			state.registered = structuredClone(input);
			return null;
		},
		dashboardAuto: async () => state.enabled,
		setDashboardAuto: async ({ base, binding: input, enabled }) => {
			state.events.push(enabled ? "enable" : "disable");
			assert.equal(base, 1);
			assert.deepEqual(input, state.registered);
			state.enabled = enabled;
			return null;
		},
		saveDashboard: async () => assert.fail("proposal bypassed registration"),
		removeDashboard: async () => assert.fail("unexpected deletion"),
		prepareDashboard: async ({ binding: input }): Promise<DashboardPlan> => {
			state.events.push("prepare");
			assert.ok(state.enabled);
			assert.deepEqual(input, state.registered);
			return {
				...proposal,
				id: `grant-${++state.grants}`,
				timeoutMs: 30000,
				bindings: input.bindings.map((item) => ({
					...item,
					name: item.source === source.id ? source.name : other.name,
					generation: "one",
				})),
			};
		},
		approveDashboard: async () => assert.fail("manual approval cannot start a live visit"),
		approveDashboardAuto: async ({ plan }) => {
			state.events.push("approve");
			assert.ok(state.enabled);
			return { id: plan.id };
		},
		dashboardCurrent: async () => state.enabled,
		refreshDashboard: async ({ id }, ctx) => {
			state.events.push("read");
			state.reads.push(id);
			state.signal = ctx.abortSignal;
			assert.ok(state.enabled);
			if (mode === "pending" && state.reads.length === 1) return late.promise;
			const result = readings();
			if (mode === "mixed") {
				result.panels[1].series[0].samples[0].value = 11;
				result.panels[1].series[0].samples[1].value = null;
			}
			return result;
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
		// Take a capture address before making the proposal available.
		state.offered = false;
		navigate(home);
		await page.screen.findByRole("button", { name: "Preview once" });
		const id = document.querySelector<HTMLElement>("[data-strata-capture]")?.dataset.strataCapture;
		assert.ok(id);
		state.offered = true;
		navigate(
			targetPath(
				[page.pi, page.team, project, session],
				{ kind: "thing", workspace: session, thing },
				{ kind: "view", view: BoardView },
				["capture", id],
			),
		);
	} else navigate(mode === "stale" ? path : home);
	return { page, home, path, state, binding, proposal, late, visibility, delayed, registration };
}

const enable = "Enable live dashboard";
const plot = "[data-strata-dashboard] [data-strata-plot]";
function noSetup(page: ComponentPage) {
	assert.ok(!page.screen.queryByRole("dialog"));
	assert.ok(!page.screen.queryByRole("checkbox"));
	assert.ok(!page.screen.queryByRole("textbox", { name: "Dashboard title" }));
	assert.ok(
		!page.screen.queryByRole("button", {
			name: /Find (compatible )?sources|Review & save|Review access|Save privately|Run once|Start live|Choose server|Edit dashboard/,
		}),
	);
	assert.ok(!page.screen.queryByText("Choose a session for this dashboard"));
	assert.ok(!document.querySelector("[data-strata-sample],[data-strata-preview]"));
}
async function ready(page: ComponentPage) {
	const button = await page.screen.findByRole("button", { name: enable });
	await waitFor(() => assert.ok(!disabled(button), "matched server ready for enable"));
	return button;
}
async function charts(page: ComponentPage) {
	await waitFor(() => assert.equal(document.querySelectorAll(plot).length, 2, "both live charts"));
	assert.ok(!document.querySelector("[data-strata-waiting]"));
	noSetup(page);
	const plots = document.querySelectorAll<HTMLElement>(plot);
	plots[0].focus();
	await page.user.keyboard("{Home}");
	await waitFor(() => assert.match(plots[1].ariaValueText ?? "", /811 count/));
	assert.match(plots[0].ariaValueText ?? "", /810 count/);
}
function visible(value: DocumentVisibilityState) {
	Object.defineProperty(document, "visibilityState", { configurable: true, value });
	document.dispatchEvent(new Event("visibilitychange"));
	if (value === "visible") Reflect.deleteProperty(document, "visibilityState");
}

it("opens the proposed dashboard at project home and plots both series after one Enable action", async () => {
	const { page, state, binding, home } = await fixture();
	const button = await ready(page);
	noSetup(page);
	assert.equal(location.pathname + location.search, home);
	assert.equal(state.registered, null);
	assert.equal(state.holds.length, 0);
	assert.deepEqual(state.events, []);
	assert.deepEqual(state.checked, [source.id]);
	assert.ok(document.body.textContent!.includes(source.name));
	assert.ok(document.body.textContent!.includes(tool.name));
	assert.ok(page.screen.getByText(/Each visible screen runs its own 2 queries immediately and every 60 seconds/));
	assert.equal(document.querySelectorAll(plot).length, 0);
	assert.equal(document.querySelectorAll("[data-strata-panel][data-strata-waiting]").length, 2);
	await page.user.click(button);
	await charts(page);
	assert.deepEqual(state.events, ["register", "enable", "prepare", "approve", "read"]);
	assert.deepEqual(state.registered, binding);
	assert.equal(location.pathname + location.search, home);
	assert.ok(
		!page.calls.log.some(({ method }) => /mcp|dashboardSources|refreshDashboard|supply|revise|freeze/i.test(method)),
	);
});

it("matches a mixed proposal by exact destinations, then projects only the requested sum and keeps gaps", async () => {
	const { page, state, binding } = await fixture("mixed");
	const button = await ready(page);
	await page.loaded();
	assert.deepEqual(state.checked, [source.id, other.id]);
	assert.deepEqual(state.events, []);
	assert.equal(state.holds.length, 0);
	for (const label of [source.name, other.name, "read_metrics", tool.name])
		assert.ok(document.body.textContent!.includes(label));
	const waiting = document.querySelectorAll("[data-strata-waiting]");
	assert.equal(waiting.length, 1);
	assert.equal(waiting[0].getAttribute("aria-label"), "Combined samples");
	await page.user.click(button);
	const slider = await page.screen.findByRole("slider");
	assert.deepEqual(state.events, ["views", "register", "enable", "prepare", "approve", "read"]);
	assert.deepEqual(state.registered, binding);
	assert.equal(slider.closest("[data-strata-panel]")?.getAttribute("data-strata-panel"), "total");
	assert.equal(document.querySelectorAll(plot).length, 1);
	slider.focus();
	await page.user.keyboard("{Home}");
	await waitFor(() => assert.match(slider.ariaValueText ?? "", /821 count/));
	await page.user.keyboard("{ArrowRight}");
	await waitFor(() => assert.match(slider.ariaValueText ?? "", /No sample/));
});

it("opens saved approval directly to charts, with setup behind Settings and a persistent opt-out", async () => {
	const { page, state, path } = await fixture("saved");
	await charts(page);
	assert.deepEqual(state.events, ["prepare", "approve", "read"]);
	assert.ok(!page.screen.queryByRole("button", { name: enable }));
	assert.ok(!page.screen.queryByRole("button", { name: "Disable live dashboard" }));
	await page.user.click(await page.screen.findByText("Settings", { selector: "summary" }));
	await press(page, "Disable live dashboard");
	await waitFor(() => assert.equal(state.enabled, false));
	navigate(path);
	await page.loaded();
	await ready(page);
	assert.ok(!document.querySelector(plot));
	assert.deepEqual(state.reads, ["grant-1"]);
});

it("never reads an ordinary saved registration without an explicit live opt-in", async () => {
	const { page, state } = await fixture("disabled");
	const button = await ready(page);
	await page.loaded();
	assert.deepEqual(state.events, []);
	await page.user.click(button);
	await charts(page);
	assert.deepEqual(state.events, ["enable", "prepare", "approve", "read"]);
});

it("aborts the hidden read, rejects late data and resumes with a fresh grant on return", async () => {
	const { page, state, late } = await fixture("pending");
	await page.user.click(await ready(page));
	await waitFor(() => assert.deepEqual(state.reads, ["grant-1"]));
	const signal = state.signal;
	try {
		visible("hidden");
		await waitFor(() => assert.ok(signal?.aborted, "in-flight refresh cancelled"));
		late.resolve(readings());
		await page.loaded();
		assert.deepEqual(state.revoked, ["grant-1"]);
		assert.ok(state.holds[0]?.aborted);
		assert.deepEqual(state.reads, ["grant-1"]);
		assert.ok(!document.querySelector(plot));
	} finally {
		visible("visible");
	}
	await charts(page);
	assert.deepEqual(state.reads, ["grant-1", "grant-2"]);
	assert.equal(state.events.filter((e) => e === "enable").length, 1);
});

it("does not revive a manual pause on visibility change", async () => {
	const { page, state } = await fixture("saved");
	await charts(page);
	await press(page, "Pause");
	await page.screen.findByRole("button", { name: "Resume" });
	visible("hidden");
	await page.loaded();
	visible("visible");
	await page.loaded();
	assert.deepEqual(state.reads, ["grant-1"]);
	await press(page, "Resume");
	await waitFor(() => assert.deepEqual(state.reads, ["grant-1", "grant-2"]));
});

it("never substitutes project access when the target session cannot inherit the board", async () => {
	const { page, state } = await fixture("denied");
	await page.screen.findByText(/Couldn’t open this dashboard/);
	assert.equal(state.listed, 0);
	assert.ok(!document.body.textContent!.includes(recipe.title));
	assert.deepEqual(state.events, []);
});

it("withdraws the readings when the session loses access to a visible board", async () => {
	const { page, state, visibility } = await fixture("saved");
	await charts(page);
	await visibility(false);
	await page.screen.findByText(/Couldn’t open this dashboard/);
	assert.ok(!document.querySelector(plot));
	assert.deepEqual(state.reads, ["grant-1"]);
});

for (const [mode, notice] of [
	["ambiguous", /Several servers offer/],
	["unsupported", /No connected server offers/],
	["incomplete", /Couldn’t verify sources/],
] as const) {
	it(`does not grant live access for an ${mode} catalog`, async () => {
		const { page, state } = await fixture(mode);
		await page.screen.findByText(notice);
		const button = page.screen.queryByRole("button", { name: enable });
		assert.ok(!button || disabled(button));
		assert.deepEqual(state.events, []);
		assert.equal(state.registered, null);
		if (mode === "ambiguous") {
			await page.user.click(await page.screen.findByText("Settings", { selector: "summary" }));
			const selector = '[data-strata-dashboard-server="sky"]';
			const picker = await waitFor(() => {
				const button = document.querySelector<HTMLElement>(`${selector}:is(button),${selector} button`);
				assert.ok(button && !disabled(button), "server picker inside Settings");
				return button;
			});
			picker.focus();
			await page.user.keyboard("{Enter}");
			(await page.screen.findByRole("menuitemradio", { name: /First fixture/ })).focus();
			await page.user.keyboard("{Enter}");
			await ready(page);
			assert.deepEqual(state.events, []);
		}
	});
}

it("keeps a deep link on its capture until the dashboard is opened", async () => {
	const { page, state, proposal } = await fixture("capture");
	const open = await page.screen.findByRole("button", { name: "Live dashboard" });
	const capture = document.querySelector<HTMLElement>("[data-strata-capture]")?.dataset.strataCapture;
	assert.ok(capture);
	assert.equal(state.listed, 0);
	await page.user.click(open);
	await ready(page);
	page.setLanguage("de");
	await page.screen.findByRole("button", { name: "Live-Dashboard aktivieren" });
	assert.ok(
		page.screen.getByText(
			/Jeder sichtbare Bildschirm führt unabhängig von den anderen sofort und alle 60 Sekunden 2 Abfragen aus/,
		),
	);
	await page.user.click(await page.screen.findByText("Einstellungen", { selector: "summary" }));
	await press(page, "Vorschlag verwerfen");
	await waitFor(() => assert.deepEqual(state.dismissed, [proposal.id]));
	await waitFor(() =>
		assert.equal(document.querySelector<HTMLElement>("[data-strata-capture]")?.dataset.strataCapture, capture),
	);
	assert.deepEqual(state.events, []);
});

it("preserves ordinary evidence and hides dashboard setup behind an explicit advanced action", async () => {
	const { page, state } = await fixture("empty");
	await page.screen.findByRole("button", { name: "Advanced dashboard setup" });
	assert.ok(document.querySelector("[data-strata-evidence]"));
	assert.equal(state.listed, 0);
	assert.deepEqual(state.events, []);
});

it("starts a cold session only on request without authorizing a metric read", async () => {
	const { page, state } = await fixture("cold");
	const start = await page.screen.findByRole("button", { name: "Connect to Datadog" });
	assert.equal(state.holds.length, 0);
	assert.deepEqual(state.events, []);
	await page.user.click(start);
	const button = await ready(page);
	assert.equal(state.holds.length, 1);
	assert.deepEqual(state.events, []);
	await page.user.click(button);
	await charts(page);
	assert.deepEqual(state.events, ["register", "enable", "prepare", "approve", "read"]);
});

it("reopens the same approved dashboard at its session with fresh approval but no setup", async () => {
	const { page, state, path } = await fixture();
	await page.user.click(await ready(page));
	await charts(page);
	navigate(path);
	await waitFor(() => assert.deepEqual(state.reads, ["grant-1", "grant-2"]));
	await charts(page);
	assert.ok(state.holds[0]?.aborted);
	assert.deepEqual(state.events, ["register", "enable", "prepare", "approve", "read", "prepare", "approve", "read"]);
});

for (const mode of ["stale", "capture"] as const) {
	it(`rechecks a ${mode} invitation before revealing the draft`, async () => {
		const { page, state } = await fixture(mode);
		if (mode === "capture") {
			const open = await page.screen.findByRole("button", { name: "Live dashboard" });
			state.offered = false;
			await page.user.click(open);
		}
		await page.screen.findByText(/The proposal changed, expired/);
		assert.ok(!document.body.textContent!.includes(recipe.title));
		assert.equal(state.listed, 0);
		assert.deepEqual(state.events, []);
	});
}

it("aborts a delayed proposal and discards the private response after session loss", async () => {
	const { page, state, visibility, proposal, delayed } = await fixture("delayed");
	await waitFor(() => assert.ok(state.proposalSignal, "waiting for session-scoped offer"));
	await visibility(false);
	await page.screen.findByText(/Couldn’t open this dashboard/);
	assert.ok(state.proposalSignal?.aborted);
	delayed.resolve(proposal);
	await page.loaded();
	assert.ok(!document.body.textContent!.includes(recipe.title));
	assert.equal(state.listed, 0);
	assert.deepEqual(state.events, []);
});

it("rechecks authorization after a pane is restored and never revives a disabled visit", async () => {
	const { page, state } = await fixture("saved");
	await charts(page);
	const pane = document.querySelector<HTMLElement>("[data-strata-dashboard]");
	assert.ok(pane);
	pane.style.visibility = "hidden";
	await waitFor(() => assert.ok(state.holds[0]?.aborted, "hidden pane releases session"));
	assert.ok(!document.querySelector(plot));
	state.enabled = false;
	pane.style.removeProperty("visibility");
	await page.screen.findByText(/Couldn’t verify access/);
	assert.equal(state.holds.length, 1);
	assert.deepEqual(state.events, ["prepare", "approve", "read"]);
});

it("cannot authorize a live visit from a registration response delayed across suspension", async () => {
	const { page, state, registration } = await fixture("registering");
	await page.user.click(await ready(page));
	await waitFor(() => assert.ok(state.registrationSignal, "registration began"));
	try {
		visible("hidden");
		assert.ok(state.registrationSignal?.aborted, "cancel unfinished authorization on hide");
	} finally {
		visible("visible");
		registration.resolve();
	}
	await page.loaded();
	assert.equal(state.enabled, false);
	assert.deepEqual(state.events, ["register"]);
});
