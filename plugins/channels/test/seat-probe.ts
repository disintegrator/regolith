// A test's own on a session's worker: a branch of its conversation, as a switch of the session's tree makes one. The copy of
// the plugin that tests load serves it (`teams.ts`), the product doesn't.
import {
	allow,
	constant,
	deny,
	type FacetHost,
	method,
	obj,
	type PiRoamPrincipal,
	Session,
	SessionId,
	str,
	until,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { channelsPlugin } from "../plugin.ts";

export const SeatProbe = channelsPlugin.remote("seat-probe", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: { fork: method(obj({}), str()) },
});

export function serveProbe(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		SeatProbe,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			return {
				fork: async (_args, ctx) => {
					const { durable } = (await until(harness, (now) => now !== undefined, ctx))!;
					const root = await durable.root(ctx);
					const [last] = (await root.entries({}, 1, undefined, ctx)).items;
					return conversationKey((await root.fork(last!.id, { ownership: { kind: "ownerless" } }, ctx)).id);
				},
			};
		},
		{ admit: (_params, principal) => constant(principal.kind === "server" ? allow({}) : deny("tests only")) },
	);
}
