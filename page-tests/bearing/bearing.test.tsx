// roam-test: server page-tests/bearing/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import facet, { Bar } from "../../plugins/bearing/web.tsx";
const facets = [{ name: "regolith.bearing", facet }];
const at = { folder: "/work/feature/src", machine: "Laptop" };
const checkout = {
	root: "/work/feature",
	main: "/work/app",
	branch: "api",
	revision: "123456789",
	repository: "org/app",
	stack: true,
	unavailable: false,
};
const api = {
	url: "https://github.com/org/app/pull/42",
	title: "API routes",
	branch: "api",
	current: true,
	active: true,
	state: "OPEN",
};
it("shows the working folder separately from the linked checkout and its main worktree", async () => {
	const page = await componentPage({ facets });
	page.render(<Bar {...at} snapshot={{ ...checkout, pulls: [] }} />);
	await page.user.click(await page.screen.findByText("src"));
	await page.screen.findByText(at.folder);
	await page.screen.findByText(checkout.root);
	await page.screen.findByText(checkout.main);
	await page.screen.findByRole("button", { name: "Copy branch" });
	assert.ok(page.screen.queryByRole("link") === null);
});
it("links a lone PR directly", async () => {
	const page = await componentPage({ facets });
	page.render(<Bar {...at} snapshot={{ ...checkout, pulls: [api] }} />);
	assert.equal((await page.screen.findByRole("link", { name: /#42/ })).getAttribute("href"), api.url);
});
it("lists the current stack before earlier PRs and marks the checked out layer", async () => {
	const page = await componentPage({ facets });
	const old = {
		...api,
		current: false,
		active: false,
		url: "https://github.com/org/app/pull/12",
		title: "Storage",
		state: "MERGED",
	};
	page.render(<Bar {...at} snapshot={{ ...checkout, pulls: [old, api] }} />);
	await page.user.click(await page.screen.findByRole("button", { name: "2 PRs" }));
	await page.screen.findByText("Current stack");
	await page.screen.findByText("Earlier in this session");
	const rows = page.screen.getAllByRole("link");
	assert.deepEqual(
		rows.map((row) => row.getAttribute("href")),
		[api.url, old.url],
	);
	assert.equal(rows[0]?.getAttribute("aria-current"), "true");
	await page.screen.findByText("Merged");
});
