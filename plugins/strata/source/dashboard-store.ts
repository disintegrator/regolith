// Server-local only. The kind supplies the admitted person's ID, never one from the page.
import { isDeepStrictEqual } from "node:util";
import {
	arr,
	bool,
	contribute,
	eq,
	type FacetHost,
	gt,
	inArray,
	int,
	json,
	lte,
	method,
	nullable,
	obj,
	opt,
	type Tx,
	PersonId,
	type PiRoamPrincipal,
	queries,
	query,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { PersonsRemoved } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { fromRoam, refusal, runRoam } from "../../../shared/roam.ts";
import { valuesOf } from "../../../shared/watching.ts";
import { BoardId, DashboardProposal } from "../contract.ts";
import { Key } from "../model.ts";
import { strataPlugin } from "../plugin.ts";
import {
	DashboardBinding,
	DashboardPresentation,
	DashboardRecipe,
	validPresentation,
	validBinding,
	validRecipe,
} from "./dashboard-recipe.ts";

export const proposalTtl = 7 * 86400000;
const key = { board: BoardId, person: PersonId };
const Saved = strataPlugin.table("dashboard-bindings", {
	version: 1,
	columns: { ...key, session: str<SessionId>(), binding: json(DashboardBinding, { version: 1 }) },
	key: ["board", "person"],
	indexes: { by_person: ["person", "board"], by_session: ["session", "board", "person"] },
});
const Drafts = strataPlugin.table("dashboard-drafts", {
	version: 1,
	columns: { ...key, session: SessionId, due: int(), offer: json(DashboardProposal, { version: 1 }) },
	key: ["board", "person"],
	indexes: { by_due: ["due", "board", "person"] },
});
// A preference references the exact Saved row. Every replacement of that row, even an
// identical re-save, deletes the preference in the same transaction. No old row opts in.
const Visible = strataPlugin.table("dashboard-visible", {
	version: 1,
	columns: { ...key, session: SessionId, home: str(), base: int() },
	key: ["board", "person"],
	indexes: { by_person: ["person", "board"], by_session: ["session", "board", "person"] },
});
// Separate v1 table: old registrations, proposals, worker plans and preferences do not change shape.
// Rows are written and removed in the same transaction as their private parent.
const Presentations = strataPlugin.table("dashboard-presentations", {
	version: 1,
	columns: { ...key, session: SessionId, due: int(), data: json(DashboardPresentation, { version: 1 }) },
	key: ["board", "person"],
	indexes: {
		by_person: ["person", "board"],
		by_session: ["session", "board", "person"],
		by_due: ["due", "board", "person"],
	},
});
const savedDue = Number.MAX_SAFE_INTEGER;
const presentation = opt(DashboardPresentation);
const scope = { ...key, base: int({ min: 1 }), home: Key, binding: DashboardBinding };
export const DashboardStore = strataPlugin.local("dashboard-store", {
	version: 3,
	params: {},
	members: {
		load: method(obj(key), nullable(DashboardBinding)),
		save: method(obj({ ...key, binding: DashboardBinding, presentation })),
		remove: method(obj(key)),
		proposal: method(obj(key), nullable(DashboardProposal)),
		propose: method(obj({ ...key, offer: DashboardProposal, presentation })),
		register: method(obj({ ...scope, id: Key, presentation })),
		presentation: method(
			obj({ ...key, session: SessionId, recipe: DashboardRecipe, proposal: opt(Key) }),
			nullable(DashboardPresentation),
		),
		dismiss: method(obj({ ...key, id: Key })),
		deadlines: queries(obj({ due: int() }), { next: obj({}) }),
		sweep: method(obj({})),
		auto: method(obj(scope), bool()),
		setAuto: method(obj({ ...scope, enabled: bool() })),
		disableAuto: method(obj(key)),
		clear: method(obj({ board: BoardId })),
		forgetSession: method(obj({ session: SessionId })),
		forgetPersons: method(obj({ persons: arr(PersonId) })),
	},
});
const unavailable = () => refusal("Dashboard registration unavailable.").cause;
function live(offer: DashboardProposal, now: number) {
	return offer.expiresAt > now && offer.expiresAt - now <= proposalTtl && validRecipe(offer.recipe);
}
export function serveDashboardStore(
	host: FacetHost<PiRoamPrincipal>,
	clock: Effect.Effect<number> = Clock.currentTimeMillis,
) {
	host.serve(DashboardStore, (_, self) => {
		const rows = self.table(Saved),
			drafts = self.table(Drafts),
			visible = self.table(Visible),
			presentations = self.table(Presentations);
		type Owner = { board: BoardId; person: PersonId };
		function putPresentation(tx: Tx, where: Owner, session: SessionId, due: number, data?: DashboardPresentation) {
			if (data?.views || data?.sourceHints?.length) tx.put(presentations, { ...where, session, due, data });
			else tx.delete(presentations, where);
		}
		async function savePresentation(
			tx: Tx,
			where: Owner,
			binding: DashboardBinding,
			data?: DashboardPresentation,
			offer?: DashboardProposal,
		) {
			// A legacy client cannot implicitly erase metadata, or carry it onto a different recipe or connection.
			if (data === undefined) {
				const previous = await tx.get(presentations, where);
				if (!previous) return;
				const unchanged = offer
					? isDeepStrictEqual(offer.recipe, binding.recipe)
					: isDeepStrictEqual((await tx.get(rows, where))?.binding, binding);
				if (!unchanged || previous.session !== binding.session) throw unavailable();
				data = previous.data;
			}
			if (
				!validPresentation(binding.recipe, data) ||
				data.sourceHints?.some((h) => binding.bindings.find((b) => b.alias === h.alias)?.tool !== h.tool)
			)
				throw unavailable();
			putPresentation(tx, where, binding.session, savedDue, data);
		}

		return {
			load: (where, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, where);
					return row && validBinding(row.binding) ? row.binding : null;
				}, ctx),
			presentation: ({ board, person, session, recipe, proposal }, ctx) =>
				self.tx(async (tx) => {
					const where = { board, person };
					const row = await tx.get(presentations, where);
					if (!row || row.session !== session || !validPresentation(recipe, row.data)) return null;
					if (proposal !== undefined) {
						const offer = (await tx.get(drafts, where))?.offer;
						if (
							!offer ||
							offer.id !== proposal ||
							offer.session !== session ||
							row.due !== offer.expiresAt ||
							!live(offer, await runRoam(clock, ctx)) ||
							!isDeepStrictEqual(offer.recipe, recipe)
						)
							return null;
					} else {
						const binding = (await tx.get(rows, where))?.binding;
						if (
							!binding ||
							row.due !== savedDue ||
							binding.session !== session ||
							!isDeepStrictEqual(binding.recipe, recipe)
						)
							return null;
					}
					return row.data;
				}, ctx),
			save: ({ board, person, binding, presentation }, ctx) =>
				self.tx(async (tx) => {
					if (!validBinding(binding)) throw unavailable();
					await savePresentation(tx, { board, person }, binding, presentation);
					tx.delete(drafts, { board, person });
					tx.delete(visible, { board, person });
					tx.put(rows, { board, person, session: binding.session, binding });
					return null;
				}, ctx),
			remove: (where, ctx) =>
				self.tx(async (tx) => {
					tx.delete(drafts, where);
					tx.delete(visible, where);
					tx.delete(rows, where);
					tx.delete(presentations, where);
					return null;
				}, ctx),
			proposal: (where, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(drafts, where);
					if (!row) return null;
					if (live(row.offer, await runRoam(clock, ctx))) return row.offer;
					tx.delete(presentations, where);
					tx.delete(drafts, where);
					return null;
				}, ctx),
			propose: ({ board, person, offer, presentation }, ctx) =>
				self.tx(async (tx) => {
					// No receipt or disclosure of an existing registration, draft, or exhausted quota.
					if (board !== offer.board || (await tx.get(rows, { board, person }))) return null;
					const now = await runRoam(clock, ctx);
					if (!live(offer, now) || (presentation !== undefined && !validPresentation(offer.recipe, presentation)))
						return null;
					const active = (
						await tx.page(
							drafts,
							query(Drafts).where((r) => gt(r.due, now)),
							128,
						)
					).items;
					const previous = active.find((r) => r.board === board && r.person === person);
					if (
						previous
							? previous.session !== offer.session
							: active.length >= 128 || active.filter((r) => r.session === offer.session).length >= 16
					)
						return null;
					putPresentation(tx, { board, person }, offer.session, offer.expiresAt, presentation);
					tx.put(drafts, { board, person, session: offer.session, due: offer.expiresAt, offer });
					return null;
				}, ctx),
			register: ({ board, person, id, base, home, binding, presentation }, ctx) =>
				self.tx(async (tx) => {
					const where = { board, person };
					const offer = (await tx.get(drafts, where))?.offer;
					if (
						!offer ||
						offer.id !== id ||
						offer.board !== board ||
						offer.session !== binding.session ||
						offer.base !== base ||
						offer.home !== home ||
						!validBinding(binding) ||
						(await tx.get(rows, where)) ||
						!live(offer, await runRoam(clock, ctx))
					)
						throw unavailable();
					await savePresentation(tx, where, binding, presentation, offer);
					// The recipient may edit the proposal before approving it. Only the explicitly reviewed binding is saved.
					tx.delete(drafts, where);
					tx.delete(visible, where);
					tx.put(rows, { ...where, session: binding.session, binding });
					return null;
				}, ctx),
			dismiss: ({ board, person, id }, ctx) =>
				self.tx(async (tx) => {
					const where = { board, person };
					if ((await tx.get(drafts, where))?.offer.id === id) {
						tx.delete(drafts, where);
						tx.delete(presentations, where);
					}
					return null;
				}, ctx),
			deadlines: self.queries(
				drafts,
				{ map: ({ due }) => ({ due }), reads: ["due"] },
				{ next: (_args: Record<string, never>) => query(Drafts).orderBy((r) => r.due, "asc") },
			),
			sweep: (_, ctx) =>
				self.tx(async (tx) => {
					const now = await runRoam(clock, ctx);
					tx.deleteWhere(drafts, (r) => lte(r.due, now));
					tx.deleteWhere(presentations, (r) => lte(r.due, now));
					return null;
				}, ctx),
			auto: ({ board, person, base, home, binding }, ctx) =>
				self.tx(async (tx) => {
					const where = { board, person };
					const pref = await tx.get(visible, where);
					return (
						!!pref &&
						pref.base === base &&
						pref.home === home &&
						pref.session === binding.session &&
						binding.recipe.refresh !== 0 &&
						validBinding(binding) &&
						isDeepStrictEqual((await tx.get(rows, where))?.binding, binding)
					);
				}, ctx),
			setAuto: ({ board, person, base, home, binding, enabled }, ctx) =>
				self.tx(async (tx) => {
					const where = { board, person };
					if (!isDeepStrictEqual((await tx.get(rows, where))?.binding, binding)) throw unavailable();
					if (enabled) {
						if (binding.recipe.refresh === 0 || !validBinding(binding)) throw unavailable();
						tx.put(visible, { ...where, session: binding.session, base, home });
					} else tx.delete(visible, where);
					return null;
				}, ctx),
			disableAuto: (where, ctx) =>
				self.tx(async (tx) => {
					tx.delete(visible, where);
					return null;
				}, ctx),
			clear: ({ board }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(rows, (r) => eq(r.board, board));
					tx.deleteWhere(drafts, (r) => eq(r.board, board));
					tx.deleteWhere(presentations, (r) => eq(r.board, board));
					tx.deleteWhere(visible, (r) => eq(r.board, board));
					return null;
				}, ctx),
			forgetSession: ({ session }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(rows, (r) => eq(r.session, session));
					tx.deleteWhere(drafts, (r) => eq(r.session, session));
					tx.deleteWhere(presentations, (r) => eq(r.session, session));
					tx.deleteWhere(visible, (r) => eq(r.session, session));
					return null;
				}, ctx),
			forgetPersons: ({ persons }, ctx) =>
				self.tx(async (tx) => {
					if (persons.length) {
						tx.deleteWhere(rows, (r) => inArray(r.person, persons));
						tx.deleteWhere(drafts, (r) => inArray(r.person, persons));
						tx.deleteWhere(presentations, (r) => inArray(r.person, persons));
						tx.deleteWhere(visible, (r) => inArray(r.person, persons));
					}
					return null;
				}, ctx),
		};
	});
	contribute(host, strataPlugin.id("forget-dashboards"), (self) => {
		const store = self.get(DashboardStore, {});
		self.contribute(SessionRemoved, async (session, ctx) => {
			await store.forgetSession({ session }, ctx);
		});
		self.contribute(PersonsRemoved, async (persons, ctx) => {
			await store.forgetPersons({ persons: [...persons] }, ctx);
		});
		// A single cancellable alarm for every addressed draft, including unopened boards after restart.
		const next = self.liveQuery(store.deadlines.next, {}, { first: 1 });
		self.onLive((ctx) =>
			runRoam(
				valuesOf(next).pipe(
					Stream.switchMap(({ rows }) => {
						const first = rows[0];
						if (!first) return Stream.empty;
						return Stream.fromEffect(
							Effect.gen(function* () {
								let delay = first.due - (yield* clock);
								while (delay > 0) {
									yield* Effect.sleep(Math.min(delay, proposalTtl));
									delay = first.due - (yield* clock);
								}
								yield* fromRoam((call) => store.sweep({}, call));
							}),
						);
					}),
					Stream.runDrain,
				),
				ctx,
			),
		);
	});
}
