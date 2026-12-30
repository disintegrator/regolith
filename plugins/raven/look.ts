// Pi's look for Raven's page. The frame has an origin of its own, so neither Pi's design tokens nor its fonts reach in:
// their values where the pane is go over the port, resolved, as numbers and colours and never as CSS of Pi's.

/** Raven's `HostTheme`, whole at each change. Sizes are in CSS px. What Pi has no token for is left out. */
export type Look = Readonly<Record<keyof typeof COLORS, string>> & { readonly dark: boolean } & Partial<
		Readonly<Record<keyof typeof SIZES, number> & Record<keyof typeof TEXTS, string>>
	>;

const COLORS = {
	surface0: "--semantic-color-background-canvas",
	surface1: "--semantic-color-background-surface",
	surface2: "--semantic-color-background-fill-secondary",
	border: "--semantic-color-border-secondary",
	foreground: "--semantic-color-text-primary",
	foregroundMuted: "--semantic-color-text-secondary",
	accent: "--semantic-color-background-fill-primary",
	accentForeground: "--semantic-color-text-on-primary-fill",
	statusSuccess: "--semantic-color-text-positive",
	statusWarning: "--semantic-color-text-warning",
	statusDanger: "--semantic-color-text-negative",
} as const;

const TEXTS = {
	fontUi: ["font-family", "--semantic-font-family-ui"],
	fontMono: ["font-family", "--semantic-font-family-code"],
	shadow: ["box-shadow", "--semantic-shadow-popup"],
} as const;

const SIZES = {
	uiFontSize: ["font-size", "--semantic-typography-ui-primary-font-size"],
	smallFontSize: ["font-size", "--semantic-typography-ui-secondary-font-size"],
	codeFontSize: ["font-size", "--semantic-typography-code-secondary-font-size"],
	// Of the font as a whole: a line's height is a multiple of its font's size.
	codeLineHeight: ["line-height", "--semantic-typography-code-secondary", "font"],
	controlHeight: ["width", "--semantic-dimension-size-medium"],
	smallControlHeight: ["width", "--semantic-dimension-size-small"],
	controlRadius: ["width", "--semantic-dimension-radius-small"],
	panelRadius: ["width", "--semantic-dimension-radius-medium"],
	controlGap: ["width", "--semantic-dimension-space-control-gap-medium"],
	controlPadding: ["width", "--semantic-dimension-space-control-padding-inline-small"],
	contentGap: ["width", "--semantic-dimension-space-padding-large"],
} as const;

const DARK = "(prefers-color-scheme: dark)";

/** Pi's look inside `place` now; none where it has no colours of its own: Raven then keeps to its own look. */
export function lookOf(place: Element): Look | undefined {
	const probe = document.createElement("span");
	probe.style.display = "none";
	place.append(probe);
	const computed = getComputedStyle(probe);
	/** `property` as the browser resolves it where `set` (itself, if left out) is `token`. */
	const read = (property: string, token: string, set = property): string | undefined => {
		if (computed.getPropertyValue(token) === "") return undefined;
		probe.style.setProperty(set, `var(${token})`);
		const value = computed.getPropertyValue(property);
		probe.style.removeProperty(set);
		return value;
	};
	try {
		const look: Record<string, string | number | boolean> = {
			// As Pi's own styles have it: the person's choice, else the device's.
			dark:
				(document.documentElement.dataset["colorScheme"] ?? (matchMedia(DARK).matches ? "dark" : "light")) ===
				"dark",
		};
		for (const [name, token] of Object.entries(COLORS)) {
			const color = read("color", token);
			if (color === undefined) return undefined;
			look[name] = color;
		}
		for (const [name, [property, token]] of Object.entries(TEXTS)) {
			const text = read(property, token);
			if (text !== undefined) look[name] = text;
		}
		for (const [name, [property, token, set]] of Object.entries(SIZES)) {
			const size = Number.parseFloat(read(property, token, set) ?? "");
			if (Number.isFinite(size)) look[name] = size;
		}
		// Every colour is there: the loop above left otherwise.
		return look as Look;
	} finally {
		probe.remove();
	}
}

/** Calls `changed` with the look inside `place` each time it is another one than before, `now` at first. */
export function watchLook(place: Element, now: Look | undefined, changed: (look: Look) => void): () => void {
	let last = JSON.stringify(now);
	const look = () => {
		const next = lookOf(place);
		const text = JSON.stringify(next);
		if (next === undefined || text === last) return;
		last = text;
		changed(next);
	};
	// Pi puts the person's theme and text size on the root.
	const root = new MutationObserver(look);
	root.observe(document.documentElement, { attributes: true, attributeFilter: ["data-color-scheme", "style"] });
	const device = matchMedia(DARK);
	device.addEventListener("change", look);
	return () => {
		root.disconnect();
		device.removeEventListener("change", look);
	};
}

export type Font = { readonly family: string; readonly weight: string; readonly bytes: ArrayBuffer };

/** The faces Pi's own text and code are mostly in, at the addresses Pi serves them to every page. */
const FONTS = [
	{ family: "Niphra Sans", weight: "200 800", file: "NiphraSans-latin.woff2" },
	{ family: "Niphra Mono", weight: "200 700", file: "NiphraMono-latin.woff2" },
] as const;
const FONT_MAX = 256 * 1024;

/** Hands `loaded` each font once it is here, until `signal` ends it. One that doesn't come leaves the next in its stack. */
export function loadFonts(signal: AbortSignal, loaded: (font: Font) => void): void {
	for (const { family, weight, file } of FONTS)
		void fetch(`/fonts/elanor/files/${file}`, {
			// Pi's page has it already.
			cache: "force-cache",
			signal,
		})
			.then(async (answer) => {
				if (!answer.ok) return;
				const bytes = await answer.arrayBuffer();
				if (!signal.aborted && bytes.byteLength > 0 && bytes.byteLength <= FONT_MAX)
					loaded({ family, weight, bytes });
			})
			.catch(() => undefined);
}
