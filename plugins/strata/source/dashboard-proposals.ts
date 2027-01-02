// One addressed draft, never a shared board change. Only the recipient can see the opaque id.
import { randomUUID } from "node:crypto";
import {
	contribute,
	epochOf,
	type FacetHost,
	type PersonId,
	type PiRoamPrincipal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { PersonsRemoved } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { RoamError } from "../../../shared/roam.ts";
import type { BoardId, DashboardProposal } from "../contract.ts";
import { strataPlugin } from "../plugin.ts";
import { exportDashboard } from "./dashboard-import.ts";
import { unavailable } from "./dashboard-mailbox.ts";

const ttl = 3600000;
interface Address {
	board: BoardId;
	person: PersonId;
	session: SessionId;
}
export class ProposalAccess extends Context.Service<
	ProposalAccess,
	Address & {
		sender: Effect.Effect<{ home: string; revision: number }, RoamError>;
		eligible: Effect.Effect<boolean, RoamError>;
	}
>()("regolith.strata/ProposalAccess") {}
interface Pending extends Address {
	offer: DashboardProposal;
	timer: NodeJS.Timeout;
	deadline: number;
}
export function serveProposals(host: FacetHost<PiRoamPrincipal>, clock: Effect.Effect<number>) {
	const pending = new Set<Pending>();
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
	function drop(item: Pending) {
		clearTimeout(item.timer);
		pending.delete(item);
	}
	function clear(board: BoardId, person?: string) {
		for (const item of pending)
			if (item.board === board && (person === undefined || item.person === person)) drop(item);
	}
	contribute(host, strataPlugin.id("forget-proposals"), (self) => {
		self.contribute(SessionRemoved, async (session) => {
			for (const item of pending) if (item.session === session) drop(item);
		});
		self.contribute(PersonsRemoved, async (persons) => {
			for (const item of pending) if (persons.includes(item.person)) drop(item);
		});
	});
	function find(board: BoardId, person: string, session: SessionId) {
		for (const item of pending)
			if (item.board === board && item.person === person && item.session === session) return item;
	}
	function put({ board, person, session }: Address, offer: DashboardProposal) {
		const previous = find(board, person, session);
		if (previous) drop(previous);
		if (pending.size >= 128 || Array.from(pending).filter((p) => p.session === session).length >= 16) return;
		const item: Pending = {
			board,
			person,
			session,
			offer,
			deadline: performance.now() + ttl,
			timer: setTimeout(() => drop(item), ttl).unref(),
		};
		pending.add(item);
	}
	const propose = Effect.fnUntraced(function* ({ base, recipe }: Pick<DashboardProposal, "base" | "recipe">) {
		const address = yield* ProposalAccess;
		const { board, session, person } = address;
		yield* Effect.try({ try: () => exportDashboard(recipe), catch: unavailable });
		const { home, revision } = yield* address.sender;
		if (base !== revision) return yield* unavailable();
		// A submission has no receipt: do not tell a worker about membership, existing drafts or saved bindings.
		if (!person || person.length > 128) return null;
		yield* exclusive(
			board,
			person,
			Effect.gen(function* () {
				if (!(yield* address.eligible)) return;
				const latest = yield* address.sender;
				const now = yield* clock;
				if (latest.home === home && latest.revision === base)
					put(address, {
						board,
						session,
						id: randomUUID(),
						base,
						home,
						recipe: structuredClone(recipe),
						expiresAt: epochOf(now + ttl),
					});
			}),
		).pipe(Effect.ignore);
		return null;
	}, Effect.mapError(unavailable));
	function matches(
		board: BoardId,
		person: string,
		session: SessionId,
		base: number,
		home: string,
		now: number,
		id: string,
	) {
		const item = find(board, person, session);
		return (
			!!item &&
			item.offer.id === id &&
			item.offer.home === home &&
			item.offer.base === base &&
			now < item.offer.expiresAt &&
			performance.now() < item.deadline
		);
	}
	const read = Effect.gen(function* () {
		const { board, person, session, sender, eligible } = yield* ProposalAccess;
		const item = find(board, person, session);
		// A polling tab must not observe the intermediate saved row and revoke the offer
		// while the registering tab still needs it for its post-commit check.
		const busy = () => editing.has(keyOf(board, person));
		if (!item || busy()) return null;
		return yield* Effect.gen(function* () {
			if (!(yield* eligible)) return yield* unavailable();
			const { home, revision } = yield* sender;
			if (!matches(board, person, session, revision, home, yield* clock, item.offer.id)) return yield* unavailable();
			return busy() ? null : structuredClone(item.offer);
		}).pipe(
			Effect.tapError(() =>
				Effect.sync(() => {
					if (!busy()) drop(item);
				}),
			),
			Effect.orElseSucceed(() => null),
		);
	});
	const dismiss = Effect.fnUntraced(function* (id: string) {
		const { board, person, session } = yield* ProposalAccess;
		const item = find(board, person, session);
		if (item?.offer.id === id) drop(item);
		return null;
	});
	// A home hold can learn only which session to open. The caller rechecks both sets of rights.
	function candidate(board: BoardId, person: PersonId, home: string) {
		return Array.from(pending).findLast((p) => p.board === board && p.person === person && p.offer.home === home)
			?.session;
	}
	return { exclusive, propose, read, dismiss, clear, matches, candidate };
}
