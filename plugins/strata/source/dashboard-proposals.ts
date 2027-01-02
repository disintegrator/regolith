// One private addressed draft. Never a registration, an approval or a shared board change.
import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT, epochOf, type PersonId, type Reference, type SessionId } from "@earendil-works/pi-roam/v1";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { RoamContext, fromRoam, type RoamError } from "../../../shared/roam.ts";
import type { BoardId, DashboardProposal } from "../contract.ts";
import { type DashboardPresentation } from "./dashboard-recipe.ts";
import { exportDashboard } from "./dashboard-import.ts";
import { unavailable } from "./dashboard-mailbox.ts";
import { type DashboardStore, proposalTtl } from "./dashboard-store.ts";

type Store = Pick<Reference<typeof DashboardStore>, "proposal" | "propose" | "dismiss">;
export class ProposalAccess extends Context.Service<
	ProposalAccess,
	{
		board: BoardId;
		person: PersonId;
		session: SessionId;
		store: Store;
		// A confirmed denial is distinct from a temporary failure to check rights.
		sender: Effect.Effect<{ home: string; revision: number } | null, RoamError>;
		eligible: Effect.Effect<boolean, RoamError>;
	}
>()("regolith.strata/ProposalAccess") {}

const lookup = (store: Store, board: BoardId, person: PersonId) =>
	fromRoam((call) => store.proposal({ board, person }, call));

const authorized = Effect.fnUntraced(function* (offer: DashboardProposal) {
	const { eligible, sender } = yield* ProposalAccess;
	if (!(yield* eligible)) return false;
	const current = yield* sender;
	return current?.home === offer.home && current.revision === offer.base;
});

export function serveProposals(clock: Effect.Effect<number>) {
	const editing = new Set<string>();
	const keyOf = (board: BoardId, person: string) => JSON.stringify([board, person]);
	// Same lock as registration. A draft cannot race an ordinary save, remove, or another tab accepting it.
	function exclusive<A, R>(board: BoardId, person: string, action: Effect.Effect<A, RoamError, R>) {
		const key = keyOf(board, person);
		return Effect.acquireUseRelease(
			Effect.suspend(() => (editing.has(key) ? Effect.fail(unavailable()) : Effect.succeed(editing.add(key)))),
			() => action,
			() => Effect.sync(() => editing.delete(key)),
		);
	}
	const propose = Effect.fnUntraced(function* ({
		base,
		recipe,
		presentation,
	}: Pick<DashboardProposal, "base" | "recipe"> & { presentation?: DashboardPresentation }) {
		const { board, session, person, store, sender, eligible } = yield* ProposalAccess;
		yield* Effect.try({ try: () => exportDashboard(recipe, "en", presentation), catch: unavailable });

		const initial = yield* sender;
		if (!initial || base !== initial.revision) return yield* unavailable();
		const { home } = initial;
		// A submission has no receipt: do not tell a worker about membership, existing drafts or saved bindings.
		if (!person || person.length > 128) return null;
		yield* exclusive(
			board,
			person,
			Effect.gen(function* () {
				if (!(yield* eligible)) return;
				const latest = yield* sender;
				if (latest?.home !== home || latest.revision !== base) return;
				const offer = {
					board,
					session,
					id: randomUUID(),
					base,
					home,
					recipe: structuredClone(recipe),
					expiresAt: epochOf((yield* clock) + proposalTtl),
				};
				// Finish the recheck even if the worker leaves during commit. A concurrent deletion
				// may have run its cleanup hook before the row became visible.
				yield* Effect.gen(function* () {
					yield* fromRoam((call) =>
						store.propose(
							{ board, person, offer, ...(presentation === undefined ? {} : { presentation }) },
							call,
						),
					);
					if (!(yield* authorized(offer)))
						yield* fromRoam((call) => store.dismiss({ board, person, id: offer.id }, call));
				}).pipe(Effect.provideService(RoamContext, BACKGROUND_CONTEXT), Effect.uninterruptible);
			}),
		).pipe(Effect.ignore);
		return null;
	}, Effect.mapError(unavailable));
	const matches = Effect.fnUntraced(function* (
		store: Store,
		board: BoardId,
		person: PersonId,
		session: SessionId,
		base: number,
		home: string,
		now: number,
		id: string,
	) {
		const item = yield* lookup(store, board, person);
		return (
			!!item &&
			item.board === board &&
			item.session === session &&
			item.id === id &&
			item.home === home &&
			item.base === base &&
			now < item.expiresAt
		);
	});
	const dismiss = Effect.fnUntraced(function* (id: string) {
		const { board, person, session, store } = yield* ProposalAccess;
		return yield* exclusive(
			board,
			person,
			Effect.gen(function* () {
				const item = yield* lookup(store, board, person);
				if (item?.session === session && item.id === id)
					yield* fromRoam((call) => store.dismiss({ board, person, id }, call));
				return null;
			}),
		);
	}, Effect.mapError(unavailable));
	const readStrict = Effect.gen(function* () {
		const { board, person, session, store } = yield* ProposalAccess;
		const busy = () => editing.has(keyOf(board, person));
		if (busy()) return yield* unavailable();
		const item = yield* lookup(store, board, person);
		if (busy()) return yield* unavailable();
		if (!item || item.session !== session) return null;
		// Timeouts and store failures hide the draft for this read, never delete it.
		if (!(yield* authorized(item))) return yield* dismiss(item.id);
		if (!(yield* matches(store, board, person, session, item.base, item.home, yield* clock, item.id)))
			return yield* unavailable();
		if (busy()) return yield* unavailable();
		return item;
	});
	const read = readStrict.pipe(Effect.orElseSucceed(() => null));
	// A home or session hold can learn only the route. The caller rechecks both sets of rights via read.
	const candidate = Effect.fnUntraced(function* (store: Store, board: BoardId, person: PersonId, workspace: string) {
		const item = yield* lookup(store, board, person);
		if (!item || item.board !== board || (item.home !== workspace && item.session !== workspace)) return null;
		return (yield* clock) < item.expiresAt ? item.session : null;
	});
	return { exclusive, propose, read, readStrict, dismiss, matches, candidate };
}
