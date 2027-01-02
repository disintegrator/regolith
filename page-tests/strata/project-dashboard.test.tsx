// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { sessionOf, type SessionId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { Mentions } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { targetPath } from "@earendil-works/pi-roam/v1/testing";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { navigate } from "@earendil-works/pi-roam/v1/web";
import { useMemo } from "react";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import { Board, type Props } from "../../plugins/strata/board-view.tsx";
import facet, { boardPage } from "../../plugins/strata/web.tsx";

async function fixture(inherited = false, mode: "manual" | "prepared" | "later" | "error" = "manual") {
	const state = { hint: null as SessionId | null, reads: 0 };
	// Keep both real holds and replace only the person-specific hint and chart body.
	const Direct: NonNullable<Props["sessionDashboard"]> = ({ board, home, autoRoute, onBack }) => {
		assert.equal(home, project);
		assert.equal(board.workspace, state.hint);
		assert.equal(board.thing, thing);
		assert.ok(autoRoute);
		return (
			<button type="button" onClick={onBack}>
				Private chart
			</button>
		);
	};
	function Local(props: Props) {
		const { held } = props;
		const access = held.can.previewOnce;
		const previewOnce = useMemo(
			() =>
				access && {
					...access,
					dashboardSession: async () => {
						state.reads++;
						if (mode === "error" && state.reads === 1) throw new Error("fixture refusal");
						return state.hint;
					},
				},
			[access],
		);
		return <Board {...props} held={{ ...held, can: { ...held.can, previewOnce } }} sessionDashboard={Direct} />;
	}
	const page = await componentPage({
		as: "owner",
		facets: [{ name: strataPlugin.name, facet: mode === "manual" ? facet : boardPage(Local) }],
	});
	const by = { kind: "person", person: page.person } as const;
	const project = await page.things.makeWorkspace({
		kind: Project.name,
		workspace: page.team,
		name: "Local project",
		input: { folder: "/tmp" },
		by,
	});
	const thing = await page.things.make({
		kind: BoardKind.name,
		workspace: inherited ? page.team : project,
		name: "Local board",
		input: {},
		by,
	});
	const addSession = (workspace: typeof project, name: string) =>
		page.things.makeWorkspace({
			kind: SessionWorkspace.name,
			workspace,
			name,
			input: { model: null, location: null },
			by,
		});
	await addSession(page.team, "Unrelated session");
	if (mode === "prepared" || mode === "error") state.hint = sessionOf(await addSession(project, "Prepared session"));
	for (const type of [Mentions, AgentConversation]) page.calls.refuseHolds(type, "The picker must not start a worker");
	page.show(thing, BoardView);
	navigate(
		targetPath(
			[page.pi, page.team, project],
			{ kind: "thing", workspace: project, thing },
			{ kind: "view", view: BoardView },
		),
	);
	const press = async (name: string) => page.user.click(await page.screen.findByRole("button", { name }));
	if (mode === "manual") {
		await press("Advanced dashboard setup");
		await page.screen.findByText(/No sessions are available/);
	}
	return { project, thing, page, addSession, press, state };
}

it("uses the original board home when a project inherits its board", async () => {
	const { project, page, addSession, press } = await fixture(true);
	await addSession(project, "Child session");
	await press("Child session");
	await page.screen.findByRole("textbox", { name: "Dashboard title" });
	assert.equal(page.calls.log.filter((c) => c.method === "loadDashboard").length, 1);
});

