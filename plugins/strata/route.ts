import { checkValue } from "@earendil-works/pi-roam/v1";
import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
import { Key } from "./model.ts";

/** A window names the saved recipe and absolute bounds of a capture. A live link names only this board.
 * Never recover a broken reference by falling back to the default route. */
export type CaptureSpot = { kind: "capture"; capture: string; anchor?: string; thread?: string; comment?: string };
export type QuerySpot = { kind: "live" } | { kind: "window"; capture: string };
export type BoardSpot = { kind: "latest" } | { kind: "invalid" } | CaptureSpot | QuerySpot;

function key(id: string | undefined): id is string {
	return id !== undefined && id !== "." && id !== ".." && checkValue(Key, id) === undefined;
}

export const boardRoute: RouteShape<BoardSpot> = {
	parse(segments) {
		if (!segments.length) return { value: { kind: "latest" }, inner: [] };
		const [first, capture, second, anchor, third, thread, fourth, comment] = segments;
		if (segments.length === 1 && first === "live") return { value: { kind: "live" }, inner: [] };
		if (first === "window" && segments.length === 2 && key(capture))
			return { value: { kind: "window", capture }, inner: [] };
		if (first === "capture" && key(capture)) {
			if (segments.length === 2) return { value: { kind: "capture", capture }, inner: [] };
			if (second === "anchor" && key(anchor)) {
				if (segments.length === 4) return { value: { kind: "capture", capture, anchor }, inner: [] };
				if (third === "thread" && key(thread)) {
					if (segments.length === 6) return { value: { kind: "capture", capture, anchor, thread }, inner: [] };
					if (segments.length === 8 && fourth === "reply" && key(comment))
						return { value: { kind: "capture", capture, anchor, thread, comment }, inner: [] };
				}
			}
		}
		return { value: { kind: "invalid" }, inner: [] };
	},
	format(spot) {
		if (spot.kind === "latest") return [];
		if (spot.kind === "invalid") return ["unavailable"];
		if (spot.kind === "live") return ["live"];
		if (spot.kind === "window") return ["window", spot.capture];
		const piece = ["capture", spot.capture];
		if (spot.anchor !== undefined) piece.push("anchor", spot.anchor);
		if (spot.thread !== undefined) piece.push("thread", spot.thread);
		if (spot.comment !== undefined) piece.push("reply", spot.comment);
		return piece;
	},
};
