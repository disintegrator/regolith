// Only a person with Send on the session and Use on this machine may inspect its checkout or see its history.
import {
	type Context,
	type Admission,
	type AdmitSelf,
	allow,
	arr,
	constant,
	defineFacet,
	deny,
	eq,
	json,
	method,
	obj,
	type PiRoamPrincipal,
	SessionId,
	str,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { callerKey, callerOfPrincipal, ServerRuntime, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { placeAccess } from "@earendil-works/pi-roam/v1/server/files";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import * as Effect from "effect/Effect";
import { fromRoam, runRoam } from "../../shared/roam.ts";
import { Bearing, Probe, Pull, type Where } from "./contract.ts";
import { History, merge, read } from "./history.ts";
import { bearingPlugin } from "./plugin.ts";

const key = { session: SessionId, machine: MachineId };
const Rows = bearingPlugin.table("history", {
	version: 1,
	columns: { session: SessionId, machine: str<MachineId>(), pulls: json(arr(Pull), { version: 1 }) },
	key: ["session", "machine"],
});
export const Store = bearingPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		load: method(obj(key), arr(Pull)),
		save: method(obj({ ...key, pulls: arr(Pull) })),
		forget: method(obj({ session: SessionId })),
	},
});

export default defineFacet((host, facet) => {
	host.serve(Store, (_params, self) => {
		const rows = self.table(Rows);
		const things = self.get(Things, {});
		const forget = (session: SessionId, ctx: Context) =>
			self.tx(async (tx) => {
				tx.deleteWhere(rows, (row) => eq(row.session, session));
				return null;
			}, ctx);
		return {
			load: (at, ctx) => self.tx(async (tx) => (await tx.get(rows, at))?.pulls ?? [], ctx),
			save: async ({ pulls, ...at }, ctx) => {
				await self.tx(async (tx) => {
					const previous = await tx.get(rows, at);
					tx.put(rows, { ...at, pulls: merge(previous?.pulls ?? [], pulls) });
				}, ctx);
				// A session removed during inspection may already have run its cleanup before this commit.
				const found = await things.archivedOf({ workspaces: [at.session] }, ctx);
				if (!found.length) await forget(at.session, ctx);
				return null;
			},
			forget: ({ session }, ctx) => forget(session, ctx),
		};
	});
	facet.contribute(SessionRemoved, async (session, ctx) => {
		await (await ctx.get(Store, {})).forget({ session }, ctx);
	});
	host.serve(
		Bearing,
		(where, _principal, _allowed, self) => {
			const runtime = self.registry(ServerRuntime);
			const store = self.get(Store, {});
			const at = { session: where.session, machine: where.machine };
			const history = History.of({
				load: fromRoam((ctx) => store.load(at, ctx)),
				save: (pulls) => fromRoam((ctx) => store.save({ ...at, pulls }, ctx)),
				inspect: (history, force) =>
					fromRoam((ctx) =>
						runtime.value.host.root(
							async (root) => (await root.get(Probe, where)).inspect({ history, force }, root),
							ctx,
						),
					),
			});
			return {
				read: ({ force }, ctx) => runRoam(Effect.provideService(read(force === true), History, history), ctx),
			};
		},
		{ admit },
	);
});

const permitted: Admission<Record<string, never>> = allow({});
const noSend = deny("bearing: send required");
const noUse = deny("bearing: use required");
function admit(
	{ session, machine }: Where,
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	const caller = callerOfPrincipal(principal);
	if (caller.kind !== "person") return constant(deny("bearing: people only"));
	const { answer } = self.get(SessionAccess, { session, callerKey: callerKey(principal) });
	return self.derive([answer, placeAccess({ workspace: session, machine }, caller, self)], ([given, use]) => {
		if (given?.ticks.includes("send") !== true) return noSend;
		return use.kind === "use" ? permitted : noUse;
	});
}
