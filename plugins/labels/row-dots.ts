// The dots on the sidebar's session rows. Pi Roam lets no plugin add to another kind's row (the coding plugin owns the
// sessions'), so a style sheet draws them, finding a row by the `data-coding-row` its link carries. If Pi Roam renames
// that attribute the dots go and nothing else breaks. The sheet is a constructed one: the page's CSP refuses `<style>`.
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { useLayoutEffect } from "react";
import type { Label } from "./contract.ts";
import { labelsOf, type Marks } from "./grouping.ts";

const SIZE = 8;
const STEP = 11;

/** The rules drawing each session's labels as dots after its name, read out as `spoken` words them. */
export function dotRules(
	rows: readonly { readonly row: WorkspaceId; readonly marks: Marks }[],
	labels: readonly Label[],
	spoken: (names: string) => string,
): string {
	return rows
		.map(({ row, marks }) => {
			const own = labelsOf(marks, labels);
			if (own.length === 0) return "";
			const dots = own.map(
				({ color }, at) =>
					`radial-gradient(circle at ${at * STEP + SIZE / 2}px 50%, var(--regolith-label-${color}) ${SIZE / 2 - 0.5}px, transparent ${SIZE / 2}px)`,
			);
			const width = (own.length - 1) * STEP + SIZE;
			return `[data-coding-row=${quoted(row)}]::before {
	content: "" / ${quoted(spoken(own.map(({ name }) => name).join(", ")))};
	order: 1;
	flex: none;
	inline-size: ${width}px;
	block-size: ${SIZE}px;
	background: ${dots.join(", ")};
}`;
		})
		.filter((rule) => rule !== "")
		.join("\n");
}

/** `text` as a CSS string. */
function quoted(text: string): string {
	return `"${text.replace(/["\\\n\r\f]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `)}"`;
}

/** Applies `rules` to the page while the caller is mounted. */
export function useStyleRules(rules: string): void {
	useLayoutEffect(() => {
		if (rules === "") return;
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(rules);
		document.adoptedStyleSheets.push(sheet);
		return () => {
			document.adoptedStyleSheets = document.adoptedStyleSheets.filter((each) => each !== sheet);
		};
	}, [rules]);
}
