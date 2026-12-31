// roam-test: server page-tests/bearing/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import facet, { Bar } from "../../plugins/bearing/web.tsx";
const facets = [{ name: "regolith.bearing", facet }];
const at = { folder: "/work/feature/src", machine: "Laptop" };
const checkout = {
	ageMs: 0,
	checkedAt: Date.now(),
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
it("shows the folder and branch without a worktree label in the main checkout", async () => {
	const page = await componentPage({ facets });
	page.render(
		<Bar folder={checkout.main} machine={at.machine} snapshot={{ ...checkout, root: checkout.main, pulls: [] }} />,
	);
	const button = await page.screen.findByRole("button", { name: /^app.*api$/ });
	await page.user.click(button);
	await page.screen.findByText("Main worktree");
});
it("names the linked folder once instead of showing the main checkout first", async () => {
	const page = await componentPage({ facets });
	page.render(<Bar folder={checkout.root} machine={at.machine} snapshot={{ ...checkout, pulls: [] }} />);
	const button = await page.screen.findByRole("button", { name: /^feature.*api.*Linked worktree$/ });
	assert.equal(button.textContent?.match(/feature/g)?.length, 1);
	const branch = page.screen.getByText("api");
	const linked = page.screen.getByText("Linked worktree");
	assert.equal(getComputedStyle(branch).color, getComputedStyle(linked).color);
	assert.ok(linked.querySelector('svg[aria-hidden="true"]'));
	assert.ok(page.screen.queryByRole("link") === null);
});
it("shows the working folder separately from the linked checkout and its main worktree", async () => {
	const page = await componentPage({ facets });
	page.render(<Bar {...at} snapshot={{ ...checkout, pulls: [] }} />);
	assert.ok(page.screen.queryByRole("link") === null);
	await page.user.click(await page.screen.findByText("src"));
	await page.screen.findByText(at.folder);
	await page.screen.findByText(checkout.root);
	await page.screen.findByText(checkout.main);
	await page.screen.findByRole("button", { name: "Copy branch" });
	const repo = await page.screen.findByRole("link", { name: checkout.repository });
	assert.equal(repo.getAttribute("href"), "https://github.com/org/app");
	assert.equal(repo.getAttribute("target"), "_blank");
});
it("omits the repository link without a GitHub remote", async () => {
	const page = await componentPage({ facets });
	page.render(<Bar {...at} snapshot={{ ...checkout, repository: "", pulls: [] }} />);
	await page.user.click(await page.screen.findByText("src"));
	await page.screen.findByText(at.folder);
	assert.ok(page.screen.queryByRole("link") === null);
});
for (const stale of [true, false]) {
	it(
		stale ? "refreshes once on opening with minute-old PR data" : "does not refresh on opening with fresh PR data",
		async () => {
			const page = await componentPage({ facets });
			let reads = 0;
			const snapshot = { ...checkout, checkedAt: Date.now() - (stale ? 60_000 : 0), pulls: [] };
			page.render(
				<Bar
					{...at}
					snapshot={snapshot}
					refresh={() => {
						reads++;
					}}
				/>,
			);
			assert.equal(reads, 0);
			await page.user.click(await page.screen.findByText("src"));
			await page.screen.findByText(at.folder);
			await page.loaded();
			assert.equal(reads, stale ? 1 : 0);
		},
	);
}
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
