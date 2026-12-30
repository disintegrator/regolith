// Pi's look as it goes to Raven's page: only a browser with Pi's own styles knows what its tokens come to, and only a
// page of Pi's says when the person or the device changes them.
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { type Font, loadFonts, type Look, lookOf, watchLook } from "../../plugins/raven/look.ts";

const root = document.documentElement;
const colors = ["surface0", "surface1", "surface2", "border", "foreground", "foregroundMuted", "accent"] as const;

it("is Pi's own, resolved to colours, stacks and pixels", async () => {
	await componentPage({ builtIns: [] });
	const look = lookOf(document.body);
	assert.ok(look !== undefined);
	assert.equal(look.dark, false);
	for (const [name, value] of Object.entries(look)) assert.doesNotMatch(String(value), /var\(|rem|url\(/, name);
	for (const name of colors) assert.match(look[name], /^(oklch|rgb)a?\(/, name);
	assert.match(look.fontUi ?? "", /^"Niphra Sans", /);
	assert.match(look.fontMono ?? "", /^"Niphra Mono", /);
	assert.match(look.shadow ?? "", /px/);
	assert.deepEqual(
		{ ui: look.uiFontSize, small: look.smallFontSize, code: look.codeFontSize, line: look.codeLineHeight },
		{ ui: 16, small: 14, code: 14, line: 20 },
	);
	const { controlHeight, smallControlHeight, controlRadius, panelRadius } = look;
	assert.deepEqual([controlHeight, smallControlHeight, controlRadius, panelRadius], [32, 24, 3, 6]);
	assert.deepEqual([look.controlGap, look.controlPadding, look.contentGap], [6, 8, 12]);
	assert.equal(document.querySelector("body > span"), null, "what it was read with is gone");
});

it("follows the person's theme and text size, tells each look once, and stops", async () => {
	await componentPage({ builtIns: [] });
	const told: Look[] = [];
	const stop = watchLook(document.body, lookOf(document.body), (look) => told.push(look));
	root.dataset["colorScheme"] = "dark";
	await waitFor(() => assert.equal(told.length, 1));
	assert.equal(told[0]?.dark, true);
	root.style.fontSize = "125%";
	await waitFor(() => assert.equal(told.length, 2));
	const [dark, big] = told;
	assert.deepEqual([big?.dark, big?.uiFontSize, big?.controlHeight, big?.codeLineHeight], [true, 20, 40, 25]);
	assert.equal(big?.surface0, dark?.surface0);
	// Pi puts other things on the root too.
	root.style.setProperty("--another", "1");
	await Promise.resolve();
	assert.equal(told.length, 2);
	stop();
	root.dataset["colorScheme"] = "light";
	await Promise.resolve();
	assert.equal(told.length, 2);
	assert.notEqual(lookOf(document.body)?.surface0, dark?.surface0);
});

it("is the device's where the person chose none", async () => {
	await componentPage({ builtIns: [], colorScheme: "dark" });
	assert.equal(lookOf(document.body)?.dark, true);
	root.dataset["colorScheme"] = "light";
	assert.equal(lookOf(document.body)?.dark, false);
});

it("is none where a colour is missing", async () => {
	await componentPage({ builtIns: [] });
	const place = document.body.appendChild(document.createElement("div"));
	place.style.setProperty("--semantic-color-border-secondary", "initial");
	assert.equal(lookOf(place), undefined);
	place.remove();
});

it("comes with the two fonts Pi serves, unless the frame went meanwhile", async () => {
	await componentPage({ builtIns: [] });
	const fonts: Font[] = [];
	const gone = new AbortController();
	gone.abort();
	loadFonts(gone.signal, () => assert.fail("nobody is there to take it"));
	loadFonts(new AbortController().signal, (font) => fonts.push(font));
	await waitFor(() => assert.equal(fonts.length, 2));
	for (const { family, weight, bytes } of fonts) {
		const face = await new FontFace(family, bytes, { weight }).load();
		assert.equal(face.status, "loaded", family);
	}
	assert.deepEqual(fonts.map(({ family, weight }) => `${family} ${weight}`).toSorted(), [
		"Niphra Mono 200 700",
		"Niphra Sans 200 800",
	]);
});
