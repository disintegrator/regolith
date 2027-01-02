// OKLCH hue and a lightness adjustment shared by both themes. Spread the early
// choices around the wheel so a two- or three-line chart has strong separation.
const accents = [
	[255, 0],
	[50, 0.06],
	[155, -0.04],
	[330, 0.01],
	[200, 0.05],
	[20, -0.04],
	[295, 0.04],
	[100, -0.02],
	[230, -0.08],
	[75, 0.08],
	[130, 0.04],
	[275, -0.06],
] as const;

function color(rank: number) {
	const n = rank - accents.length;
	// Walk the circle in golden-angle steps, staggering the tones of nearby hues.
	const [hue, tone] = accents[rank] ?? [(n * 137.508 + 7) % 360, [0.085, -0.03, 0.03, -0.085][n % 4]];
	return { rank, hue, tone };
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Dashboard IDs may encode response order. Rank by label, using IDs only
 * to distinguish otherwise identical labels in a capture. */
export function plotColors(series: readonly { id: string; label: string }[]) {
	const sorted = series.toSorted((a, b) => compare(a.label, b.label) || compare(a.id, b.id));
	const colors = new Map(sorted.map(({ id }, rank) => [id, color(rank)]));
	return series.map(({ id }) => colors.get(id)!);
}
