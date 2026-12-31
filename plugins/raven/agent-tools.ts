// The agents' Raven tools (`regolith__raven__tools__…`): the review of the changes where the calling conversation works.
// None takes a folder, and none approves, sends or reads what a person hasn't sent: that is the pane's.
import {
	agentTool,
	arr,
	type Context,
	bool,
	described,
	forbidden,
	int,
	obj,
	num,
	oneOf,
	opt,
	str,
} from "@earendil-works/pi-roam/v1";
import { conversationKey, type Location } from "@earendil-works/pi-roam/v1/harness";
import { chord, type ConversationId } from "@earendil-works/pi-roam/v1/worker";
import { answered, type CodeModeTool, defineTool, Shows } from "@earendil-works/pi-roam/v1/worker/harness";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { refusal, runRoam } from "../../shared/roam.ts";
import { RAVEN_SWITCHES, RavenTools } from "./contract.ts";
import { PlaceHost } from "./host-places.ts";
import { ravenPlugin } from "./plugin.ts";
import { wordOf } from "./spot.ts";

export const DESCRIPTION =
	"Raven: show the person a review of the changes where you work, explain them and reply to feedback in the review.";

export const INSTRUCTIONS =
	"`open_review` shows the review beside the conversation: the changes in your working directory against their base, " +
	"uncommitted work included. Never wait or poll for an answer: the person's comments, approval and follow-ups come to " +
	"you as their next message. Reply in Raven, not in the conversation. Use `reply_to_comments` for each comment: " +
	"say what you did and resolve it if fully addressed; otherwise explain why and leave it unresolved. Answer " +
	"follow-up questions with `reply_to_followups`. To explain a change, call `describe_review`, read the code, " +
	"then `add_inquiry`. Fold lines that need no reading with `focus_review`.";

/** Where a conversation works now; none when it works nowhere. */
export type LocationOf = (conversation: ConversationId, context: Context) => Promise<Location | undefined>;

type Verb = (typeof RAVEN_SWITCHES)[number];

/** No more files than this are described: of a larger change, the largest. */
const FILES_MAX = 300;

const View = oneOf("focus", "diff", "file");
const Runs = arr(arr(int(), { min: 2, max: 2 }));
const InquiryRow = obj({ id: str(), title: str() });
const Ids = arr(str({ min: 1, max: 200 }), { min: 1, max: 200 });
const Path = described(str({ min: 1, max: 4096 }), "A file, from the repository's root.");
const Line = int({ min: 1 });

const Totals = Schema.Struct({ files: Schema.Int, additions: Schema.Int, deletions: Schema.Int });
const Opened = Schema.Struct({
	/** Names the change itself: the same for as long as nothing in it changed. */
	key: Schema.optional(Schema.String),
	title: Schema.String,
	pullRequest: Schema.optional(Schema.Int),
	baseRef: Schema.String,
	head: Schema.String,
	worktree: Schema.Boolean,
	total: Totals,
	baseNote: Schema.optional(Schema.String),
});
const LineRun = Schema.mutable(Schema.Array(Schema.Int));
const Described = Schema.Struct({
	base: Schema.String,
	head: Schema.String,
	files: Schema.Array(
		Schema.Struct({
			path: Schema.String,
			status: Schema.String,
			additions: Schema.Int,
			deletions: Schema.Int,
			skipped: Schema.optionalKey(Schema.Boolean),
			units: Schema.mutable(
				Schema.Array(
					Schema.Struct({ name: Schema.String, kind: Schema.String, lines: Schema.optionalKey(LineRun) }),
				),
			),
			added: Schema.optionalKey(Schema.mutable(Schema.Array(LineRun))),
			removed: Schema.optionalKey(Schema.mutable(Schema.Array(LineRun))),
		}),
	),
	inquiries: Schema.mutable(
		Schema.Array(
			Schema.Struct({ id: Schema.String, title: Schema.String, author: Schema.String, stops: Schema.Int }),
		),
	),
	focus: Schema.Struct({
		folds: Schema.Int,
		view: Schema.Literals(["focus", "diff", "file"]),
		by: Schema.Literals(["agent", "settings"]),
	}),
});
const Inquiry = Schema.Struct({ id: Schema.String, title: Schema.String, stops: Schema.Array(Schema.Unknown) });
const Inquiries = Schema.mutable(Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })));
const Folds = Schema.Array(Schema.Struct({ line: Schema.Int, endLine: Schema.optional(Schema.Int) }));
const Shown = Schema.Struct({ shown: Schema.Literals(["focus", "diff", "file"]) });
const Replied = Schema.Struct({ replied: Schema.Int });
const Diagram = Schema.Struct({
	drawn: Schema.Boolean,
	kind: Schema.optionalKey(Schema.String),
	width: Schema.optionalKey(Schema.Finite),
	height: Schema.optionalKey(Schema.Finite),
	error: Schema.optionalKey(Schema.String),
});

