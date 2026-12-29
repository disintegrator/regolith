// What a conversation gives VS Code to open: the folder it works in, and the file the page shows beside it. Each on its
// own machine: the Files pane browses any.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, Location } from "@earendil-works/pi-roam/v1/harness";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useMemo } from "react";
import { type Place, usePlace } from "./desk.ts";
import { type ShownBeside, shownBeside, type ShownFile } from "./shown.ts";

export type Work = {
	/** Where the conversation works: `null` nowhere, `undefined` while that loads or can't be read. */
	readonly location: Location | null | undefined;
	/** Its machine, once it is decided on. */
	readonly place: Place | undefined;
	readonly shown: ShownBeside;
	/** The file shown, with its machine, once that is decided on. */
	readonly file: (ShownFile & { readonly place: Place }) | undefined;
};

export function useWork(session: SessionId, conversation: ConversationKey | undefined): Work {
	const where = useConversationLocation(session, conversation);
	const location = where.kind === "ready" ? where.chosen : undefined;
	const route = useRoute();
	const shown = useMemo(() => shownBeside(session, route), [session, route]);
	const place = usePlace(session, location?.machine);
	const filePlace = usePlace(session, shown.file?.machine);
	return useMemo(
		() => ({
			location,
			place,
			shown,
			file: shown.file === undefined || filePlace === undefined ? undefined : { ...shown.file, place: filePlace },
		}),
		[location, place, shown, filePlace],
	);
}
