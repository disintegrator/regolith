// Server-local only. The kind supplies the admitted person's ID, never one from the page.
import {
	arr,
	contribute,
	eq,
	type FacetHost,
	inArray,
	json,
	method,
	nullable,
	obj,
	PersonId,
	type PiRoamPrincipal,
	SessionId,
	str,
} from "@earendil-works/pi-roam/v1";
import { PersonsRemoved } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import * as Effect from "effect/Effect";
import { refusal, runRoam } from "../../../shared/roam.ts";
import { BoardId } from "../contract.ts";
import { strataPlugin } from "../plugin.ts";
import { DashboardBinding, validBinding } from "./dashboard-recipe.ts";

const key = { board: BoardId, person: PersonId };
const Saved = strataPlugin.table("dashboard-bindings", {
	version: 1,
	columns: { ...key, session: str<SessionId>(), binding: json(DashboardBinding, { version: 1 }) },
	key: ["board", "person"],
	indexes: { by_person: ["person", "board"], by_session: ["session", "board", "person"] },
});
export const DashboardStore = strataPlugin.local("dashboard-store", {
	version: 1,
	params: {},
	members: {
		load: method(obj(key), nullable(DashboardBinding)),
		save: method(obj({ ...key, binding: DashboardBinding })),
		remove: method(obj(key)),
		clear: method(obj({ board: BoardId })),
		forgetSession: method(obj({ session: SessionId })),
		forgetPersons: method(obj({ persons: arr(PersonId) })),
	},
});

export function serveDashboardStore(host: FacetHost<PiRoamPrincipal>) {
	host.serve(DashboardStore, (_, self) => {
		const rows = self.table(Saved);
		return {
			load: (where, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(rows, where);
					return row && validBinding(row.binding) ? row.binding : null;
				}, ctx),
			save: ({ board, person, binding }, ctx) =>
				self.tx(async (tx) => {
					if (!validBinding(binding)) return runRoam(Effect.fail(refusal("Invalid dashboard binding.")), ctx);
					tx.put(rows, { board, person, session: binding.session, binding });
					return null;
				}, ctx),
			remove: (where, ctx) =>
				self.tx(async (tx) => {
					tx.delete(rows, where);
					return null;
				}, ctx),
			clear: ({ board }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(rows, (r) => eq(r.board, board));
					return null;
				}, ctx),
			forgetSession: ({ session }, ctx) =>
				self.tx(async (tx) => {
					tx.deleteWhere(rows, (r) => eq(r.session, session));
					return null;
				}, ctx),
			forgetPersons: ({ persons }, ctx) =>
				self.tx(async (tx) => {
					if (persons.length) tx.deleteWhere(rows, (r) => inArray(r.person, persons));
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
	});
}
