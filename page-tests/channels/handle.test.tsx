// roam-test: server page-tests/channels/server.ts
// A handle's Settings on a page of their own: who changes its instructions, and who only reads them.
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { HandleKind } from "../../plugins/channels/contract.ts";
import facet from "../../plugins/channels/web.tsx";

const FACETS = [{ name: "regolith.channels", facet }];
const TEXT = "[data-handle-instructions]";

it("changes a handle's instructions for an Editor, and shows them to a Viewer", async () => {
	const page = await componentPage({ facets: FACETS });
	page.show(await page.make(HandleKind, { name: "builder", input: { instructions: "Fix bugs." } }));
	await waitFor(() => assert.match(document.querySelector(TEXT)?.textContent ?? "", /Fix bugs\./));
	await page.user.click(document.querySelector(TEXT)!);
	const field = await page.screen.findByRole("textbox", { name: "Instructions" });
	await page.user.click(field);
	await page.user.keyboard("{Control>}a{/Control}Write tests.");
	await page.user.click(await page.screen.findByRole("button", { name: "Save" }));
	await waitFor(() => assert.match(document.querySelector(TEXT)?.textContent ?? "", /Write tests\./));
	await page.setRole("viewer");
	await page.loaded();
	await page.user.click(document.querySelector(TEXT)!);
	await waitFor(() => assert.ok(document.querySelector("[data-sheet-frame]") !== null));
	assert.ok(page.screen.queryByRole("textbox") === null);
	assert.ok(page.screen.queryByRole("button", { name: "Save" }) === null);
});
