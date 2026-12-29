// A person's labels and which of their sessions have them. Both are the person's own: the labels a preference, a
// session's labels marks on it, so they follow the person to every browser and nobody else sees them.
import { arr, bool, marked, nullable, obj, oneOf, type Static, str } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { labelsPlugin } from "./plugin.ts";

/** The palette, in the order it is offered. `labels.module.css` has each one's colour. */
export const COLORS = ["rose", "coral", "amber", "olive", "green", "teal", "sky", "indigo", "violet", "slate"] as const;

/** The icons a label may have, in the order they are offered. `icons.tsx` has each one's drawing. */
export const ICONS = [
	"tag",
	"star",
	"flag",
	"bookmark",
	"heart",
	"bug",
	"bolt",
	"build",
	"code",
	"terminal",
	"draw",
	"book",
	"chat",
	"calendar",
	"done",
	"warning",
	"eye",
	"key",
	"layers",
	"sparkle",
] as const;

export const NAME_MAX = 40;
export const LABELS_MAX = 50;
const ID_LENGTH = 8;

const Label = obj({
	id: str({ min: ID_LENGTH, max: ID_LENGTH }),
	name: str({ min: 1, max: NAME_MAX }),
	color: oneOf(...COLORS),
	icon: nullable(oneOf(...ICONS)),
});
export type Label = Static<typeof Label>;
export type LabelColor = Label["color"];
export type LabelIcon = NonNullable<Label["icon"]>;

/** The person's labels, in the order they made them. */
export const Labels = labelsPlugin.preference<Label[]>("labels", {
	version: 1,
	schema: arr(Label, { max: LABELS_MAX }),
	default: [],
});

/** The ids of a session's labels, joined by commas: a mark holds a text, never a list. Read with `labelIdsOf`. */
export const SessionLabels = labelsPlugin.mark("session-labels", str({ max: LABELS_MAX * (ID_LENGTH + 1) }), "");

/** Whether a session has any label. A Selection only finds a mark by its exact value, so `SessionLabels` can't say. */
export const Labelled = labelsPlugin.mark("labelled", bool(), false);

/** The sessions below a workspace that have a label, the newest activity first. */
export const LabelledSessions = labelsPlugin.selection("labelled-sessions", {
	kinds: [SessionWorkspace],
	depth: "below",
	where: marked(Labelled, true),
	sort: [{ by: "touchedAt", dir: "desc" }],
});

export function newLabelId(): string {
	return crypto.randomUUID().slice(0, ID_LENGTH);
}
