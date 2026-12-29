// The files changed in the repository a conversation works in, and each one's first changed line. Pi's own review
// (`Vcs`) reads them; Effects over a `Review`, which the page makes of it (`desk.ts`) and a test keeps in memory.
import { appendedPath } from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import type { ChangedFile, ChangedFiles, StackRead, VcsRange } from "@earendil-works/pi-roam/v1/vcs";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { RoamError } from "../../shared/roam.ts";
import type { Opened } from "./link.ts";

export class Review extends Context.Service<
	Review,
	{
		stack(at: Location): Effect.Effect<StackRead, RoamError>;
		files(at: Location, range: VcsRange, folder?: string): Effect.Effect<ChangedFiles, RoamError>;
		patch(at: Location, range: VcsRange, file: ChangedFile): Effect.Effect<string, RoamError>;
	}
>()("regolith.vscode/Review") {}

/** Which changes: what isn't committed, or everything since the branch left its base, that included. */
export type Scope = "uncommitted" | "branch";

/** The changes of a repository in one scope; `none` outside a repository. */
export type Changes =
	| { readonly kind: "none" }
	| {
			readonly kind: "some";
			readonly at: Location;
			readonly root: string;
			/** The scopes it has, the first the one shown unasked. */
			readonly scopes: readonly Scope[];
			readonly scope: Scope | undefined;
			/** `undefined` with nothing changed. */
			readonly range: VcsRange | undefined;
			/** The branch has older commits than Pi lists, so their changes are missing here. */
			readonly older: boolean;
			readonly listed: ChangedFiles;
	  };

export type SomeChanges = Extract<Changes, { readonly kind: "some" }>;

const NOTHING: ChangedFiles = { files: [], folders: [], cut: false };

/** The changes in scope `asked` where the repository has it, else in its first: as Pi's Changes pane, what isn't committed. */
export const readChanges = Effect.fnUntraced(function* (
	at: Location,
	asked?: Scope,
): Effect.fn.Return<Changes, RoamError, Review> {
	const review = yield* Review;
	const read = yield* review.stack(at);
	if (read.kind === "none") return { kind: "none" };
	const { root, revisions, base, cut } = read.stack;
	// Newest first, the working copy before the commits.
	const newest = revisions[0];
	const oldest = revisions.at(-1);
	const working = newest?.kind === "working" ? newest : undefined;
	const scopes: readonly Scope[] = [
		...(working === undefined ? [] : (["uncommitted"] as const)),
		// Without a base the stack goes back to the first commit: no change of a branch, but the whole history.
		...(base !== null && oldest?.kind === "commit" ? (["branch"] as const) : []),
	];
	const scope = asked !== undefined && scopes.includes(asked) ? asked : scopes[0];
	const from = scope === "branch" ? oldest : working;
	if (scope === undefined || newest === undefined || from === undefined)
		return { kind: "some", at, root, scopes, scope, range: undefined, older: false, listed: NOTHING };
	const range = { from: from.revision, to: newest.revision };
	const older = scope === "branch" && cut;
	return { kind: "some", at, root, scopes, scope, range, older, listed: yield* review.files(at, range) };
});

/** `changes` with the new folder `path`, which stood for its many files, replaced by them. */
export const unfold = Effect.fnUntraced(function* (changes: SomeChanges, path: string) {
	if (changes.range === undefined) return changes;
	const review = yield* Review;
	const within = yield* review.files(changes.at, changes.range, path);
	const { files, folders, cut } = changes.listed;
	const next: SomeChanges = {
		...changes,
		listed: {
			files: [...files, ...within.files],
			folders: [...folders.filter((folder) => folder.path !== path), ...within.folders],
			cut: cut || within.cut,
		},
	};
	return next;
});

/** How long a patch may take: a browser follows a link to another app only for a few seconds after the press. */
const PATCH_WAIT = "2 seconds";

/**
 * The changed file to open, at its first changed line. The line is a comfort: where its patch fails or takes long, the
 * file opens without one. `undefined` for a deleted file.
 */
export const openedChange = Effect.fnUntraced(function* (
	{ at, root, range }: SomeChanges,
	file: ChangedFile,
): Effect.fn.Return<Opened | undefined, never, Review> {
	const path = appendedPath(root, file.path);
	if (path === undefined || file.status === "deleted") return undefined;
	if (range === undefined || file.binary) return { kind: "file", path };
	const review = yield* Review;
	const patch = yield* review.patch(at, range, file).pipe(Effect.timeout(PATCH_WAIT), Effect.option);
	return { kind: "file", path, line: Option.isSome(patch) ? firstChangedLine(patch.value) : undefined };
});

/**
 * The first line a unified diff adds, by its number in the file as it is now; where lines only went, the one now in
 * their place. `undefined` for a patch without lines (a rename, a mode).
 */
export function firstChangedLine(patch: string): number | undefined {
	let line: number | undefined;
	for (const text of patch.split("\n")) {
		const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
		if (hunk !== null) line = Number(hunk[1]);
		else if (line !== undefined) {
			if (text.startsWith("+") || text.startsWith("-")) return Math.max(line, 1);
			if (text.startsWith(" ")) line += 1;
		}
	}
	return undefined;
}
