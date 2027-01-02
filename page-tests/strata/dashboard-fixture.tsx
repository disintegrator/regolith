import assert from "node:assert/strict";
import { epochOf, sessionOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { Mentions } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { useThing } from "@earendil-works/pi-roam/v1/web";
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
export const press = async (page: ComponentPage, name: string) =>
	page.user.click(await page.screen.findByRole("button", { name }));
export const servers = [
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
		scheduled: (at: number) => [...timers].some((timer) => timer.at === at),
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
export async function fixture(
	refresh: DashboardRecipe["refresh"] = 60,
	saved = true,
	automatic = false,
	visits: Pick<DashboardCalls, "approveDashboardVisit" | "followDashboard"> = {},
) {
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
	const { clock, advance, scheduled } = scheduler();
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
	const calls: DashboardCalls = {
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
		// Mask the newer RPCs inherited from the real session hold for pre-v9 clients.
		approveDashboardVisit: undefined,
		followDashboard: undefined,
		...visits,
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
	page.render(<Local session={session} thing={thing} calls={calls} clock={clock} automatic={automatic} />);
	return { page, state, advance, binding, result, now: clock.now, scheduled };
}
