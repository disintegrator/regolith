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
import { RAVEN_SWITCHES, RavenTools } from "./contract.ts";
import { FRAME_ROUTE, frameHeaders, framePath, whereOf } from "./frame.ts";
import { messages } from "./messages.ts";
import { Host, Pane, type Where } from "./own.ts";
import { ravenPlugin } from "./plugin.ts";
import { answerAs, Conversation, type Drafts, prepare, Raven, send } from "./sending.ts";

const Switches = ravenPlugin.thingValue(RavenTools, "switches", switchesValue(RAVEN_SWITCHES));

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
				frame: (_args, ctx) =>
					run(
						Effect.gen(function* () {
							const { principal } = ctx;
							if (principal?.kind !== "person" || principal.signIn === undefined)
								return yield* denial("raven: a review needs a sign-in", {
									message: messages.message("noSignIn"),
								});
							const { signIn } = principal;
							// Raven that doesn't start says why here; in the frame there would be only an empty page.
							yield* raven.call("hello", {});
							return yield* fromRoam(async (call) =>
								(await ctx.get(SignIns, {})).urlToken({ signIn, path: framePath(where) }, call),
							);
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
		self.contribute(Http, {
			csp: { "frame-src": ["'self'"] },
			routes: { [FRAME_ROUTE]: { handler: (request, ctx) => framed(runtime.value.host, request, ctx) } },
		});
	});
}

/** Raven's page, for the person the address signs in, who has to be let in on the review as anywhere. */
async function framed(host: RoamHost<PiRoamPrincipal>, request: HttpRequest, ctx: Ctx): Promise<HttpResponse> {
	const where = whereOf(request.params);
	if (where === undefined) return { kind: "error", status: 400 };
	const lost = new AbortController();
	try {
		const pane = await ctx.get(Pane, where);
		try {
			abortWhenLost(pane, "frame", lost, ctx);
			const page = Effect.flatMap(ask(host, where, "frame", {}), answerAs(Page));
			const { html } = await runRoam(page, withAbortSignal(lost.signal, ctx));
			if (lost.signal.aborted) return { kind: "error", status: 403 };
			return { kind: "html", body: html, headers: frameHeaders(request.framer) };
		} finally {
			pane.release();
		}
	} catch (error) {
		if (lost.signal.aborted || isChordError(error, "forbidden")) return { kind: "error", status: 403 };
		throw error;
	} finally {
		lost.abort();
	}
}
