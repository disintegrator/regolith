// The channel view's piece of the address: nothing for the top level, `<root>/<n>` for the thread of message `root` at
// its message `n`.
import type { RouteShape } from "@earendil-works/pi-roam/v1/web";

/** A message by its thread's first message and its own number; `undefined`: the top level. */
export type Spot = { readonly root: number; readonly n: number } | undefined;

export const spotRoute: RouteShape<Spot> = {
	// Anything can be typed into an address.
	parse: (segments) => {
		if (segments.length === 0) return { value: undefined, inner: [] };
		const [root, n, ...rest] = segments.map(numberOf);
		return root === undefined || n === undefined || n < root || rest.length > 0
			? undefined
			: { value: { root, n }, inner: [] };
	},
	format: (spot) => (spot === undefined ? [] : [String(spot.root), String(spot.n)]),
};

/** A message's number as an address has it: no sign, no leading zero, no fraction. */
function numberOf(segment: string): number | undefined {
	const number = Number(segment);
	return Number.isSafeInteger(number) && number >= 1 && String(number) === segment ? number : undefined;
}
