// A link into a channel at one of its messages, from a session: its transcript, or the thread beside it.
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { useLinks } from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";
import type { ChannelId } from "./contract.ts";
import { type Spot, spotRoute } from "./spot-route.ts";

export function ChannelLink({
	workspace,
	channel,
	spot,
	className,
	children,
}: {
	/** Where it is opened. */
	readonly workspace: WorkspaceId;
	readonly channel: ChannelId;
	readonly spot: NonNullable<Spot>;
	readonly className?: string | undefined;
	readonly children: ReactNode;
}) {
	const links = useLinks();
	const href = links.href(
		{ kind: "thing", workspace, thing: channel },
		{ kind: "app", app: CodingApp, piece: spotRoute.format(spot) },
	);
	return (
		<a className={className} data-to-channel={spot.root} href={href}>
			{children}
		</a>
	);
}
