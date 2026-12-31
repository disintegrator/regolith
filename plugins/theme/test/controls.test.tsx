import assert from "node:assert/strict";
import { it } from "node:test";
import {
	Button,
	ButtonLink,
	Checkbox,
	IconButton,
	Input,
	KeyboardKey,
	KeyboardShortcut,
	Link,
	Switch,
} from "@earendil-works/elanor-react";
import { AddIcon, Menu } from "@earendil-works/pi-roam/v1/web";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import icons from "../phosphor.module.css";

for (const colorScheme of ["light", "dark"] as const) {
	it(`colours Elanor controls in ${colorScheme}, including the marks on selected controls`, async () => {
		const page = await componentPage({ colorScheme });
		page.render(
			<>
				<Button>Save</Button>
				<Button hierarchy="secondary">Cancel</Button>
				<Link href="/">Home</Link>
				<Input aria-label="Name" />
				<Checkbox.Root aria-label="Pin" defaultChecked>
					<Checkbox.Indicator />
				</Checkbox.Root>
				<Switch.Root aria-label="Notify">
					<Switch.Thumb />
				</Switch.Root>
			</>,
		);
		await page.loaded();
		const { getByRole } = page.screen;
		const dark = colorScheme === "dark";
		const green = "rgb(32, 116, 74)";
		const white = "rgb(255, 255, 255)";
		const control = dark ? "rgb(48, 48, 48)" : "rgb(228, 228, 231)";
		const save = getComputedStyle(getByRole("button", { name: "Save" }));
		assert.equal(save.backgroundColor, green);
		assert.equal(save.color, white);
		assert.equal(getComputedStyle(getByRole("button", { name: "Cancel" })).backgroundColor, control);
		assert.equal(getComputedStyle(getByRole("link")).color, dark ? "rgb(124, 203, 160)" : green);
		assert.equal(
			getComputedStyle(getByRole("textbox")).backgroundColor,
			dark ? "rgb(10, 10, 10)" : "rgb(250, 250, 250)",
		);
		const pin = getByRole("checkbox");
		assert.equal(getComputedStyle(pin, "::before").backgroundColor, green);
		assert.equal(getComputedStyle(pin).color, white);
		const notify = getByRole("switch");
		assert.equal(getComputedStyle(notify, "::before").backgroundColor, control);
		await page.user.click(notify);
		await Promise.all(notify.getAnimations({ subtree: true }).map((animation) => animation.finished));
		assert.equal(getComputedStyle(notify, "::before").backgroundColor, green);
	});
}

it("allows room for a button label without enlarging compact or icon-only controls", async () => {
	const page = await componentPage();
	page.render(
		<>
			<ButtonLink href="/" iconStart={<AddIcon />}>
				New
			</ButtonLink>
			<Button density="compact">Retry</Button>
			<IconButton aria-label="Add" density="default" hierarchy="primary">
				<AddIcon />
			</IconButton>
		</>,
	);
	await page.loaded();
	const { getByRole } = page.screen;
	const link = getComputedStyle(getByRole("link"));
	assert.equal(link.height, "36px");
	assert.equal(link.paddingInlineStart, "12px");
	assert.equal(link.paddingInlineEnd, "16px");
	assert.equal(link.gap, "8px");
	assert.equal(getComputedStyle(getByRole("button", { name: "Retry" })).padding, "0px 4px");
	assert.equal(getComputedStyle(getByRole("button", { name: "Add" })).padding, "0px");
});

it("draws Phosphor Light only for a matching outline and falls back to the original SVG", async () => {
	const page = await componentPage();
	page.render(
		<>
			<AddIcon aria-label="Add" />
			<svg aria-label="Other" role="img" viewBox="0 -960 960 960" fill="currentColor">
				<path d="M444-444H240v-72h204Z" />
			</svg>
		</>,
	);
	await page.loaded();
	const add = page.screen.getByRole("img", { name: "Add" }).querySelector("path")!;
	const other = page.screen.getByRole("img", { name: "Other" }).querySelector("path")!;
	const original = add.getAttribute("d");
	// Phosphor Light's plus spans 188 units on its 256-unit grid; Roam draws on a 960-unit grid.
	assert.equal(add.getBBox().width, (188 * 960) / 256);
	assert.equal(other.getBBox().width, 204);
	const root = document.documentElement;
	root.classList.remove(icons.phosphor);
	try {
		assert.equal(add.getBBox().width, 480);
		assert.equal(add.getAttribute("d"), original);
		assert.equal(other.getBBox().width, 204);
	} finally {
		root.classList.add(icons.phosphor);
	}
});

it("keeps group labels and shortcuts quiet and the keyboard highlight clear", async () => {
	const page = await componentPage({ colorScheme: "dark" });
	const keys = (
		<KeyboardShortcut>
			<KeyboardKey>Ctrl</KeyboardKey>+<KeyboardKey>P</KeyboardKey>
		</KeyboardShortcut>
	);
	page.render(
		<Menu.Root>
			<Menu.Trigger>Actions</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner>
					<Menu.Popup>
						<Menu.Group>
							<Menu.GroupLabel>Session</Menu.GroupLabel>
							<Menu.Item endAdornment={keys}>Pin</Menu.Item>
							<Menu.Item disabled>Archive</Menu.Item>
						</Menu.Group>
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>,
	);
	const { screen, user } = page;
	await user.click(await screen.findByRole("button"));
	const pin = await screen.findByRole("menuitem", { name: /Pin/ });
	const key = screen.getByText("Ctrl");
	assert.equal(getComputedStyle(key).borderWidth, "0px");
	assert.equal(getComputedStyle(key).color, getComputedStyle(screen.getByText("Session")).color);
	assert.equal(getComputedStyle(screen.getByRole("menuitem", { name: "Archive" })).opacity, "0.5");
	await user.keyboard("{ArrowDown}");
	await waitFor(() => assert.ok(pin.hasAttribute("data-highlighted"), "Pin highlighted by keyboard"));
	assert.equal(getComputedStyle(pin).backgroundColor, "rgb(64, 64, 64)");
});
