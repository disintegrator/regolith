import { contribute, defineFacet, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { callerOf, callerKey, Http, People, thingServer } from "@earendil-works/pi-roam/v1/server";
import * as Clock from "effect/Clock";
import type * as Effect from "effect/Effect";
import { BoardKind } from "./contract.ts";
import type { Author } from "./model.ts";
import { strataPlugin } from "./plugin.ts";
import { serveStore, Store } from "./store.ts";

const WASM_CSP: Readonly<Record<string, readonly string[]>> = { "script-src": ["'wasm-unsafe-eval'"] };
function authorOf(principal: PiRoamPrincipal | undefined): Author | null {
	switch (principal?.kind) {
		case "person":
			return { kind: "person", person: principal.person, name: principal.name };
		case "worker":
			return { kind: "agent", session: principal.session };
		default:
			return null;
	}
}
export function server(clock: Effect.Effect<number>) {
	return defineFacet((host) => {
		contribute(host, strataPlugin.id("page-wasm"), (self) => self.contribute(Http, { csp: WASM_CSP }));
		serveStore(host, clock);
		thingServer(host, BoardKind, {
			making: async ({ thing: board, input, by }, ctx) => {
				// The make hook's principal is the server. Only `by` says who supplied the publication.
				const maker = callerOf(by);
				let author: Author | null = null;
				if (input.publication?.marks?.length) {
					if (maker.kind === "agent") author = maker;
					if (maker.kind === "person") {
						const named = await (await ctx.get(People, {})).named({ person: maker.person }, ctx);
						if (named) author = { kind: "person", ...named };
					}
				}
				await (await ctx.get(Store, {})).make({ board, input, author }, ctx);
			},
			deleted: async (board, ctx) => {
				await (await ctx.get(Store, {})).clear({ board }, ctx);
			},
			implement: ({ thing: board, self }) => {
				const store = self.get(Store, {});
				return {
					manifest: () =>
						self.derive([self.liveQuery(store.manifests.one, { board }, { first: 1 })], ([{ rows }]) => rows[0]!),
					poll: (input, ctx) =>
						store.poll({ board, input, actor: callerKey(ctx.principal ?? { kind: "server" }) }, ctx),
					freeze: (input, ctx) => store.freeze({ board, input, author: authorOf(ctx.principal) }, ctx),
					capture: (input, ctx) => store.capture({ board, input }, ctx),
					review: (input, ctx) => store.review({ board, input }, ctx),
					mark: (input, ctx) => store.post({ board, input, author: authorOf(ctx.principal) }, ctx),
					comment: (input, ctx) => store.post({ board, input, author: authorOf(ctx.principal) }, ctx),
					reply: (input, ctx) => store.post({ board, input, author: authorOf(ctx.principal) }, ctx),
					resolve: (input, ctx) => store.resolve({ board, input }, ctx),
					pin: (input, ctx) => store.pin({ board, input }, ctx),
					revise: (input, ctx) => store.revise({ board, input }, ctx),
					rerun: ({ base }, ctx) => store.rerun({ board, base }, ctx),
				};
			},
		});
	});
}
export default server(Clock.currentTimeMillis);
