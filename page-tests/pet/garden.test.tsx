// roam-test: server page-tests/pet/server.ts
import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { pet, petView } from "../../plugins/pet/contract.ts";
import facet from "../../plugins/pet/web.tsx";

const facets = [{ name: "regolith.pet", facet }];

it("tends a named pet, respects sleep and switches to a spectator view live", async () => {
	const page = await componentPage({ as: "participant", facets });
	page.show(await page.make(pet, { name: "Pip" }), petView);
	const button = (name: string) => page.screen.getByRole("button", { name });
	const meter = (name: string) => Number(page.screen.getByRole("meter", { name }).getAttribute("aria-valuenow"));
	await page.screen.findByText("Pip");
	assert.ok(button("Play").getBoundingClientRect().width > 0);
	assert.equal(meter("Food"), 70);
	await page.user.click(button("Feed"));
	await waitFor(() => assert.equal(meter("Food"), 100));
	assert.ok(button("Feed").matches(":disabled"));
	await page.user.click(button("Play"));
	await waitFor(() => assert.equal(meter("Energy"), 70));
	await page.user.click(button("Wash"));
	await waitFor(() => assert.equal(meter("Hygiene"), 100));
	assert.equal(meter("Growth"), 15);
	await page.user.click(button("Sleep"));
	await page.screen.findByText("Sleeping");
	assert.ok(button("Play").matches(":disabled"));
	await page.user.click(button("Wake"));
	await waitFor(() => assert.ok(!button("Play").matches(":disabled")));
	await page.setRole("viewer");
	await page.screen.findByText("You can watch, but not care for this pet.");
	assert.ok(button("Play").matches(":disabled"));
	assert.equal(meter("Growth"), 15);
});

it("shows a refused care request without a false success", async () => {
	const page = await componentPage({ as: "participant", facets });
	page.show(await page.make(pet), petView);
	page.calls.refuse(pet, "care", new Error("Garden closed."));
	await page.user.click(await page.screen.findByRole("button", { name: "Play" }));
	await page.screen.findByText("Garden closed.");
	assert.equal(page.screen.queryByText("That was fun!"), null);
	assert.equal(page.screen.getByRole("meter", { name: "Growth" }).getAttribute("aria-valuenow"), "0");
});

it("warns before harmful play, requires confirmation before death and leaves a memorial", async () => {
	const page = await componentPage({ as: "participant", facets });
	const thing = await page.make(pet, { name: "Pip" });
	// Five safe rounds leave too little energy to play another safely.
	await page.host.root(async (ctx) => {
		const held = await ctx.get(pet.contract, { workspace: page.team, thing });
		for (let i = 0; i < 5; i++) await held.care!({ action: "play" }, ctx);
	}, BACKGROUND_CONTEXT);
	page.show(thing, petView);
	const health = () => page.screen.getByRole("meter", { name: "Health" }).getAttribute("aria-valuenow");
	const play = () => page.user.click(page.screen.getByRole("button", { name: "Play" }));
	await page.screen.findByText("Playing now costs 20 health.");
	assert.equal(health(), "100");
	await page.screen.findByText(/Sleep with food restores 10 health per hour/);
	for (const remaining of ["80", "60", "40"]) {
		await play();
		await waitFor(() => assert.equal(health(), remaining));
	}
	await page.screen.findByText("Losing 4 health per hour.");
	await page.screen.findByText("Playing now costs 40 health. Your pet will die if you play now.");
	await play();
	await page.user.click(await page.screen.findByRole("button", { name: "Cancel" }));
	await waitFor(() => assert.equal(page.screen.queryByText("Play anyway"), null));
	assert.equal(health(), "40");
	await play();
	await page.user.click(await page.screen.findByRole("button", { name: "Play anyway" }));
	await page.screen.findByText("Pip has died.");
	await page.screen.findByText("To start a new garden, choose + New → Pet.");
	assert.equal(page.screen.queryByText("That was fun!"), null);
	assert.equal(page.screen.queryByRole("button", { name: "Play" }), null);
});
