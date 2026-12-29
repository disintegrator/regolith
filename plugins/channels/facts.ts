// The object a session's worker tells its facts to.
import { allow, constant, deny, type FacetHost, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { Keeper } from "./keeper.ts";
import { SessionFacts } from "./own.ts";
import { ChannelStore } from "./store.ts";

export function serveSessionFacts(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SessionFacts,
		({ session }, _principal, _admitted, self) => {
			const store = self.get(ChannelStore, {});
			const keeper = self.get(Keeper, {});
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
