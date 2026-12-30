// A seat's desk: what its worker's tools ask of the server. Who calls is the link's word, what it may the record's and
// Pi's as of now. An agent reads the refusals, so their words are for it.
import {
	allow,
	BACKGROUND_CONTEXT,
	constant,
	type Ctx,
	deny,
	type FacetHost,
	isChordError,
	type PiRoamPrincipal,
	reportError,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import * as Effect from "effect/Effect";
import { denial, fromRoam, type RoamError, runRoam } from "../../shared/roam.ts";
import { refusalText } from "./seat-guide.ts";
import { actOnTeam, ChannelStore } from "./store.ts";
import { TeamKeeper } from "./team-keeper.ts";
import { awayFrom, lostFor, Sight, sight } from "./team-looking.ts";
import { type Proof, type Role, SeatDesk } from "./team-own.ts";
import type { ActArgs, TeamActs } from "./team-rows.ts";
import type { Brief, SeatActs, Team } from "./team-rules.ts";

const refused = (why: string) => denial(`channels: ${why}: ${refusalText(why)}`);

export function serveSeatDesk(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SeatDesk,
		({ session }, _principal, _admitted, self) => {
			const store = self.get(ChannelStore, {});
			const things = self.get(Things, {});
			const runtime = self.registry(ServerRuntime);
			const keeper = self.get(TeamKeeper, {});
			const row = self.liveQuery(store.seatOf.of, { session }, { first: 1 });
			const run = <A>(effect: Effect.Effect<A, RoamError, Sight>, ctx: Ctx<PiRoamPrincipal>) =>
				runRoam(Effect.provideService(effect, Sight, sight(runtime.value.host, things)), ctx);
			const thread = Effect.gen(function* () {
				const { items } = yield* fromRoam((call) => store.seatOf.of.page({ session }, 1, call));
				const [its] = items;
				return its === undefined ? yield* refused("not-a-seat") : { channel: its.channel, root: its.root };
			});
			const team = Effect.gen(function* () {
				const its = yield* thread;
				const found = (yield* fromRoam((call) => store.team(its, call))) as Team | null;
				return found ?? (yield* refused("not-a-seat"));
			});
			const act = <A extends keyof TeamActs>(name: A, args: ActArgs<A>) =>
				Effect.flatMap(thread, (its) => fromRoam((call) => actOnTeam(store, its, name, args, call)));
			/** Does `name` as this seat: what only a look can tell first, then all the rest in the store's transaction. */
			const does = Effect.fnUntraced(function* <A extends keyof SeatActs>(name: A, proof: Proof, args: SeatActs[A]) {
				const boot = yield* fromRoam((call) => keeper.boot({}, call));
				const now = yield* team;
				const away = yield* awayFrom(now);
				const world = {
					boot,
					main: yield* (yield* Sight).main(session),
					lost: yield* lostFor(now, session, away),
					away,
				};
				const done = yield* act("bySeat", [session, proof, world, name, args]);
				if (done === null) return yield* refused("not-a-seat");
				return "refused" in done ? yield* refused(String(done.refused)) : done;
			});
			const claim = Effect.fnUntraced(function* (proof: Proof) {
				const brief = (yield* does("claim", proof, null)) as Brief;
				// Once more, right before its words leave: also for a brief that was given before.
				const now = yield* team;
				const lost = yield* lostFor(now, session, yield* awayFrom(now));
				if (lost.length > 0) {
					yield* act("takenBack", [brief, lost]);
					return yield* refused("right-lost");
				}
				const { input: _input, ...given } = brief;
				return given;
			});
			return {
				seat: self.derive([row], ([{ rows }]) => {
					const [its] = rows;
					if (its?.setup !== "ready") return null;
					const { role, heardUpTo, retired, readyOn } = its;
					// Written by the rules alone.
					return { role: role as Role, heardUpTo, retired, readyOn };
				}),
				claim: (proof, ctx) => run(claim(proof), ctx) as Promise<never>,
				submit: ({ proof, ...its }, ctx) => run(does("submit", proof, its), ctx) as Promise<never>,
				block: ({ proof, ...its }, ctx) => run(does("block", proof, its), ctx) as Promise<never>,
				assign: ({ proof, steps, next }, ctx) => {
					const named = ({ member, ...step }: (typeof steps)[number]) => ({ ...step, seat: member });
					const its = { steps: steps.map(named), next: next === null ? null : named(next) };
					return run(does("assign", proof, its), ctx) as Promise<never>;
				},
				tell: (seen, ctx) =>
					run(
						Effect.gen(function* () {
							const boot = yield* fromRoam((call) => keeper.boot({}, call));
							yield* act("told", [session, seen, boot]);
							return null;
						}),
						ctx,
					),
				here: async (ctx) => {
					const { abortSignal, incarnation } = ctx;
					if (abortSignal === undefined) return null;
					await new Promise<void>((resolve) => {
						if (abortSignal.aborted) return resolve();
						abortSignal.addEventListener("abort", () => resolve(), { once: true });
					});
					// Nobody waits for the answer.
					await keeper.gone({ session, worker: incarnation }, BACKGROUND_CONTEXT).catch((error: unknown) => {
						// The server ends with it.
						if (!isChordError(error, "released"))
							reportError(`channels: the end of ${session}'s worker`, error, ctx);
					});
					return null;
				},
				installed: (ctx) => run(Effect.as(act("installed", [session, ctx.incarnation]), null), ctx),
			};
		},
		{
			admit: ({ session }, principal) =>
				constant(
					principal.kind === "server" || (principal.kind === "worker" && principal.session === session)
						? allow({})
						: deny("channels: a session's own worker only"),
				),
		},
	);
}
