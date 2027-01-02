// roam-test: server page-tests/strata/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { Mentions } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { targetPath } from "@earendil-works/pi-roam/v1/testing";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { navigate } from "@earendil-works/pi-roam/v1/web";
import { BoardKind, BoardView } from "../../plugins/strata/contract.ts";
import { strataPlugin } from "../../plugins/strata/plugin.ts";
import facet from "../../plugins/strata/web.tsx";

async function fixture(inherited = false) {
	const page = await componentPage({ as: "owner", facets: [{ name: strataPlugin.name, facet }] });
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
	await press("Live dashboard");
	await page.screen.findByText(/No sessions are available/);
	return { project, thing, page, addSession, press };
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
	await page.screen.findByRole("button", { name: "Live dashboard" });
	assert.ok(
		!page.calls.log.some((c) =>
			/dashboardSources|dashboardTools|prepareDashboard|approveDashboard|refreshDashboard|saveDashboard/.test(
				c.method,
			),
		),
	);
});
