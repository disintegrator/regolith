import {
	arr,
	bool,
	editor,
	type IdOf,
	int,
	method,
	nullable,
	obj,
	opt,
	participant,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { Capture, Definition, Key, Manifest, Mark, Note, Publication, Review } from "./model.ts";
import { strataPlugin } from "./plugin.ts";

export const BoardView = strataPlugin.view("board");
export const OnCapture = obj({ capture: Key });
export const AddMark = obj({ capture: Key, mark: Mark, request: Key });
export const OpenThread = obj({ capture: Key, anchor: Key, text: Note, request: Key });
export const Reply = obj({
	capture: Key,
	thread: Key,
	text: Note,
	request: Key,
	citations: opt(arr(Key, { max: 12 })),
});
export const Resolve = obj({ capture: Key, thread: Key, resolved: bool() });
export const Pin = obj({ capture: Key, pinned: bool() });
export const Revise = obj({ base: int({ min: 1 }), definition: Definition });
export const Revision = obj({ applied: bool(), revision: int({ min: 1 }), definition: Definition });
export const Receipt = obj({ id: Key });

/** A board is content in any workspace. Access to evidence comes from the board, never a source grant or a link. */
export const BoardKind = strataPlugin.thing("board", {
	version: 1,
	make: { atLeast: editor },
	// + New opens an explicitly synthetic example. A worker can instead supply its own bounded publication.
	input: obj({ publication: opt(Publication) }),
	state: { manifest: Manifest },
	methods: {
		capture: method(OnCapture, nullable(Capture)),
		review: method(OnCapture, nullable(Review)),
		mark: method(AddMark, Receipt),
		comment: method(OpenThread, Receipt),
		reply: method(Reply, Receipt),
		resolve: method(Resolve),
		pin: method(Pin),
		revise: method(Revise, Revision),
		/** Explicitly re-run the current fixed template, into a new capture. Never run on an evidence read. */
		rerun: method(obj({ base: int({ min: 1 }) }), Receipt),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["manifest", "capture", "review"], atLeast: viewer },
		discuss: {
			label: messages.message("tickDiscuss"),
			gives: ["read", "mark", "comment", "reply", "resolve"],
			atLeast: participant,
		},
		edit: { label: messages.message("tickEdit"), gives: ["discuss", "pin", "revise", "rerun"], atLeast: editor },
	},
});
export type BoardId = IdOf<typeof BoardKind>;
export const BoardId = str<BoardId>();
