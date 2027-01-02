// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { epochOf, invalid, sessionOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { Mentions } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { targetPath } from "@earendil-works/pi-roam/v1/testing";
import { componentPage, type ComponentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { navigate, useThing } from "@earendil-works/pi-roam/v1/web";
import { waitFor, within } from "@testing-library/dom";
import { BOARD_READ } from "../../plugins/strata/board-view.tsx";
import { type BoardId, BoardKind, BoardView, type McpPlan } from "../../plugins/strata/contract.ts";
import { type McpCalls, McpPreview } from "../../plugins/strata/mcp-view.tsx";
import { messages } from "../../plugins/strata/messages.ts";
import type { Capture } from "../../plugins/strata/model.ts";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import facet from "../../plugins/strata/web.tsx";

const facets = [{ name: strataPlugin.name, facet }];
const press = async (page: ComponentPage, name: string) =>
	page.user.click(await page.screen.findByRole("button", { name }));
const disabled = (button: Element) =>
	button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true";
const database = "sample:db-1";
const query = "sum:gcp.cloudsql.database.postgresql.new_connection_count{database_id:sample:db-1}.as_count()";
const server = { id: "demo-server", name: "Local fixture" };

it("does not offer session queries outside a session or look for servers on board open", async () => {
	const page = await componentPage({ facets });
	page.show(await page.make(BoardKind, { name: "Demo", input: {} }), BoardView);
	await page.screen.findByRole("button", { name: "Preview once" });
	await page.loaded();
	assert.ok(!page.screen.queryByRole("button", { name: "Check Datadog MCP" }));
	assert.ok(!page.calls.log.some(({ method }) => /mcp/i.test(method)));
});

// Real session path and inherited board. The enabled cases supply only local, deterministic responses to the
// six board methods. No worker, model, external server or credentials are involved.
function Local({ session, thing, calls }: { session: SessionId; thing: BoardId; calls?: McpCalls }) {
	const board = useThing(BoardKind, session, thing, BOARD_READ);
	if (board.kind !== "ready") return null;
	const { can, data } = board.held;
	const access = can.edit && can.previewOnce;
	return (
		access && (
			<McpPreview
				board={{ workspace: session, thing }}
				base={data.manifest.revision}
				access={{ ...access, ...calls }}
			/>
		)
	);
}

async function sessionBoard(page: ComponentPage) {
	const session = sessionOf(
		await page.things.makeWorkspace({
			kind: SessionWorkspace.name,
			workspace: page.team,
			name: "Demo session",
			input: { model: null, location: null },
			by: { kind: "person", person: page.person },
		}),
	);
	const thing = await page.make(BoardKind, { name: "Sample board", input: {} });
	for (const type of [Mentions, AgentConversation]) page.calls.refuseHolds(type, "Preview must not wake a worker");
	return { session, thing };
}

it("opens the disabled MCP preview from a session board and returns to the same evidence and synthetic feed", async () => {
	const page = await componentPage({ facets, as: "owner" });
	const { session, thing } = await sessionBoard(page);
	// show mounts the page at Team; navigate to that same board through its session.
	page.show(thing, BoardView);
	navigate(
		targetPath(
			[page.pi, page.team, session],
			{ kind: "thing", workspace: session, thing },
			{ kind: "view", view: BoardView },
		),
	);
	const previewCalls = () =>
		page.calls.log
			.map((call) => call.method)
			.filter((name) =>
				/mcp|dashboardSources|dashboardTools|prepareDashboard|approveDashboard|refreshDashboard/i.test(name),
			);
	await page.screen.findByRole("button", { name: "Advanced dashboard setup" });
	const original = document.querySelector<HTMLElement>("[data-strata-capture]")?.dataset.strataCapture;
	assert.ok(original);
	assert.ok(document.querySelector("[data-strata-evidence]"));
	assert.ok(!page.screen.queryByRole("button", { name: "Check Datadog MCP" }));
	await press(page, "Advanced dashboard setup");
	await page.user.click(await page.screen.findByText("Other private previews", { selector: "summary" }));
	await page.screen.findByRole("button", { name: "Check Datadog MCP" });
	await page.loaded();
	assert.deepEqual(previewCalls(), []);
	await press(page, "Check Datadog MCP");
	await page.screen.findByText(/reads are not enabled.*No worker was started/);
	await press(page, "Close preview");
	await press(page, "Back to evidence");
	await page.screen.findByRole("button", { name: "Open synthetic dashboard" });
	assert.equal(document.querySelector<HTMLElement>("[data-strata-capture]")?.dataset.strataCapture, original);
	await press(page, "Open synthetic dashboard");
	await waitFor(() => assert.ok(document.querySelector("[data-strata-preview] [data-strata-plot]"), "synthetic feed"));
	await page.loaded();
	assert.deepEqual(previewCalls(), ["mcpEnabled"]);
	assert.ok(!page.calls.log.some(({ contract }) => contract === AgentConversation.name || contract === Mentions.name));
});

async function fixture(mode: "enabled" | "disabled" | "phone" = "enabled") {
	const page = await componentPage({
		facets,
		as: "owner",
		...(mode === "phone" ? { language: "de", viewport: { width: 360, height: 720, phone: true } } : {}),
	});
	const { session, thing } = await sessionBoard(page);
	const source = mode === "phone" ? { ...server, name: "W".repeat(120) } : server;
	const plan: McpPlan = {
		id: "private-ticket",
		session,
		source: source.id,
		name: source.name,
		fingerprint: "listing-version",
		board: thing,
		base: 1,
		home: page.team,
		database,
		window: { from: epochOf(60000), to: epochOf(960000) },
		query,
		tool: "get_datadog_metric",
		expiresAt: Date.now() + 300000,
		bytes: 65536,
		timeoutMs: 10000,
		stepMs: 60000,
		buckets: 15,
	};
	const snapshot: Capture = {
		id: "private-capture",
		revision: 1,
		createdAt: epochOf(1000000),
		definition: {
			scope: { window: plan.window, stepMs: plan.stepMs, service: "database", region: "all" },
			panels: [{ id: "connections", title: "New connections", kind: "plot", input: "series" }],
			links: [],
		},
		frames: {
			version: "connections.v1",
			coverage: plan.window,
			truncated: false,
			events: [],
			logs: [],
			spans: [],
			series: [
				{
					id: "connections",
					label: "New connections",
					unit: "count",
					aggregation: "sum",
					stepMs: plan.stepMs,
					offsetMs: 0,
					samples: Array.from({ length: 15 }, (_, i) => ({
						at: epochOf(plan.window.from + i * plan.stepMs),
						value: i === 1 ? null : i * 3,
					})),
				},
			],
		},
	};
	const state = {
		enabled: 0,
		lists: 0,
		current: () => Promise.resolve(true),
		checking: undefined as AbortSignal | undefined,
		servers: [source],
		prepared: [] as { base: number; source: string; database: string }[],
		approved: [] as McpPlan[],
		revoked: [] as string[],
		signal: undefined as AbortSignal | undefined,
		prepare: () => Promise.resolve(plan),
		answer: () => Promise.resolve(snapshot),
	};
	const calls: McpCalls = {
		mcpEnabled: async () => {
			state.enabled++;
			return true;
		},
		mcpSources: async () => {
			state.lists++;
			return state.servers;
		},
		prepareMcp: (input) => {
			state.prepared.push(input);
			return state.prepare();
		},
		mcpCurrent: async ({ id }, ctx) => {
			state.checking = ctx.abortSignal;
			return id === plan.id && state.current();
		},
		approveMcp: async ({ plan: approved }, ctx) => {
			state.approved.push(approved);
			state.signal = ctx.abortSignal;
			return { snapshot: await state.answer() };
		},
		revokeMcp: async ({ id }) => {
			state.revoked.push(id);
			return null;
		},
	};
	page.render(<Local session={session} thing={thing} calls={mode === "disabled" ? undefined : calls} />);
	return { page, state, plan, snapshot };
}

async function enter(page: ComponentPage) {
	await press(page, "Check Datadog MCP");
	await page.user.click(await page.screen.findByRole("radio", { name: /Local fixture.*demo-server/ }));
	await page.user.type(page.screen.getByRole("textbox", { name: "Database ID (database_id)" }), database);
	await press(page, "Review query");
}
async function consent(page: ComponentPage) {
	await enter(page);
	const run = await page.screen.findByRole("button", { name: "Run once via session" });
	assert.ok(disabled(run));
	await page.user.click(page.screen.getByRole("checkbox", { name: "I checked the session, server and query" }));
	return run;
}

it("checks the disabled server only on request and never lists servers or starts a worker", async () => {
	const { page } = await fixture("disabled");
	await page.screen.findByRole("button", { name: "Check Datadog MCP" });
	await page.loaded();
	const calls = () => page.calls.log.map((call) => call.method).filter((name) => /mcp/i.test(name));
	assert.deepEqual(calls(), []);
	await press(page, "Check Datadog MCP");
	await page.screen.findByText(/reads are not enabled.*No worker was started/);
	await page.loaded();
	assert.deepEqual(calls(), ["mcpEnabled"]);
	assert.ok(!page.screen.queryByRole("textbox"));
});

it("has an empty state when the running session has no eligible MCP server", async () => {
	const { page, state } = await fixture();
	state.servers = [];
	await press(page, "Check Datadog MCP");
	await page.screen.findByText(/no eligible, already-connected MCP server/);
	assert.equal(state.lists, 1);
	assert.deepEqual(state.prepared, []);
	assert.ok(!page.screen.queryByRole("checkbox"));
});

it("requires an explicit server choice and one exact database ID; denial forgets the input and approval", async () => {
	const { page, state, plan } = await fixture();
	await page.screen.findByRole("button", { name: "Check Datadog MCP" });
	assert.equal(state.enabled, 0);
	assert.equal(state.lists, 0);
	await press(page, "Check Datadog MCP");
	const field = await page.screen.findByRole<HTMLInputElement>("textbox", { name: "Database ID (database_id)" });
	assert.ok(field.hasAttribute("data-sensitive"), "Pi key diagnostics omit the database input");
	assert.equal(field.autocomplete, "off");
	const prepare = page.screen.getByRole("button", { name: "Review query" });
	await page.user.type(field, database);
	assert.ok(disabled(prepare), "no implicit selection of the only server");
	await page.user.clear(field);
	await page.user.click(page.screen.getByRole("radio"));
	await page.user.type(field, "sample:*");
	assert.ok(disabled(prepare));
	assert.equal(field.getAttribute("aria-invalid"), "true");
	assert.deepEqual(state.prepared, []);
	await page.user.clear(field);
	await page.user.type(field, database);
	await page.user.click(prepare);
	await page.user.click(await page.screen.findByRole("checkbox"));
	await press(page, "Deny");
	await waitFor(() => assert.deepEqual(state.revoked, [plan.id]));
	await press(page, "Check Datadog MCP");
	assert.equal((await page.screen.findByRole<HTMLInputElement>("textbox")).value, "");
	assert.ok(!page.screen.queryByRole("radio", { checked: true }));
	assert.equal(state.approved.length, 0);
});

it("reviews the fixed plan, runs only after consent and privately shows all 15 minutes with a distinct gap", async () => {
	const { page, plan, state, snapshot } = await fixture();
	const address = location.href;
	const run = await consent(page);
	const sheet = page.screen.getByRole("dialog", { name: "New connections · Datadog MCP" });
	const text = sheet.textContent!;
	assert.match(text, /session’s agent permission.*not your personal access.*Demo session.*Local fixture.*demo-server/);
	assert.match(text, /Connected at the worker’s last report.*endpoint can change/);
	assert.match(text, /sample:db-1.*Sample board.*Revision 1.*get_datadog_metric/);
	assert.ok(text.includes(query));
	assert.match(
		text.replace(/\s/g, ""),
		/"interval":60000.*"raw_data":true.*"response_format":"timeseries".*"max_tokens":2000.*"telemetry"/,
	);
	assert.match(text, /Requested: 15 complete minutes at 60-second intervals\. Some counts may be missing\./);
	assert.match(text, /One Strata invocation.*MCP may retry internally.*Actual cost unknown/);
	assert.match(
		text,
		/10 seconds.*buffers the reply.*65536-byte limit.*does not save or share.*diagnostics may record errors/,
	);
	assert.deepEqual(
		Array.from(sheet.querySelectorAll("time"), (time) => Date.parse(time.dateTime)),
		[plan.window.from, plan.window.to, plan.expiresAt],
	);
	assert.deepEqual(state.prepared, [{ base: 1, source: server.id, database }]);
	assert.deepEqual(state.approved, []);
	run.focus();
	await page.user.keyboard("{Enter}");
	const table = await within(sheet).findByRole("table", {
		name: "Counts reported for 14 of 15 minutes",
		description: /missing, not zero\.$/,
	});
	assert.ok(
		document.activeElement === within(sheet).getByRole("heading", { name: "Private result · New connections" }),
	);
	const samples = Array.from(table.querySelectorAll("tbody tr"), (row) => ({
		at: Date.parse(row.querySelector("time")!.dateTime),
		value: row.querySelector("td")!.textContent,
	}));
	assert.deepEqual(
		samples,
		snapshot.frames.series[0]!.samples.map(({ at, value }) => ({
			at,
			value: value === null ? "No data" : String(value),
		})),
	);
	assert.deepEqual(state.approved, [plan]);
	assert.equal(location.href, address);
	assert.ok(!sheet.querySelector("a"));
	assert.ok(!within(sheet).queryByRole("button", { name: /save|share|ask|retry|run once/i }));
	await press(page, "Discard result");
	await waitFor(() => assert.deepEqual(state.revoked, [plan.id]));
	await page.loaded();
	assert.ok(!document.body.textContent!.includes(database));
	assert.ok(!page.calls.log.some(({ method }) => /mcp|once|pilot|submit|poll|ask|freeze/i.test(method)));
});

it("keeps a reported zero and explains the five missing recent minutes without refreshing", async () => {
	const { page, state, snapshot, plan } = await fixture();
	// The worker keeps every requested slot and marks omitted trailing minutes as null.
	const series = snapshot.frames.series[0]!;
	series.samples = series.samples.map(({ at }, i) => ({ at, value: i < 10 ? i : null }));
	await page.user.click(await consent(page));
	const table = await page.screen.findByRole("table", {
		name: "Counts reported for 10 of 15 minutes",
		description: /missing, not zero.*recent minutes may arrive late.*preview won’t refresh/,
	});
	const cells = Array.from(table.querySelectorAll("tbody td"));
	assert.equal(cells.length, 15);
	assert.deepEqual(
		cells.slice(0, 10).map((cell) => cell.textContent),
		Array.from({ length: 10 }, (_, i) => String(i)),
	);
	for (const cell of cells.slice(10)) {
		assert.equal(cell.textContent, "No data");
		assert.ok(!cell.querySelector('[aria-hidden="true"]'), "a missing count has no bar");
	}
	page.setLanguage("de");
	const translated = await page.screen.findByRole("table", {
		name: "Zählwerte für 10 von 15 Minuten",
		description: /nicht für 0 Verbindungen.*können verspätet eintreffen.*aktualisiert sich nicht/,
	});
	assert.equal(within(translated).getAllByText("Keine Daten").length, 5);
	await press(page, "Ergebnis verwerfen");
	await page.loaded();
	assert.deepEqual(state.approved, [plan]);
	assert.deepEqual(state.revoked, [plan.id]);
	assert.ok(!document.body.textContent!.includes(database));
});

it("revokes a late preparation after Escape without reviving the sheet", async () => {
	const { page, state, plan } = await fixture();
	const late = Promise.withResolvers<McpPlan>();
	state.prepare = () => late.promise;
	await enter(page);
	await page.screen.findByText(/fixing the UTC window/);
	await page.user.keyboard("{Escape}");
	await waitFor(() => assert.ok(!page.screen.queryByRole("dialog")));
	late.resolve(plan);
	await waitFor(() => assert.deepEqual(state.revoked, [plan.id]));
	assert.deepEqual(state.approved, []);
	assert.ok(!page.screen.queryByRole("dialog"));
});

it("cancels an invocation, drops late data and makes no retry", async () => {
	const { page, state, plan, snapshot } = await fixture();
	const late = Promise.withResolvers<Capture>();
	state.answer = () => late.promise;
	await page.user.click(await consent(page));
	const cancel = await page.screen.findByRole("button", { name: "Cancel read" });
	await page.user.keyboard("{Tab}");
	assert.ok(document.activeElement === cancel, "Cancel is the next keyboard action");
	await page.user.keyboard("{Enter}");
	assert.ok(state.signal?.aborted);
	late.resolve(snapshot);
	await page.screen.findByText(/Cancelled.*Strata won’t repeat/);
	await page.loaded();
	assert.deepEqual(state.revoked, [plan.id]);
	assert.equal(state.approved.length, 1);
	assert.ok(!page.screen.queryByRole("table"));
	assert.ok(!document.body.textContent!.includes(database));
});

it("aborts a pending review check on approval and ignores a stale negative response", async () => {
	const { page, state } = await fixture();
	const run = await consent(page);
	const late = Promise.withResolvers<boolean>();
	state.checking = undefined;
	state.current = () => late.promise;
	const pending = await waitFor(
		() => {
			assert.ok(state.checking, "next review check");
			return state.checking;
		},
		{ timeout: 2200 },
	);
	state.current = () => Promise.resolve(true);
	await page.user.click(run);
	assert.ok(pending?.aborted);
	late.resolve(false);
	await page.screen.findByRole("table");
	await page.loaded();
	assert.ok(!page.screen.queryByText(/Access or readiness could not be verified/));
	assert.equal(state.approved.length, 1);
});

it("withdraws the private result when the worker report or access is no longer current", async () => {
	const { page, state, plan } = await fixture();
	await page.user.click(await consent(page));
	await page.screen.findByRole("table");
	state.current = () => Promise.resolve(false);
	await page.screen.findByText(/Access or readiness could not be verified/, {}, { timeout: 2200 });
	assert.deepEqual(state.revoked, [plan.id]);
	assert.ok(!page.screen.queryByRole("table"));
	assert.ok(!document.body.textContent!.includes(database));
});

it("refuses a mismatched query and never displays the substituted text", async () => {
	const { page, state, plan } = await fixture();
	plan.query = "not-the-reviewed-query";
	await enter(page);
	await page.screen.findByText(/Could not prepare this query/);
	assert.deepEqual(state.revoked, [plan.id]);
	assert.ok(!page.screen.queryByText(plan.query));
	assert.deepEqual(state.approved, []);
});

it("never offers an expired plan", async () => {
	const { page, state, plan } = await fixture();
	plan.expiresAt = Date.now() - 1;
	await enter(page);
	await page.screen.findByText(/The review expired/);
	assert.deepEqual(state.revoked, [plan.id]);
	assert.deepEqual(state.approved, []);
	assert.ok(!page.screen.queryByRole("checkbox"));
});

const diagnostic = "fixture-error-not-for-display";
const unknownFailure = {
	en: "No verified result. The query may already have run. Strata won’t repeat it.",
	de: "Kein bestätigtes Ergebnis. Die Abfrage wurde möglicherweise ausgeführt. Strata wiederholt sie nicht.",
};
for (const { reason, error, en, de } of [
	{
		reason: "an invalid reply",
		error: invalid("args", diagnostic, { message: messages.message("mcpReply") }),
		en: "The reply did not match the expected format or time window.",
		de: "Die Antwort entsprach nicht dem erwarteten Format oder Zeitfenster.",
	},
	{
		reason: "a failed tool call",
		error: invalid("args", diagnostic, { message: messages.message("mcpTool") }),
		en: "The Datadog tool call failed.",
		de: "Der Datadog-Toolaufruf ist fehlgeschlagen.",
	},
	{
		reason: "a window with no counts",
		error: invalid("args", diagnostic, { message: messages.message("mcpNoData") }),
		en: "Datadog returned no counts for this time window.",
		de: "Datadog hat für dieses Zeitfenster keine Zählwerte geliefert.",
	},
	{ reason: "a raw error", error: new Error(diagnostic), ...unknownFailure },
	{
		reason: "an unrelated Strata refusal",
		error: invalid("args", diagnostic, { message: messages.message("busy") }),
		...unknownFailure,
	},
	{
		reason: "a matching key from another catalog",
		error: invalid("args", diagnostic, { message: { ...messages.message("mcpTool"), namespace: "other" } }),
		...unknownFailure,
	},
]) {
	it(`shows only the safe localized notice for ${reason}, without retrying`, async () => {
		const { page, state, plan } = await fixture();
		state.answer = async () => {
			throw error;
		};
		await page.user.click(await consent(page));
		const expectNotice = async (text: string) => {
			await page.screen.findByText(text, { selector: '[role="status"]' });
			assert.ok(!document.body.textContent!.includes(diagnostic));
			assert.ok(!document.body.textContent!.includes(database));
			assert.ok(!page.screen.queryByRole("table"));
			assert.ok(!page.screen.queryByRole("button", { name: /retry|run once|wiederholen|einmal über/i }));
		};
		await expectNotice(en);
		page.setLanguage("de");
		await expectNotice(de);
		await press(page, "Vorschau schließen");
		await page.loaded();
		assert.deepEqual(state.revoked, [plan.id]);
		assert.deepEqual(state.approved, [plan]);
	});
}

it("wraps the exact source, query and counts in a German phone review", async () => {
	const { page } = await fixture("phone");
	await press(page, "Datadog MCP prüfen");
	const sheet = await page.screen.findByRole("dialog", { name: "Neue Verbindungen · Datadog MCP" });
	const fits = () => {
		for (const el of sheet.querySelectorAll("dd, code, table, input, button"))
			assert.ok(el.getBoundingClientRect().right <= 360, el.textContent!);
	};
	await page.user.click(await within(sheet).findByRole("radio"));
	await page.user.type(within(sheet).getByRole("textbox", { name: "Datenbank-ID (database_id)" }), database);
	fits();
	await press(page, "Abfrage prüfen");
	await page.user.click(await within(sheet).findByRole("checkbox", { name: "Sitzung, Server und Abfrage geprüft" }));
	assert.match(
		sheet.textContent!,
		/Angefordert: 15 vollständige Minuten in 60-Sekunden-Intervallen\. Zählwerte können fehlen\./,
	);
	assert.match(sheet.textContent!, /Tatsächliche Kosten unbekannt/);
	fits();
	await press(page, "Einmal über Sitzung ausführen");
	await within(sheet).findByRole("table", { name: /Zählwerte für 14 von 15 Minuten/ });
	assert.ok(within(sheet).getByText("Keine Daten"));
	fits();
	await press(page, "Ergebnis verwerfen");
});
