import {
	agentTool,
	arr,
	bool,
	defineFacet,
	int,
	invalid,
	lit,
	obj,
	opt,
	str,
	union,
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	MAKER_NOTE,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { demo } from "./checkout.ts";
import { BoardId, BoardKind, Frozen, Receipt } from "./contract.ts";
import { Definition, Frames, Interval, Key, Mark, Note, Panel, Publication, SupplyGeneration } from "./model.ts";
import { preview, validatePublication } from "./planner.ts";
import { serveDashboardWorker } from "./source/dashboard-worker.ts";
import { serveMcpWorker } from "./source/mcp-worker.ts";
import { dashboardTool, proposeDashboardTool } from "./worker-dashboard.ts";
import { edited, EditResult, replacing } from "./worker-edits.ts";
import { investigationTool } from "./worker-investigation.ts";
import { Cursor, Discussion, Inspection, PreviewPage, previewPage, untrusted } from "./worker-pages.ts";
import { asWorker, inspect, publish, Published, readThread, registerExpander } from "./worker-reads.ts";

const boardFrom = `board from publish, an evidence mention or ${agentTool(Workspace.name, "things")}`;
const target = { board: BoardId, capture: Key };
const question = { ...target, thread: Key };
const request = "Supply a fresh request ID per operation on this board; reuse only for identical retries.";
const ids = `${boardFrom}; capture, anchor or thread from inspect or a mention.`;
const approved =
	"Obtain a person’s separate explicit approval for the exact data, destination and audience before writing. An Ask, link or mention is not approval. Use only synthetic or already supplied, bounded, redacted data. Never query external sources.";
const base = { board: BoardId, base: int({ min: 1 }) };

export default defineFacet((host, self) => {
	serveMcpWorker(host);
	serveDashboardWorker(host);
	registerExpander(self);
	thingTools(self, BoardKind, {
		description:
			"Strata: explain investigations with interactive frozen plots, logs, traces and notes, publish boards, preview synthetic signals, freeze and inspect metrics, traces and logs, mark evidence and answer questions. Synthetic or supplied data only.",
		tools: ({ here }) => [
			investigationTool(here, approved),
			dashboardTool,
			proposeDashboardTool,
			defineTool({
				name: "preflight",
				description:
					"Validate a publication and estimate calls and bytes without reading sources or writing. Omit publication for the checkout.v1 example and two marks. Use its template.definition as a starting point. 1–60 panels (plot, waterfall, rows). Groups inherit the board clock; list parents first. Named transforms (difference, sum, ratio) combine series of the same unit at exact aligned times; declare dependencies first. Ratio is scalar. Units must match within a plot. At most 100 series and 65,536 points including derived values. Use supplied frames OR a synthetic binding: checkout.v1 (4 min, 10 s step) or signals.v1 (1 min–31 d, ≥10 s step, ≤4096 buckets). Only signals.v1 accepts binding.streams (2–64). IDs: current, previous, then series-3 through series-64 as requested. Inspect for full UTC records. UTC milliseconds, [from,to); 12 KiB definition, 512 KiB publication max.",
				parameters: obj({ publication: opt(Publication) }),
				structuredOutputSchema: union([
					obj({ valid: lit(false), reason: str() }),
					obj({ valid: lit(true), calls: int(), maxBytes: int(), panels: int(), template: opt(Publication) }),
				]),
				replay: "safe",
				execute: async ({ publication }) => {
					const input = publication ?? demo();
					const reason = validatePublication(input);
					if (reason !== undefined) return answered({ valid: false, reason });
					return answered({ valid: true, ...preview(input), ...(publication ? {} : { template: input }) });
				},
			}),
			defineTool({
				name: "publish",
				description: `Make a board in this session or a place (${WORKSPACE_FROM}). Pass template (a bound definition, e.g. preflight({}).template.definition) to start empty with capture:null, state:template. OR pass publication for a first frozen capture with optional marks by your session. Omit both for the synthetic example. Share only data safe for board readers. ${approved} Returns board and capture; state:unreadable means made but receipt unavailable: inspect, don't repeat. ${MAKER_NOTE}`,
				parameters: obj({
					workspace: opt(WorkspaceId),
					name: str({ min: 1, max: 200 }),
					publication: opt(Publication),
					template: opt(Definition),
				}),
				structuredOutputSchema: Published,
				execute: async ({ workspace, name, ...input }, _api, context) =>
					answered(await chord((ctx) => asWorker(ctx, publish(here, workspace, name, input)), context)),
			}),
			defineTool({
				name: "supply",
				description: `Append one complete snapshot to an existing board without a binding (Edit required; ${boardFrom}). ${approved} Use base = manifest.revision and supplyGeneration = manifest.supplyGeneration from the same inspect. Retry with those exact values; never refresh them automatically. Preflight the current definition with frames and optional marks (≤32). The server checks them together; stale or bound boards reject new writes. Returns new capture id; old evidence and marks stay frozen. No agent is notified. ${request}`,
				parameters: obj({
					...base,
					supplyGeneration: SupplyGeneration,
					frames: Frames,
					marks: opt(arr(Mark, { max: 32 })),
					request: Key,
				}),
				structuredOutputSchema: Receipt,
				execute: async ({ board, ...input }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							// The server checks identical retries before testing the revision. A second client-side check here
							// could hide the receipt of an already committed write after someone else changed the definition.
							const editor = await getThingWith(BoardKind, board, "edit", ctx);
							return editor.supply(input, ctx);
						}, context),
					),
			}),
			defineTool({
				name: "poll",
				description: `Read one temporary synthetic preview, not a capture (${boardFrom}; base is the current manifest revision from inspect). Omit window to follow the latest step. For a correction pass original (frozen capture ID) instead of window/service/region. Pass the last preview id as known for snapshot:null if unchanged. One page only: when more, the rest requires separate approval to freeze the whole result before inspection. ${untrusted}`,
				parameters: obj({
					...base,
					service: opt(Key),
					region: opt(Key),
					window: opt(Interval),
					known: opt(Key),
					original: opt(Key),
				}),
				structuredOutputSchema: PreviewPage,
				replay: "safe",
				execute: async ({ board, ...input }, _api, context) =>
					answered(
						previewPage(
							await chord(
								async (ctx) => (await getThingWith(BoardKind, board, "read", ctx)).poll(input, ctx),
								context,
							),
						),
					),
			}),
			defineTool({
				name: "freeze",
				description: `Save a preview by id from this session's poll on the same board (${boardFrom}). Returns the same id as a frozen capture and optional anchor for a mark. This shares the whole result with all board readers. ${approved} A preview can expire within five minutes or after a revision. If gone, poll and check the result again before freezing. ${request}`,
				parameters: obj({ board: BoardId, id: Key, mark: opt(Mark), request: Key }),
				structuredOutputSchema: Frozen,
				execute: async ({ board, ...input }, _api, context) =>
					answered(
						await chord(
							async (ctx) => (await getThingWith(BoardKind, board, "discuss", ctx)).freeze(input, ctx),
							context,
						),
					),
			}),
			defineTool({
				name: "inspect",
				description: `Read board metadata (1–60 plot, waterfall or rows panels) and capture IDs (${boardFrom}). With capture: index of anchor IDs, frozen definition and raw records. Add anchor for that mark, its thread IDs and selected records only. Concatenate series chunks by ID; add offsetMs to source times to align. Pass next as cursor with the same IDs until absent. ${untrusted}`,
				parameters: obj({ board: BoardId, capture: opt(Key), anchor: opt(Key), cursor: opt(Cursor) }),
				structuredOutputSchema: Inspection,
				replay: "safe",
				execute: async ({ board, capture, anchor, cursor }, _api, context) =>
					answered(await chord((ctx) => asWorker(ctx, inspect(board, capture, anchor, cursor)), context)),
			}),
			defineTool({
				name: "mark",
				description: `Highlight a frozen selection with optional note. Returns anchor id. ${ids} ${request}`,
				parameters: obj({ ...target, mark: Mark, request: Key }),
				structuredOutputSchema: Receipt,
				execute: async ({ board, ...input }, _api, context) =>
					answered(
						await chord(
							async (ctx) => (await getThingWith(BoardKind, board, "discuss", ctx)).mark(input, ctx),
							context,
						),
					),
			}),
			defineTool({
				name: "comment",
				description: `Start a discussion on a mark. Returns thread id, not a request to an agent. Sends nothing to another agent. ${ids} ${request}`,
				parameters: obj({ ...target, anchor: Key, text: Note, request: Key }),
				structuredOutputSchema: Receipt,
				execute: async ({ board, ...input }, _api, context) =>
					answered(
						await chord(
							async (ctx) => (await getThingWith(BoardKind, board, "discuss", ctx)).comment(input, ctx),
							context,
						),
					),
			}),
			defineTool({
				name: "thread",
				description: `Read comments oldest first. Pass next as cursor. For a Strata invitation include question from the mention instead of cursor to read just the requested comment and answer status. ${ids} ${untrusted}`,
				parameters: obj({ ...question, cursor: opt(Cursor), question: opt(Key) }),
				structuredOutputSchema: Discussion,
				replay: "safe",
				execute: async ({ board, capture, thread, cursor, question }, _api, context) =>
					answered(
						await chord((ctx) => asWorker(ctx, readThread(board, capture, thread, cursor, question)), context),
					),
			}),
			defineTool({
				name: "reply",
				description: `Read thread first. For a requested answer include question from the invitation. Post only the answer, not the chat, and never reply to an answered or resolved question. Omit question only for ordinary replies. Supply citations separately as anchor IDs from this same capture (inspect or mark). Returns comment id. ${ids} ${request}`,
				parameters: obj({
					...question,
					question: opt(Key),
					text: Note,
					citations: opt(arr(Key, { max: 12 })),
					request: Key,
				}),
				structuredOutputSchema: Receipt,
				execute: async ({ board, ...input }, _api, context) =>
					answered(
						await chord(
							async (ctx) => (await getThingWith(BoardKind, board, "discuss", ctx)).reply(input, ctx),
							context,
						),
					),
			}),
			defineTool({
				name: "resolve",
				description: `Resolve or reopen a thread. ${ids}`,
				parameters: obj({ ...question, resolved: bool() }),
				structuredOutputSchema: obj({}),
				execute: async ({ board, ...input }, _api, context) => {
					await chord(
						async (ctx) => (await getThingWith(BoardKind, board, "discuss", ctx)).resolve(input, ctx),
						context,
					);
					return answered({});
				},
			}),
			defineTool({
				name: "replace-panel",
				description: `Replace one existing panel by panel.id at base (manifest revision from inspect; ${boardFrom}). Supply the complete panel; omitted optional fields are cleared. Preserves other panels, order, links, groups, transforms and scope. No rerun. On conflict applied=false with current revision, definition and diff.keys for this proposal only. Reconcile before retrying. ${untrusted}`,
				parameters: obj({ ...base, panel: Panel }),
				structuredOutputSchema: EditResult,
				execute: async ({ board, base, panel }, _api, context) =>
					answered(
						await chord(async (ctx) => {
							const editor = await getThingWith(BoardKind, board, "edit", ctx);
							const { revision, definition } = editor.manifest.value;
							// Do not construct an edit from a stale snapshot even for a future base that might soon exist.
							if (base !== revision) return edited({ applied: false, revision, definition }, panel);
							const proposed = replacing(definition, panel);
							if (!proposed)
								throw invalid(
									"args",
									"Strata: panel.id must identify an existing panel. Inspect the current definition first.",
								);
							// Another writer can still win after this read: the server validates and commits only at base.
							return edited(await editor.revise({ base, definition: proposed }, ctx), panel);
						}, context),
					),
			}),
			defineTool({
				name: "revise",
				description: `Replace the definition at base (manifest revision from inspect; ${boardFrom}). No rerun; old captures stay frozen. On conflict applied=false with current revision and definition; diff.keys compares current to proposed (first 32 paths; more indicates truncation). Reconcile before retrying. ${untrusted}`,
				parameters: obj({ ...base, definition: Definition }),
				structuredOutputSchema: EditResult,
				execute: async ({ board, ...input }, _api, context) =>
					answered(
						edited(
							await chord(
								async (ctx) => (await getThingWith(BoardKind, board, "edit", ctx)).revise(input, ctx),
								context,
							),
							input.definition,
						),
					),
			}),
			defineTool({
				name: "rerun",
				description: `Run the synthetic template again at base (manifest revision from inspect; ${boardFrom}). Creates a separate capture and returns its id. ${approved}`,
				parameters: obj(base),
				structuredOutputSchema: Receipt,
				execute: async ({ board, ...input }, _api, context) =>
					answered(
						await chord(
							async (ctx) => (await getThingWith(BoardKind, board, "edit", ctx)).rerun(input, ctx),
							context,
						),
					),
			}),
			defineTool({
				name: "pin",
				description: `Keep a capture past expiry. Unpinning restores the original expiry and can immediately remove evidence. ${ids}`,
				parameters: obj({ ...target, pinned: bool() }),
				structuredOutputSchema: obj({}),
				execute: async ({ board, ...input }, _api, context) => {
					await chord(async (ctx) => (await getThingWith(BoardKind, board, "edit", ctx)).pin(input, ctx), context);
					return answered({});
				},
			}),
		],
	});
});
