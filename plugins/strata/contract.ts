import {
	arr,
	bool,
	editor,
	EpochMs,
	type IdOf,
	int,
	method,
	nullable,
	obj,
	oneOf,
	opt,
	participant,
	PersonId,
	SessionId,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import {
	Capture,
	Definition,
	Frames,
	Interval,
	Key,
	Manifest,
	Mark,
	Note,
	Publication,
	Review,
	SupplyGeneration,
	Series,
} from "./model.ts";
import { strataPlugin } from "./plugin.ts";
import {
	DashboardPresentation,
	DashboardRecipe,
	DashboardBinding,
	dashboardLimits,
} from "./source/dashboard-recipe.ts";

export const BoardView = strataPlugin.view("board");
export const OnCapture = obj({ capture: Key });
export const AddMark = obj({ capture: Key, mark: Mark, request: Key });
export const OpenThread = obj({ capture: Key, anchor: Key, text: Note, request: Key });
export const Ask = obj({
	capture: Key,
	thread: Key,
	comment: opt(Key),
	session: SessionId,
	request: Key,
	refresh: opt(bool()),
});
export type Ask = Static<typeof Ask>;
export const MayAnswer = obj({ capture: Key, anchor: Key, thread: Key, comment: opt(Key), question: Key });
export type MayAnswer = Static<typeof MayAnswer>;
export const Reply = obj({
	question: opt(Key),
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
const planFields = {
	id: Key,
	base: int({ min: 1 }),
	board: str({ min: 1, max: 128 }),
	home: str({ min: 1, max: 128 }),
	window: Interval,
	expiresAt: int(),
	source: Key,
	operation: Key,
	bytes: int(),
	timeoutMs: int(),
	buckets: int(),
	stepMs: int(),
	service: Key,
	region: Key,
};
export const OncePlan = obj(planFields);
export const PilotPlan = obj({ ...planFields, origin: str({ min: 1, max: 512 }), revision: Key });
export type PilotPlan = Static<typeof PilotPlan>;
export type OncePlan = Static<typeof OncePlan>;
export const Receipt = obj({ id: Key });
export const Supply = obj({
	base: int({ min: 1 }),
	supplyGeneration: SupplyGeneration,
	frames: Frames,
	marks: opt(arr(Mark, { max: 32 })),
	request: Key,
});
export type Supply = Static<typeof Supply>;

// A template starts with no evidence or notes. Omitting both opens the built-in example.
export const Make = obj({ publication: opt(Publication), template: opt(Definition) });
export type Make = Static<typeof Make>;
/** base always guards the current board. original instead of overrides repeats an exact frozen recipe. */
export const LiveInput = obj({
	base: int({ min: 1 }),
	service: opt(Key),
	region: opt(Key),
	known: opt(Key),
	window: opt(Interval),
	original: opt(Key),
});
export type LiveInput = Static<typeof LiveInput>;
/** Temporary version only. Null means the reader already has this exact version. */
export const Poll = obj({ id: Key, snapshot: nullable(Capture) });
export type Poll = Static<typeof Poll>;
export const Freeze = obj({ id: Key, mark: opt(Mark), request: Key });
export type Freeze = Static<typeof Freeze>;
export const Frozen = obj({ id: Key, anchor: opt(Key) });
export type Frozen = Static<typeof Frozen>;

/** A board is content in any workspace. Access to evidence comes from the board, never a source grant or a link. */
export const BoardKindV1 = strataPlugin.thing("board", {
	version: 1,
	make: { atLeast: editor },
	// + New opens an explicitly synthetic example. A worker can instead supply its own bounded publication.
	input: Make,
	state: { manifest: Manifest },
	methods: {
		poll: method(LiveInput, Poll),
		freeze: method(Freeze, Frozen),
		capture: method(OnCapture, nullable(Capture)),
		review: method(OnCapture, nullable(Review)),
		mark: method(AddMark, Receipt),
		comment: method(OpenThread, Receipt),
		// Register a request, not a send. Only a confirmed native submission can put it into a conversation.
		ask: method(Ask, Receipt),
		mayAnswer: method(MayAnswer, bool()),
		reply: method(Reply, Receipt),
		resolve: method(Resolve),
		pin: method(Pin),
		revise: method(Revise, Revision),
		/** Append supplied evidence against the current unbound definition. Never executes a source. */
		supply: method(Supply, Receipt),
		/** Explicitly re-run the current fixed template, into a new capture. Never run on an evidence read. */
		rerun: method(obj({ base: int({ min: 1 }) }), Receipt),
	},
	ticks: {
		askAgent: { label: messages.message("tickAsk"), for: "people", gives: ["discuss", "ask"], atLeast: participant },
		read: { label: messages.message("tickRead"), gives: ["manifest", "capture", "review", "poll"], atLeast: viewer },
		discuss: {
			label: messages.message("tickDiscuss"),
			gives: ["read", "freeze", "mark", "comment", "mayAnswer", "reply", "resolve"],
			atLeast: participant,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: ["discuss", "pin", "revise", "rerun", "supply"],
			atLeast: editor,
		},
	},
});
export const BoardKindV2 = BoardKindV1.evolve(
	(e) =>
		e
			.addMembers({
				methods: {
					prepareOnce: method(obj({ base: int({ min: 1 }) }), OncePlan),
					approveOnce: method(obj({ plan: OncePlan }), obj({ snapshot: Capture, confirmation: Key })),
					revokeOnce: method(Receipt),
					shareOnce: method(obj({ id: Key, confirmation: Key }), Receipt),
				},
			})
			.addTick("previewOnce", {
				label: messages.message("tickOnce"),
				gives: ["read", "prepareOnce", "approveOnce", "revokeOnce", "shareOnce"],
			}),
	{ for: { previewOnce: "people" }, atLeast: { previewOnce: editor } },
);
export const BoardKindV3 = BoardKindV2.evolve((e) =>
	e
		.addMembers({
			methods: {
				pilotCurrent: method(Receipt, bool()),
				pilotAvailable: method(obj({}), bool()),
				preparePilot: method(obj({ base: int({ min: 1 }) }), PilotPlan),
				approvePilot: method(obj({ plan: PilotPlan }), obj({ snapshot: Capture })),
				revokePilot: method(Receipt),
			},
		})
		.changeTick("previewOnce", {
			label: messages.message("tickPilot"),
			gives: [
				"read",
				"prepareOnce",
				"approveOnce",
				"revokeOnce",
				"shareOnce",
				"pilotAvailable",
				"pilotCurrent",
				"preparePilot",
				"approvePilot",
				"revokePilot",
			],
		}),
);
// Keep the v3 nominal id: the v4 method contract itself contains it.
export type BoardId = IdOf<typeof BoardKindV3>;
export const BoardId = str<BoardId>();
const mcpName = str({ max: 512 });
export const McpPlan = obj({
	id: Key,
	session: SessionId,
	source: Key,
	name: mcpName,
	fingerprint: Key,
	board: BoardId,
	base: int({ min: 1 }),
	home: Key,
	database: Key,
	window: Interval,
	query: str({ max: 512 }),
	tool: Key,
	expiresAt: int(),
	bytes: int(),
	timeoutMs: int(),
	stepMs: int(),
	buckets: int(),
});
export type McpPlan = Static<typeof McpPlan>;
export const BoardKindV4 = BoardKindV3.evolve((e) =>
	e
		.addMembers({
			methods: {
				mcpEnabled: method(obj({}), bool()),
				mcpSources: method(obj({}), arr(obj({ id: Key, name: mcpName }), { max: 1 })),
				mcpCurrent: method(Receipt, bool()),
				prepareMcp: method(obj({ base: int({ min: 1 }), source: Key, database: Key }), McpPlan),
				approveMcp: method(obj({ plan: McpPlan }), obj({ snapshot: Capture })),
				revokeMcp: method(Receipt),
			},
		})
		.changeTick("previewOnce", {
			gives: [
				"read",
				"prepareOnce",
				"approveOnce",
				"revokeOnce",
				"shareOnce",
				"pilotAvailable",
				"pilotCurrent",
				"preparePilot",
				"approvePilot",
				"revokePilot",
				"mcpEnabled",
				"mcpSources",
				"mcpCurrent",
				"prepareMcp",
				"approveMcp",
				"revokeMcp",
			],
		}),
);

export const DashboardTool = obj({ name: Key, fingerprint: Key, inputSchema: str({ max: 8192 }) });
export type DashboardTool = Static<typeof DashboardTool>;
const registration = { base: int({ min: 1 }), binding: DashboardBinding };
export const DashboardPlan = obj({
	id: Key,
	session: SessionId,
	board: BoardId,
	base: registration.base,
	home: Key,
	recipe: DashboardRecipe,
	bindings: arr(obj({ alias: Key, source: Key, tool: Key, fingerprint: Key, name: mcpName, generation: Key }), {
		min: 1,
		max: dashboardLimits.panels,
	}),
	expiresAt: EpochMs,
	timeoutMs: int(),
});
export type DashboardPlan = Static<typeof DashboardPlan>;
export const DashboardPanels = arr(obj({ id: Key, series: arr(Series, { max: dashboardLimits.panelSeries }) }), {
	min: 1,
	max: dashboardLimits.panels,
});
export const DashboardResult = obj({ createdAt: EpochMs, window: Interval, panels: DashboardPanels });
export type DashboardResult = Static<typeof DashboardResult>;
const dashboardGives = [
	"read",
	"prepareOnce",
	"approveOnce",
	"revokeOnce",
	"shareOnce",
	"pilotAvailable",
	"pilotCurrent",
	"preparePilot",
	"approvePilot",
	"revokePilot",
	"mcpEnabled",
	"mcpSources",
	"mcpCurrent",
	"prepareMcp",
	"approveMcp",
	"revokeMcp",
	"dashboardSources",
	"dashboardTools",
	"saveDashboard",
	"loadDashboard",
	"removeDashboard",
	"prepareDashboard",
	"approveDashboard",
	"dashboardCurrent",
	"refreshDashboard",
	"pauseDashboard",
	"revokeDashboard",
] as const;
export const BoardKindV5 = BoardKindV4.evolve((e) =>
	e
		.addMembers({
			methods: {
				dashboardSources: method(obj({}), arr(obj({ id: Key, name: mcpName }), { max: 16 })),
				dashboardTools: method(obj({ source: Key }), arr(DashboardTool, { max: 128 })),
				saveDashboard: method(obj({ ...registration, trustReadOnly: bool() })),
				loadDashboard: method(obj({}), nullable(DashboardBinding)),
				removeDashboard: method(obj({})),
				prepareDashboard: method(obj(registration), DashboardPlan),
				approveDashboard: method(obj({ plan: DashboardPlan }), Receipt),
				dashboardCurrent: method(Receipt, bool()),
				refreshDashboard: method(Receipt, DashboardResult),
				pauseDashboard: method(Receipt),
				revokeDashboard: method(Receipt),
			},
		})
		.changeTick("previewOnce", {
			label: messages.message("tickDashboard"),
			gives: [...dashboardGives],
		}),
);
// An addressed draft has no physical bindings, registration or authorization.
export const DashboardProposal = obj({
	id: Key,
	board: BoardId,
	base: registration.base,
	home: Key,
	session: SessionId,
	recipe: DashboardRecipe,
	expiresAt: EpochMs,
});
export type DashboardProposal = Static<typeof DashboardProposal>;
const proposalGives = [
	...dashboardGives,
	"dashboardProposalSession",
	"dashboardProposal",
	"dismissDashboardProposal",
	"registerDashboardProposal",
] as const;
export const BoardKindV6 = BoardKindV5.evolve((e) =>
	e
		.addMembers({
			methods: {
				proposeDashboard: method(obj({ base: registration.base, person: PersonId, recipe: DashboardRecipe })),
				dashboardProposal: method(obj({}), nullable(DashboardProposal)),
				dashboardProposalSession: method(obj({}), nullable(SessionId)),
				dismissDashboardProposal: method(Receipt),
				registerDashboardProposal: method(obj({ ...registration, id: Key, trustReadOnly: bool() })),
			},
		})
		.changeTick("edit", { gives: ["discuss", "pin", "revise", "rerun", "supply", "proposeDashboard"] })
		.changeTick("previewOnce", { gives: [...proposalGives] }),
);

// An opt-in is scoped to one saved registration. The page must still request a new, bounded grant.
const visitGives = [
	...proposalGives,
	"holdDashboard",
	"dashboardSession",
	"dashboardAuto",
	"setDashboardAuto",
	"approveDashboardAuto",
] as const;
export const BoardKindV7 = BoardKindV6.evolve((e) =>
	e
		.addMembers({
			methods: {
				holdDashboard: method(obj({ base: registration.base, automatic: bool() })),
				dashboardSession: method(obj({}), nullable(SessionId)),
				dashboardAuto: method(obj({ base: registration.base }), bool()),
				setDashboardAuto: method(obj({ ...registration, enabled: bool() })),
				approveDashboardAuto: method(obj({ plan: DashboardPlan }), Receipt),
			},
		})
		.changeTick("previewOnce", {
			gives: [...visitGives],
		}),
);

// Presentation travels separately: v5–7 recipes, grants and worker queries retain their exact schemas.
const presentationRegistration = { ...registration, trustReadOnly: bool(), presentation: DashboardPresentation };
export const DashboardRange = obj({ ...registration, minutes: oneOf(15, 30, 60), to: nullable(EpochMs) });
export type DashboardRange = Static<typeof DashboardRange>;
const presentationGives = [
	...visitGives,
	"saveDashboardWithViews",
	"registerDashboardProposalWithViews",
	"dashboardPresentation",
	"readDashboardRange",
] as const;
export const BoardKindV8 = BoardKindV7.evolve((e) =>
	e
		.addMembers({
			methods: {
				proposeDashboardWithViews: method(
					obj({
						base: registration.base,
						person: PersonId,
						recipe: DashboardRecipe,
						presentation: DashboardPresentation,
					}),
				),
				saveDashboardWithViews: method(obj(presentationRegistration)),
				registerDashboardProposalWithViews: method(obj({ ...presentationRegistration, id: Key })),
				dashboardPresentation: method(
					obj({ base: registration.base, recipe: DashboardRecipe }),
					nullable(DashboardPresentation),
				),
				readDashboardRange: method(DashboardRange, obj({ id: Key, snapshot: DashboardResult })),
			},
		})
		.changeTick("edit", {
			gives: ["discuss", "pin", "revise", "rerun", "supply", "proposeDashboard", "proposeDashboardWithViews"],
		})
		.changeTick("previewOnce", {
			gives: [...presentationGives],
		}),
);

// Each device keeps its own private receipt. A null snapshot signals promotion,
// not an empty result. Both times use the server clock so a skewed device
// can wait the remaining interval before refreshing.
export const BoardKind = BoardKindV8.evolve((e) =>
	e
		.addMembers({
			methods: {
				approveDashboardVisit: method(obj({ plan: DashboardPlan }), obj({ id: Key, following: bool() })),
				followDashboard: method(
					Receipt,
					obj({ snapshot: nullable(DashboardResult), nextAt: EpochMs, serverNow: EpochMs }),
				),
			},
		})
		.changeTick("previewOnce", {
			gives: [...presentationGives, "approveDashboardVisit", "followDashboard"],
		}),
);
