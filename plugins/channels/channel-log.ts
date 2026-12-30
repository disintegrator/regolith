// The server's `ChannelLog`: the store, the person's own mark and the channel's row, for one call to one channel.
import {
	type Ctx,
	isChordError,
	MyMarks,
	type PiRoamPrincipal,
	type Reference,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import * as Effect from "effect/Effect";
import { fromRoam } from "../../shared/roam.ts";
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

/** The caller's log, their marks held from the start: a caller who has gone away can't ask for them any more. */
export const channelLog = Effect.fnUntraced(function* (
	{ workspace, channel, store, row }: ChannelAt,
	ctx: Pick<Ctx<PiRoamPrincipal>, "get" | "principal">,
) {
	// Only a person has marks.
	const marks = ctx.principal?.kind === "person" ? yield* fromRoam(() => ctx.get(MyMarks, {})) : undefined;
	return ChannelLog.of({
		add: ({ parts, pressed: _pressed, request, ...message }) =>
			fromRoam((call) =>
				store.add({ ...message, ...(request === null ? {} : { request }), channel, parts: [...parts] }, call),
			),
		sent: (author, request) =>
			request === null ? Effect.succeed(null) : fromRoam((call) => store.sent({ channel, author, request }, call)),
		seen: (n) =>
			marks === undefined
				? Effect.void
				: fromRoam((call) => marks.set({ workspace, row: channel, mark: ReadUpTo.name, value: n }, call)).pipe(
						Effect.asVoid,
						// They posted from two places at once, and the later message was marked first.
						Effect.catchIf(
							({ cause }) => isBelow(cause),
							() => Effect.void,
						),
					),
		publish: fromRoam((call) => row.publish({ channel }, call)).pipe(Effect.asVoid),
	});
});

/** Whether a rising mark was refused for standing higher already. */
export function isBelow(error: unknown): boolean {
	if (!isChordError(error, "invalid")) return false;
	const { message } = (error.details ?? {}) as { readonly message?: { readonly key?: string } };
	return message?.key === "markBelow";
}
