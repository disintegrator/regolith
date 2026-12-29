// What a person does with VS Code: open a folder or a file in it, and say where it finds a machine's files. Effects over
// a `Desk`, the computer the browser runs on, which the page makes (`desk.ts`) and a test keeps in memory.
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { refusal, type RoamError } from "../../shared/roam.ts";
import { linkTo, type Opened } from "./link.ts";
import { messages } from "./messages.ts";
import type { VsCodeTarget } from "./target.ts";

export class Desk extends Context.Service<
	Desk,
	{
		/** Hands a link to the system. Whether anything opened it can't be told. */
		follow(link: string): Effect.Effect<void>;
		/** Keeps, for this browser alone, where VS Code finds `machine`'s files. */
		keep(machine: MachineId, target: VsCodeTarget): Effect.Effect<void>;
	}
>()("regolith.vscode/Desk") {}

/** Asks VS Code to open `opened`. Refused for a path no link can name: another one would open something else. */
export const openInVsCode: (target: VsCodeTarget, opened: Opened) => Effect.Effect<void, RoamError, Desk> =
	Effect.fnUntraced(function* (target, opened) {
		const desk = yield* Desk;
		const link = linkTo(target, opened);
		if (link === undefined)
			return yield* refusal(`vscode: no link names ${opened.path}`, { message: messages.message("noLink") });
		yield* desk.follow(link);
	});

export const keepTarget = Effect.fnUntraced(function* (machine: MachineId, target: VsCodeTarget) {
	const desk = yield* Desk;
	yield* desk.keep(machine, target);
});