export function ravenTools(locationOf: LocationOf): readonly CodeModeTool[] {
	/** Asks the program where `conversation` works; what it answers is read as `Answer`. */
	const ask = async <A>(
		conversation: ConversationId,
		[method, input]: readonly [string, object],
		Answer: Schema.Codec<A, unknown>,
		context: Context,
	): Promise<A> => {
		const location = await locationOf(conversation, context);
		if (location === undefined) throw forbidden("raven: this conversation works on no machine, so it has no changes");
		const { machine, folder } = location;
		return chord(async (ctx) => {
			const answer = await (await ctx.get(PlaceHost, { machine, folder })).call({ method, input }, ctx);
			return runRoam(
				Schema.decodeUnknownEffect(Answer)(answer).pipe(
					Effect.mapError((error) => refusal(`raven: \`${method}\` answered something else: ${error.message}`)),
				),
				ctx,
			);
		}, context);
	};

	const tools: Record<Verb, CodeModeTool> = {
		open_review: defineTool({
			name: named("open_review"),
			description:
				"Shows the person the review of the changes where you work, beside the conversation: the difference from its " +
				"base, uncommitted work included. Ask again once you changed something: they are offered the new " +
				"state, and keep their marks and comments. Say in " +
				"your reply that it is waiting for them, and end your turn: their answer comes as their next message.",
			parameters: obj({}),
			structuredOutputSchema: obj({
				title: str(),
				pull_request: opt(int()),
				base: str(),
				head: str(),
				files: int(),
				additions: int(),
				deletions: int(),
				note: opt(str()),
			}),
			execute: async (_args, { conversationId }, context) => {
				const { key, title, pullRequest, baseRef, head, worktree, total, baseNote } = await ask(
					conversationId,
					["open", {}],
					Opened,
					context,
				);
				await chord(
					async (ctx) =>
						(await ctx.get(Shows, {})).showPart(
							{
								part: ravenPlugin.id("pane"),
								value: wordOf({ conversation: conversationKey(conversationId), review: key }),
							},
							ctx,
						),
					context,
				);
				return answered({
					title,
					...(pullRequest === undefined ? {} : { pull_request: pullRequest }),
					base: baseRef,
					head: worktree ? "the working tree" : head,
					...total,
					...(baseNote === undefined ? {} : { note: baseNote }),
				});
			},
		}),
		describe_review: defineTool({
			name: named("describe_review"),
			description:
				"What the review holds: what it compares, its files, and for each the changed declarations with their lines in " +
				"the file as it stands. Call it before `add_inquiry` and `focus_review`, and again after you change code.",
			parameters: obj({}),
			structuredOutputSchema: obj({
				base: str(),
				head: str(),
				files: arr(
					obj({
						path: str(),
						status: str(),
						additions: int(),
						deletions: int(),
						skipped: opt(described(bool(), "Left out of the review by a rule: generated code, a lockfile.")),
						units: arr(
							obj({
								name: str(),
								kind: str(),
								lines: opt(described(arr(int()), "First and last line; none for a removed declaration.")),
							}),
						),
						added: opt(described(Runs, "First and last of each run of added lines, in the file as it stands.")),
						removed: opt(described(Runs, "First and last of each run of removed lines, in the file as it was.")),
					}),
				),
				more_files: opt(described(int(), "How many smaller files are not listed.")),
				inquiries: described(
					arr(obj({ id: str(), title: str(), author: str(), stops: int() })),
					"The lines of inquiry in the review, in their order.",
				),
				focus: obj({ folds: int(), view: View, by: oneOf("agent", "settings") }),
			}),
			replay: "safe",
			execute: async (_args, { conversationId }, context) => {
				const { files, ...review } = await ask(conversationId, ["describe", {}], Described, context);
				const listed = files.toSorted(
					(a, b) =>
						Number(a.skipped === true) - Number(b.skipped === true) ||
						b.additions + b.deletions - a.additions - a.deletions,
				);
				return answered({
					...review,
					files: listed.slice(0, FILES_MAX),
					...(files.length > FILES_MAX ? { more_files: files.length - FILES_MAX } : {}),
				});
			},
		}),
		add_inquiry: defineTool({
			name: named("add_inquiry"),
			description:
				"Writes an explanation into the review for the person to walk: a question, its answer as a summary, and the " +
				"places in the code that show it, each with a note. Give real paths and lines of the files as they stand: a stop " +
				"that isn't there is refused, as is a summary with a diagram that can't be drawn (`check_diagram`). One of the " +
				"same title is replaced. It asks nothing of the person: don't wait for an answer.",
			parameters: obj({
				title: described(str({ min: 1, max: 200 }), "The question it answers, as the person would ask it."),
				summary: described(
					str({ min: 1, max: 12_000 }),
					"The answer, in Markdown: what the stops add up to. A `mermaid` code block is drawn.",
				),
				numbered: opt(
					described(bool(), "Whether the stops are steps to read in order: each then shows its number."),
				),
				stops: arr(
					obj({
						path: Path,
						line: opt(described(Line, "The first line the note is about; none: the whole file.")),
						end_line: opt(described(Line, "The last line, when there are several.")),
						note: described(str({ min: 1, max: 4_000 }), "What to see here and why it matters."),
					}),
					{ min: 1, max: 40 },
				),
			}),
			structuredOutputSchema: obj({ inquiry_id: str(), title: str(), stops: int() }),
			execute: async ({ stops, ...inquiry }, { conversationId }, context) => {
				const {
					id,
					title,
					stops: written,
				} = await ask(
					conversationId,
					[
						"inquiry",
						{
							...inquiry,
							stops: stops.map(({ note, end_line, ...at }) => ({
								...at,
								...(end_line === undefined ? {} : { endLine: end_line }),
								body: note,
							})),
						},
					],
					Inquiry,
					context,
				);
				return answered({ inquiry_id: id, title, stops: written.length });
			},
		}),
		remove_inquiry: defineTool({
			name: named("remove_inquiry"),
			description:
				"Takes lines of inquiry out of the review, with every note in them, by their ids (`describe_review` lists them). " +
				"An unknown id refuses the whole call. To change one, write it again under the same title instead.",
			parameters: obj({ inquiry_ids: Ids }),
			structuredOutputSchema: obj({ inquiries: described(arr(InquiryRow), "Those left, in their order.") }),
			execute: async ({ inquiry_ids: ids }, { conversationId }, context) =>
				answered({ inquiries: await ask(conversationId, ["remove", { ids }], Inquiries, context) }),
		}),
		order_inquiries: defineTool({
			name: named("order_inquiries"),
			description:
				"Orders the review's lines of inquiry by their ids (`describe_review` lists them): those named come first, the " +
				"others follow as they were. An unknown id, or one named twice, refuses the whole call.",
			parameters: obj({ inquiry_ids: Ids }),
			structuredOutputSchema: obj({ inquiries: described(arr(InquiryRow), "All of them, in their order.") }),
			execute: async ({ inquiry_ids: ids }, { conversationId }, context) =>
				answered({ inquiries: await ask(conversationId, ["order", { ids }], Inquiries, context) }),
		}),
		focus_review: defineTool({
			name: named("focus_review"),
			description:
				"Folds runs of changed lines away, each shown as one row saying why, which the person can open. Fold what is " +
				"surely mechanical (imports, a repeated rename, regenerated tables), leave one example of a repeated change, and " +
				"leave whatever decides behaviour. Only lines that `describe_review` lists as added or removed can be folded. " +
				"Each call replaces the folds before it; an empty list unfolds everything.",
			parameters: obj({
				folds: arr(
					obj({
						path: Path,
						side: opt(
							described(
								oneOf("new", "old"),
								"`new` (the default): added lines. `old`: removed lines, as they were.",
							),
						),
						line: described(Line, "The first line to fold."),
						end_line: opt(described(Line, "The last line, when there are several.")),
						why: described(str({ min: 1, max: 300 }), "What the lines are, in a few words."),
					}),
					{ max: 400 },
				),
			}),
			structuredOutputSchema: obj({ folds: int(), lines: described(int(), "How many changed lines they take.") }),
			execute: async ({ folds }, { conversationId }, context) => {
				const folded = await ask(
					conversationId,
					[
						"focus",
						{
							folds: folds.map(({ side = "new", end_line, ...fold }) => ({
								...fold,
								side,
								...(end_line === undefined ? {} : { endLine: end_line }),
							})),
						},
					],
					Folds,
					context,
				);
				return answered({
					folds: folded.length,
					lines: folded.reduce((sum, { line, endLine = line }) => sum + endLine - line + 1, 0),
				});
			},
		}),
		configure_review: defineTool({
			name: named("configure_review"),
			description:
				"Sets the view the review shows: `focus` (changes, with what you folded as one row each), `diff` (every changed " +
				"line) or `file` (whole files). It replaces what the person chose, so call it only when they ask or when a view " +
				"clearly serves what you show them.",
			parameters: obj({ view: View }),
			structuredOutputSchema: obj({ view: View }),
			execute: async ({ view }, { conversationId }, context) =>
				answered({ view: (await ask(conversationId, ["view", { shown: view }], Shown, context)).shown }),
		}),
		reply_to_comments: defineTool({
			name: named("reply_to_comments"),
			description:
				"Reply to every review comment in Raven, not in the conversation. Answer questions in the reply. " +
				"If addressed, say what you did and resolve the comment. Otherwise explain why and leave it unresolved.",
			parameters: obj({
				replies: arr(
					obj({
						comment_id: described(str({ min: 1, max: 200 }), "The comment's id, from the person's message."),
						reply: described(str({ min: 1, max: 12_000 }), "Your reply, in Markdown."),
						resolved: described(bool(), "True only if you addressed the comment."),
					}),
					{ min: 1, max: 100 },
				),
			}),
			structuredOutputSchema: obj({ replied: int() }),
			execute: async ({ replies }, { conversationId }, context) =>
				answered(
					await ask(
						conversationId,
						[
							"reply_to_comments",
							{ replies: replies.map(({ comment_id: id, reply: body, resolved }) => ({ id, body, resolved })) },
						],
						Replied,
						context,
					),
				),
		}),
		reply_to_followups: defineTool({
			name: named("reply_to_followups"),
			description:
				"Answer follow-up questions in Raven, not in the conversation. Each reply appears under the question. " +
				"Answer them all in one call. Change code only when a follow-up asks for it, and say in the reply what you changed. " +
				"An unknown or answered follow-up refuses the whole call. Further follow-ups come as the person's next message.",
			parameters: obj({
				replies: arr(
					obj({
						followup_id: described(str({ min: 1, max: 200 }), "The follow-up's id, from the person's message."),
						reply: described(str({ min: 1, max: 12_000 }), "Your reply, in Markdown."),
					}),
					{ min: 1, max: 100 },
				),
			}),
			structuredOutputSchema: obj({ replied: int() }),
			execute: async ({ replies }, { conversationId }, context) =>
				answered(
					await ask(
						conversationId,
						["reply", { replies: replies.map(({ followup_id: id, reply: body }) => ({ id, body })) }],
						Replied,
						context,
					),
				),
		}),
		check_diagram: defineTool({
			name: named("check_diagram"),
			description:
				"Checks that a Mermaid diagram can be drawn, without writing anything: its kind and size, or why it can't be. " +
				"Call it before `add_inquiry` with a summary that has one.",
			parameters: obj({ source: described(str({ min: 1, max: 50_000 }), "The diagram, without its code fence.") }),
			structuredOutputSchema: obj({
				drawn: bool(),
				kind: opt(str()),
				width: opt(num()),
				height: opt(num()),
				error: opt(str()),
			}),
			replay: "safe",
			execute: async ({ source }, { conversationId }, context) =>
				answered(await ask(conversationId, ["diagram", { source }], Diagram, context)),
		}),
	};
	return RAVEN_SWITCHES.map((verb) => tools[verb]);
}

function named(verb: Verb): string {
	return agentTool(RavenTools.name, verb);
}
