// The server's `ChannelLog`: the store, the person's own mark and the channel's row, for one call to one channel.
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	isChordError,
	MyMarks,
	type PiRoamPrincipal,
	type Reference,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import { fromRoam, RoamContext } from "../../shared/roam.ts";
import type { ChannelRow } from "./channel-row.ts";
import { type ChannelId, ReadUpTo } from "./contract.ts";
import { ChannelLog } from "./posting.ts";
import type { ChannelStore } from "./store.ts";

/** `channel` as the caller sees it from `workspace`, and the objects that keep it. */
export type ChannelAt = {
	readonly workspace: WorkspaceId;
	readonly channel: ChannelId;
	readonly store: Reference<typeof ChannelStore>;
	readonly row: Reference<typeof ChannelRow>;
};

export function channelLog(
	{ workspace, channel, store, row }: ChannelAt,
	ctx: Pick<Ctx<PiRoamPrincipal>, "get">,
): ChannelLog["Service"] {
	return ChannelLog.of({
		add: ({ parts, ...message }) => fromRoam((call) => store.add({ ...message, channel, parts: [...parts] }, call)),
		seen: (n) =>
			fromRoam(async (call) => {
				const marks = await ctx.get(MyMarks, {});
				await marks.set({ workspace, row: channel, mark: ReadUpTo.name, value: n }, call);
			}).pipe(
				// They posted from two places at once, and the later message was marked first.
				Effect.catchIf(
					({ cause }) => isBelow(cause),
					() => Effect.void,
				),
				afterAll,
			),
		publish: fromRoam((call) => row.publish({ channel }, call)).pipe(Effect.asVoid, afterAll),
	});
}

/** What follows a stored message is done also when the caller has gone away meanwhile. */
const afterAll = <A, E>(effect: Effect.Effect<A, E>) =>
	effect.pipe(Effect.provideService(RoamContext, BACKGROUND_CONTEXT), Effect.uninterruptible);

/** Whether a rising mark was refused for standing higher already. */
export function isBelow(error: unknown): boolean {
	if (!isChordError(error, "invalid")) return false;
	const { message } = (error.details ?? {}) as { readonly message?: { readonly key?: string } };
	return message?.key === "markBelow";
}
