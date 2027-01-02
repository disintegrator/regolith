// Only an existing worker holds the mailbox. A nonce names one cycle, never the reusable grant.
import {
	arr,
	bool,
	EpochMs,
	evolve,
	int,
	method,
	nullable,
	obj,
	oneOf,
	Server,
	SessionId,
	type Static,
} from "@earendil-works/pi-roam/v1";
import { DashboardPanels, DashboardPlan, DashboardTool, Receipt } from "../contract.ts";
import { Interval, Key } from "../model.ts";
import { strataPlugin } from "../plugin.ts";
import { dashboardLimits } from "./dashboard-recipe.ts";

const Report = obj({ id: Key, generation: Key, tools: arr(DashboardTool, { max: 128 }) });
export type DashboardReport = Static<typeof Report>;
export const DashboardChannelV1 = strataPlugin.remote("dashboard-channel", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { missing: bool(), pending: nullable(Key) },
	methods: {
		report: method(obj({ sources: arr(Report, { max: 16 }) })),
		claim: method(Receipt, obj({ plan: DashboardPlan, window: Interval })),
		validate: method(obj({ id: Key, index: int({ min: 0, max: dashboardLimits.panels - 1 }) }), bool()),
		finish: method(obj({ id: Key, values: nullable(DashboardPanels) })),
		fail: method(obj({ id: Key, reason: oneOf("tool", "reply", "empty") })),
	},
});

// Old workers understand only rolling reads. Do not change their claim response in place.
export const DashboardChannel = evolve(DashboardChannelV1, (e) =>
	e.addMethod("claimCycle", Receipt, obj({ plan: DashboardPlan, window: Interval, historicalTo: nullable(EpochMs) })),
);
