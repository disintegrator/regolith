import {
	type Context,
	contribute,
	type Ctx,
	defineFacet,
	type FacetHost,
	type Host as RoamHost,
	isChordError,
	type PiRoamPrincipal,
	untilAborted,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import {
	abortWhenLost,
	Http,
	type HttpRequest,
	type HttpResponse,
	ServerRuntime,
} from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { denial, fromRoam, refusal, type RoamError, runRoam } from "../../shared/roam.ts";
import { admitReviewer } from "./access.ts";
import { assetOf, hashOf, isNonced } from "./asset.ts";
import { RAVEN_SWITCHES, RavenTools } from "./contract.ts";
import { frameHeaders, LOADER, type Part, pathOf, routeOf, whereOf } from "./frame.ts";
import { messages } from "./messages.ts";
import { Host, Pane, type Where } from "./own.ts";
import { ravenPlugin } from "./plugin.ts";
import { answerAs, Conversation, type Drafts, prepare, Raven, send } from "./sending.ts";

const Switches = ravenPlugin.thingValue(RavenTools, "switches", {
	...switchesValue(RAVEN_SWITCHES),
	version: 2,
	// Keep replies off where the person turned them off before comment replies had their own switch.
	migrate: (old) => {
		const disabled = old as string[];
		return disabled.includes("reply_to_followups") ? [...disabled, "reply_to_comments"] : disabled;
	},
});

const Page = Schema.Struct({ html: Schema.String });
const Named = Schema.Struct({ method: Schema.String });

export default defineFacet((host) => {
	serveToolSwitches(host, RavenTools, RAVEN_SWITCHES, Switches);
	servePane(host);
	serveFrame(host);
});

function servePane(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		Pane,
		(where, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const drafts: Drafts = new Map();
			let live: Context | undefined;
			let holding = false;
			self.onLive(async (ctx) => {
				live = ctx;
			});
			/** Holds the worker's object while this one is held, so that Raven doesn't stop between two calls. */
			const hold = () => {
				if (holding || live === undefined) return;
				const lifetime = live;
				holding = true;
				void runtime.value.host
					.root(async (root) => {
						await root.get(Host, where);
						await untilAborted(lifetime);
					}, lifetime)
					// The call beside it says what is wrong.
					.catch(() => undefined)
					.finally(() => {
						holding = false;
					});
			};
			const raven = Raven.of({
				call: (method, input) => {
					hold();
					return ask(runtime.value.host, where, method, input);
				},
			});
			const run = <A>(effect: Effect.Effect<A, RoamError, Raven>, ctx: Context) =>
				runRoam(Effect.provideService(effect, Raven, raven), ctx);
			return {
				frame: ({ cache }, ctx) =>
					run(
						Effect.gen(function* () {
							const { principal } = ctx;
							if (principal?.kind !== "person" || principal.signIn === undefined)
								return yield* denial("raven: a review needs a sign-in", {
									message: messages.message("noSignIn"),
								});
							const { signIn } = principal;
							const address = (part: Part) =>
								fromRoam(async (call) =>
									(await ctx.get(SignIns, {})).urlToken({ signIn, path: pathOf(part, where) }, call),
								).pipe(Effect.map(({ url }) => url));
							// Raven that doesn't start says why here; in the frame there would be only an empty page.
							if (cache !== true) {
								yield* raven.call("hello", {});
								return { url: yield* address("frame") };
							}
							// What the page has kept is asked for by the name of what Raven has now.
							const { html } = yield* Effect.flatMap(raven.call("frame", {}), answerAs(Page));
							if (isNonced(html)) return { url: yield* address("frame") };
							const [url, asset] = yield* Effect.all([address("load"), address("asset")], { concurrency: 2 });
							return { url, hash: hashOf(html), asset };
						}),
						ctx,
					),
				call: ({ method, input }, ctx) =>
					run(
						Effect.gen(function* () {
							if (method === "rpc") {
								const named = yield* answerAs(Named)(input);
								if (named.method === "lsp.trust")
									return yield* refusal("raven: lsp.trust is for the person to answer", {
										message: messages.message("unknownAsk"),
									});
							}
							return yield* raven.call(method, input);
						}),
						ctx,
					),
				trust: (input, ctx) => run(raven.call("rpc", { method: "lsp.trust", input }), ctx),
				prepare: (proposal, ctx) => run(prepare(drafts, proposal), ctx),
				send: ({ draft }, ctx) => {
					const { principal } = ctx;
					const conversation = Conversation.of({
						say: ({ text, requestId }) =>
							principal?.kind !== "person"
								? Effect.fail(denial("raven: only a person sends a review"))
								: fromRoam((call) =>
										runtime.value.host.root(async (root) => {
											const session = await root.get(SessionControl, { session: where.session });
											await session.send(
												{
													conversation: where.conversation,
													text,
													author: { kind: "person", person: principal.person, name: principal.name },
													requestId: `raven:${requestId}`,
												},
												root,
											);
										}, call),
									),
					});
					return run(send(drafts, draft).pipe(Effect.provideService(Conversation, conversation)), ctx);
				},
			};
		},
		{ admit: admitReviewer },
	);
}