it("chooses a session at project home, holds the same board and drops the draft on session archive", async () => {
	const { project, thing, page, addSession, press } = await fixture();
	const session = await addSession(project, "Local session");
	await page.screen.findByRole("button", { name: "Local session" });
	assert.equal(page.screen.queryByText("Unrelated session"), null);
	assert.ok(!page.calls.log.some((c) => c.method === "loadDashboard"));
	// A visible session need not inherit the board. Never fall back to the home authority.
	const visibility = (shown: boolean) =>
		page.things.setSwitch({ workspace: session, item: { kind: "thing", thing }, shown });
	await visibility(false);
	await press("Local session");
	await page.screen.findByText(/isn’t available for live access/);
	assert.ok(!page.calls.log.some((c) => c.method === "loadDashboard"));
	await visibility(true);
	await page.loaded();
	await press("Choose another session");
	const address = location.href;
	await press("Local session");
	const input = await page.screen.findByRole("textbox", { name: "Dashboard title" });
	await page.user.type(input, "Draft");
	assert.equal(location.href, address);
	assert.equal(page.calls.log.filter((c) => c.method === "loadDashboard").length, 1);
	await page.things.setArchived({ parent: project, workspace: session, archived: true });
	await page.screen.findByText(/No sessions are available/);
	assert.equal(page.screen.queryByDisplayValue("Draft"), null);
	await press("Back to evidence");
	await page.screen.findByRole("button", { name: "Advanced dashboard setup" });
	assert.ok(
		!page.calls.log.some((c) =>
			/dashboardSources|dashboardTools|prepareDashboard|approveDashboard|refreshDashboard|saveDashboard/.test(
				c.method,
			),
		),
	);
});

it("opens an existing private session before mounting evidence, with no chooser even on permission loss", async () => {
	const { page, state, thing } = await fixture(false, "prepared");
	await page.screen.findByRole("button", { name: "Private chart" });
	assert.ok(!page.calls.log.some((c) => c.method === "capture"));
	assert.ok(state.hint);
	await page.things.setSwitch({ workspace: state.hint, item: { kind: "thing", thing }, shown: false });
	await page.screen.findByText(/Couldn’t open this dashboard/);
	assert.equal(page.screen.queryByText("Choose a session for this dashboard"), null);
	assert.equal(page.screen.queryByRole("button", { name: "Private chart" }), null);
});

it("opens a late setup on focus and preserves deliberate evidence visits", async () => {
	const { page, state, project, addSession, press } = await fixture(false, "later");
	await page.screen.findByRole("button", { name: "Advanced dashboard setup" });
	const path = location.href;
	state.hint = sessionOf(await addSession(project, "Late session"));
	window.dispatchEvent(new Event("focus"));
	await press("Private chart");
	await page.screen.findByRole("button", { name: "Live dashboard" });
	assert.equal(location.href, path);
	assert.ok(document.querySelector("[data-strata-evidence]"));
	assert.ok(state.reads >= 2);
});

it("offers a late setup without taking over evidence the reader has interacted with", async () => {
	const { page, state, project, addSession, press } = await fixture(false, "later");
	await page.screen.findByRole("button", { name: "Advanced dashboard setup" });
	const evidence = document.querySelector("[data-strata-evidence]");
	assert.ok(evidence);
	evidence.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
	state.hint = sessionOf(await addSession(project, "Late session"));
	window.dispatchEvent(new Event("focus"));
	await press("Live dashboard");
	await page.screen.findByRole("button", { name: "Private chart" });
});

it("offers a direct entry, not a takeover, on a previously canonicalized capture", async () => {
	const { page, state, project, thing, addSession, press } = await fixture(false, "later");
	await page.screen.findByRole("button", { name: "Advanced dashboard setup" });
	const capture = document.querySelector<HTMLElement>("[data-strata-capture]")?.dataset.strataCapture;
	assert.ok(capture);
	state.hint = sessionOf(await addSession(project, "Prepared session"));
	navigate(
		targetPath(
			[page.pi, page.team, project],
			{ kind: "thing", workspace: project, thing },
			{ kind: "view", view: BoardView },
			["capture", capture],
		),
	);
	await page.screen.findByRole("button", { name: "Live dashboard" });
	assert.equal(document.querySelector<HTMLElement>("[data-strata-capture]")?.dataset.strataCapture, capture);
	const address = location.href;
	await press("Live dashboard");
	await press("Private chart");
	assert.equal(location.href, address);
});

it("retries a failed home lookup without offering setup or first rendering a synthetic board", async () => {
	const { page, press } = await fixture(false, "error");
	await page.screen.findByRole("alert");
	assert.equal(page.screen.queryByRole("button", { name: "Advanced dashboard setup" }), null);
	assert.equal(document.querySelector("[data-strata-evidence]"), null);
	await press("Load dashboard");
	await page.screen.findByRole("button", { name: "Private chart" });
});
