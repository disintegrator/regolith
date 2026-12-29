// The object a session's worker tells its facts to.
import {
	allow,
	constant,
	type Ctx,
	deny,
	type FacetHost,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { fromRoam, refusal, runRoam } from "../../shared/roam.ts";
import { handlesAt } from "./handles.ts";
import { Keeper } from "./keeper.ts";
import { type Offered, resolved, undeclarable } from "./offering.ts";
import { SessionFacts } from "./own.ts";
import { homeOf } from "./places.ts";
import { ChannelStore } from "./store.ts";

export function serveSessionFacts(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SessionFacts,
		({ session }, _principal, _admitted, self) => {
			const store = self.get(ChannelStore, {});
			const keeper = self.get(Keeper, {});
			const things = self.get(Things, {});
			const row = self.liveQuery(store.facts.of, { session }, { first: 1 });
			return {
				followed: self.derive([row], ([{ rows }]) => rows.length > 0),
				facts: self.derive([row], ([{ rows }]) => {
					const [told] = rows;
					return told === undefined || told.told === 0 ? null : told;
				}),
				tell: async (now, ctx) => {
					// Whatever its run stood at: one that failed at once may tell nothing but its end.
					if (await store.tell({ session, incarnation: ctx.incarnation, now }, ctx))
						await keeper.follow({ session }, ctx);
					return null;
				},
				offer: ({ buttons }, ctx) => runRoam(offer(session, buttons, store, things, ctx), ctx),
				declare: (declared, ctx) => runRoam(declare(session, declared, store), ctx),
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

type Store = Reference<typeof ChannelStore>;

// Its agent reads these, no person does.
const noRun = refusal("channels: no channel started this session");

/** Keeps `buttons` for the session's next answer, each handle found by its name where the channel lives. */
const offer = Effect.fnUntraced(function* (
	session: SessionId,
	buttons: readonly Offered[],
	store: Store,
	things: Reference<typeof Things>,
	ctx: Ctx<PiRoamPrincipal>,
) {
	const run = yield* fromRoam((call) => store.runOf({ session }, call));
	if (run === null) return yield* noRun;
	const names = buttons.some(({ handle }) => handle !== undefined);
	const home = names
		? yield* homeOf(things, session, run.channel).pipe(
				Effect.mapError(() =>
					refusal("channels: the channel isn't in reach of your session any more. Leave the handle out."),
				),
			)
		: undefined;
	if (home !== undefined && home === (yield* fromRoam((call) => things.pi({}, call))))
		return yield* refusal("channels: a Global channel's buttons can't start new work. Leave the handle out.");
	const offered = resolved(
		buttons,
		home === undefined ? [] : yield* fromRoam(() => handlesAt(ctx, things, session, home)),
	);
	if (Predicate.isString(offered)) return yield* refusal(`channels: ${offered}`);
	if (!(yield* fromRoam((call) => store.offer({ session, offered }, call)))) return yield* noRun;
	return null;
});

const declare = Effect.fnUntraced(function* (
	session: SessionId,
	declared: { readonly running: string; readonly waitingFor: string },
	store: Store,
) {
	const problem = undeclarable(declared);
	if (problem !== undefined) return yield* refusal(`channels: ${problem}`);
	if (!(yield* fromRoam((call) => store.declare({ session, ...declared }, call)))) return yield* noRun;
	return null;
});