/** One call of Raven's program, as the server: the worker lets nobody else in. */
const ask = (host: RoamHost<PiRoamPrincipal>, where: Where, method: string, input: unknown) =>
	fromRoam((ctx) => host.root(async (root) => (await root.get(Host, where)).call({ method, input }, root), ctx));

function serveFrame(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, ravenPlugin.id("frame"), (self) => {
		const runtime = self.registry(ServerRuntime);
		/** Raven's page as Raven has it now. */
		const pageOf = async (where: Where, ctx: Context) => {
			const asked = ask(runtime.value.host, where, "frame", {});
			return (await runRoam(Effect.flatMap(asked, answerAs(Page)), ctx)).html;
		};
		self.contribute(Http, {
			csp: { "frame-src": ["'self'"] },
			routes: {
				[routeOf("frame")]: {
					handler: (request, ctx) =>
						reviewed(request, ctx, async (where, call) => ({
							kind: "html",
							body: await pageOf(where, call),
							headers: frameHeaders(request.framer),
						})),
				},
				[routeOf("load")]: {
					handler: (request, ctx) =>
						reviewed(request, ctx, async () => ({
							kind: "html",
							body: LOADER,
							headers: frameHeaders(request.framer),
						})),
				},
				[routeOf("asset")]: {
					handler: (request, ctx) =>
						reviewed(request, ctx, async (where, call) =>
							assetOf(await pageOf(where, call), request.headers.get("accept-encoding")),
						),
				},
			},
		});
	});
}

/**
 * `answer`, for the person the address signs in, who has to be let in on the review as anywhere, to the end of what is
 * sent. The review is held in the request's scope, which ends, and lets go of it, with the last byte or the browser.
 */
async function reviewed(
	request: HttpRequest,
	ctx: Ctx,
	answer: (where: Where, ctx: Context) => Promise<HttpResponse>,
): Promise<HttpResponse> {
	const where = whereOf(request.params);
	if (where === undefined) return { kind: "error", status: 400 };
	const lost = new AbortController();
	try {
		abortWhenLost(await ctx.get(Pane, where), "frame", lost, ctx);
		const response = await answer(where, withAbortSignal(lost.signal, ctx));
		if (lost.signal.aborted) return { kind: "error", status: 403 };
		if (response.kind !== "bytes") return response;
		return {
			...response,
			read: async (...piece) => {
				lost.signal.throwIfAborted();
				return response.read(...piece);
			},
		};
	} catch (error) {
		if (lost.signal.aborted || isChordError(error, "forbidden")) return { kind: "error", status: 403 };
		throw error;
	}
}
