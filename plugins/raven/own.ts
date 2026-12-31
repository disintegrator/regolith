// What the plugin's facets say to each other, and nobody else.
import {
	arr,
	bool,
	method,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	TypedPath,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ravenPlugin } from "./plugin.ts";

/** A conversation, and the folder it works in. */
const WHERE = { session: SessionId, conversation: ConversationKey, machine: MachineId, folder: TypedPath };
export const Where = obj(WHERE);
export type Where = Static<typeof Where>;

/**
 * Raven's program where a conversation works, on the session's worker: one call of `raven host`. Only the plugin's server
 * is let in. Whoever holds it keeps the program running, and the worker checks at each call that the conversation still
 * works on `machine` in `folder`.
 */
export const Host = ravenPlugin.remote("host", {
	version: 1,
	params: WHERE,
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { call: method(obj({ method: str({ max: 64 }), input: unknown() }), unknown()) },
});

/** What Raven's page asks to have put in the conversation. */
export const Proposal = obj({
	decision: oneOf("commented", "approved", "asked"),
	changeSetId: str({ min: 1, max: 1000 }),
	ids: opt(arr(str({ min: 1, max: 200 }), { max: 1000 })),
});
export type Proposal = Static<typeof Proposal>;

const DraftId = str({ min: 1, max: 64 });
/** A proposal as it would be sent, word for word, under a name of the server's own: Raven can't put another text under it. */
export const Preview = obj({ draft: DraftId, text: str() });
export type Preview = Static<typeof Preview>;

export const Trust = obj({ changeSetId: str({ min: 1, max: 1000 }), allowed: bool() });

/**
 * A review for a person who may send to the session and use the machine, both checked for as long as it is held. What
 * Raven's page asks for that needs the person's yes has a method of its own (`trust`, `send`), which only Pi's page
 * calls, after asking them.
 */
export const Pane = ravenPlugin.remote(
	"pane",
	{
		// Not by `evolve`: what that makes loses `linger: false`.
		version: 2,
		params: WHERE,
		hostAddress: () => Server(),
		admission: obj({}),
		methods: {
			/**
			 * An address of Raven's page, good for one load. With `cache`, one of a small page that takes Raven's from Pi's
			 * page (`LOADER`), with the SHA-256 of the page it is to be given and an address that answers its bytes once.
			 */
			frame: method(obj({ cache: opt(bool()) }), obj({ url: str(), hash: opt(str()), asset: opt(str()) })),
			call: method(obj({ method: oneOf("open", "rpc"), input: unknown() }), unknown()),
			trust: method(Trust, unknown()),
			/** Sends nothing: what `send` would. */
			prepare: method(Proposal, Preview),
			/** Puts what was prepared in the conversation, once however often it is called, and answers Raven's receipt. */
			send: method(obj({ draft: DraftId }), unknown()),
		},
	},
	// Holding it keeps Raven running.
	{ linger: false },
);
