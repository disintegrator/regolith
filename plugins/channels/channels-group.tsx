// The sidebar's Channels group: every channel the reader can list, by name, each with a dot while it has messages they
// haven't seen. Pi Roam refuses a list of all of Global to anyone without a role there, so there is a list for each of
// the reader's topmost places, and what comes down to those from above, which has no dot: such a list says nothing of
// what was read. The group stays mounted as long as the sidebar does, and keeps what the page knows of unread channels.
import { IconButton, SideNavigation } from "@earendil-works/elanor-react";
import {
	bool,
	compareNames,
	type Context,
	type RolePlaceRow,
	SelectionList,
	type SelectionRow,
	type ThingId,
	type ThingListRow,
	ThingsList,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	AddThing,
	ChevronRightIcon,
	ErrorLine,
	ExpandMoreIcon,
	ForumIcon,
	InboxIcon,
	Menu,
	plugin,
	useAction,
	useHeldEach,
	useMessages,
	useNames,
	usePageSlot,
	useRolePlaces,
} from "@earendil-works/pi-roam/v1/web";
import { type RailModel, type RailRow, RailRowView } from "@earendil-works/pi-roam/v1/web/coding";
import { SessionMark } from "@earendil-works/pi-roam/v1/web/sessions";
import { memo, useEffect, useId, useMemo, useState } from "react";
import styles from "./channel.module.css";
import { ChannelKind, ChannelsBelow } from "./contract.ts";
import { writingPlace } from "./home.ts";
import { messages } from "./messages.ts";
import { channelsPlugin } from "./plugin.ts";
import { type Reading, isUnread, noteReadings, readingOf, useReading } from "./unread.ts";

const LIST = ["list"] as const;
const CONTAINERS = { containers: true } as const;
const MAKES = { containers: true, makes: ChannelKind } as const;

const NO_PLACES: readonly RolePlaceRow[] = [];

/** Whether the group is folded, per person on this device. */
const Folded = plugin(channelsPlugin.name).pageSlot<boolean>("folded", {
	initial: false,
	stored: { version: 1, schema: bool() },
});

type ThingRow = Extract<RailRow, { readonly kind: "thing" }>;

export function ChannelsGroup({ root, model }: { readonly root: WorkspaceId; readonly model: RailModel }) {
	const { t } = useMessages(messages);
	const heading = useId();
	const list = useId();
	const [folded, setFolded] = usePageSlot(Folded, "group");
	const places = useRolePlaces(root, CONTAINERS);
	const top = useMemo(() => (places.kind === "ready" ? topmost(places.rows) : NO_PLACES), [places]);
	const below = useBelow(top);
	const writing = useMemo(() => (places.kind === "ready" ? writingPlace(places.rows) : undefined), [places]);
	const above = useAbove(useMemo(() => (writing === undefined ? top : [...top, writing]), [top, writing]));
	const rows = useMemo(
		() => railRows(below.rows, above.rows, places.kind === "ready" ? places.rows : NO_PLACES, writing?.workspace),
		[below.rows, above.rows, places, writing],
	);
	const error = (places.kind === "failed" ? places.error : undefined) ?? below.error ?? above.error;
	if (rows.length === 0 && error === undefined) return null;
	return (
		<SideNavigation.Root aria-labelledby={heading} data-channels-group="">
			<div className={styles.heading}>
				<button
					aria-controls={folded ? undefined : list}
					aria-expanded={!folded}
					className={styles.fold}
					onClick={() => setFolded(!folded)}
					type="button"
				>
					<span className={styles.lead}>
						<ForumIcon />
					</span>
					<span id={heading}>{t("channels")}</span>
					{folded ? <ChevronRightIcon /> : <ExpandMoreIcon />}
				</button>
				{folded ? <FoldedEnd rows={below.rows} /> : null}
				<NewChannel root={root} />
			</div>
			<ErrorLine text={error} />
			{folded ? null : (
				<SideNavigation.List className={styles.rows} id={list}>
					{rows.map((row) => (
						<ChannelItem key={row.thing} model={model} row={row} />
					))}
				</SideNavigation.List>
			)}
		</SideNavigation.Root>
	);
}

const ChannelItem = memo(function ChannelItem({ row, model }: { readonly row: RailRow; readonly model: RailModel }) {
	return (
		<SideNavigation.Item>
			<RailRowView model={model} row={row} />
		</SideNavigation.Item>
	);
});

/** A channel's icon in the sidebar. In the group the heading has it for them all, and the names start under the heading's. */
export function ChannelRowIcon() {
	return (
		<span className={styles.rowIcon} data-channel-icon="">
			<ForumIcon />
		</span>
	);
}

/** The end of a channel's row, in the group and wherever else the sidebar lists it: which one it is, what waits, and its dot. */
export function ChannelRowEnd({ row }: { readonly row: RailRow }) {
	const reading = useReading(row.kind === "thing" ? row.thing : "");
	const which = row.kind === "thing" ? row.kindTitle : undefined;
	return (
		<span className={styles.end}>
			{which === undefined ? null : <span className={styles.which}>{which}</span>}
			{reading === undefined || reading.needsYou === 0 ? null : <NeedsYou count={reading.needsYou} />}
			{reading !== undefined && isUnread(reading) ? <SessionMark status="unread" /> : null}
		</span>
	);
}

/** What the folded group has to say of its channels together, so that folding it hides no news. */
function FoldedEnd({ rows }: { readonly rows: readonly SelectionRow[] }) {
	const readings = rows.map(readingOf);
	const needsYou = readings.reduce((sum, reading) => sum + reading.needsYou, 0);
	return (
		<span className={styles.end} data-folded-end="">
			{needsYou === 0 ? null : <NeedsYou count={needsYou} />}
			{readings.some(isUnread) ? <SessionMark status="unread" /> : null}
		</span>
	);
}

/** Sessions of the channel wait for a person: a number, where what is unread is a dot. */
function NeedsYou({ count }: { readonly count: number }) {
	const { t } = useMessages(messages);
	const words = t("waitsForPeople", count);
	return (
		<span aria-label={words} className={styles.needsYou} data-needs-you={count} role="img" title={words}>
			<InboxIcon />
			{count}
		</span>
	);
}

/** The places the reader has a role in with none of theirs above them: each list below one of these has the rest. */
export function topmost(places: readonly RolePlaceRow[]): readonly RolePlaceRow[] {
	const theirs = new Set(places.map(({ workspace }) => workspace));
	return places.filter(({ workspace, path }) =>
		path.every((above) => above.workspace === workspace || !theirs.has(above.workspace)),
	);
}

/** The channels at and below each of `places`, every page, and what the page knows of the unread among them. */
function useBelow(places: readonly RolePlaceRow[]) {
	const params = useMemo(
		() => places.map(({ workspace }) => ({ screen: ChannelsBelow.name, selection: ChannelsBelow.name, workspace })),
		[places],
	);
	const lists = useHeldEach(SelectionList, params, LIST);
	const rows = useMemo(
		() => lists.flatMap((list) => (list.kind === "ready" ? list.held.data.list.rows : [])),
		[lists],
	);
	useEffect(() => noteReadings(new Map(rows.map((row): [string, Reading] => [row.row, readingOf(row)]))), [rows]);
	// Every page: a channel past the first would be missing without a word.
	const { overlap, error } = useAction();
	useEffect(() => {
		for (const list of lists)
			if (list.kind === "ready" && list.held.data.list.moreAfter)
				void overlap((ctx: Context) => list.held.plain.more(ctx));
	}, [lists, overlap]);
	const failed = lists.find((list) => list.kind === "failed");
	return { rows, error: failed?.error ?? error };
}

/** The channels that come down to `places` from above. */
function useAbove(places: readonly RolePlaceRow[]) {
	const params = useMemo(
		() => places.map(({ workspace }) => ({ workspace, kind: ChannelKind.name, from: "above" as const })),
		[places],
	);
	const lists = useHeldEach(ThingsList, params, LIST);
	const rows = useMemo(
		() =>
			lists.flatMap((list, at) =>
				list.kind === "ready"
					? list.held.data.list.rows.map((row) => ({ row, place: places[at]!.workspace, path: places[at]!.path }))
					: [],
			),
		[lists, places],
	);
	return { rows, error: lists.find((list) => list.kind === "failed")?.error };
}

/** The channels as the sidebar's own rows, each once, by name; two of one name say where each is. */
function railRows(
	below: readonly SelectionRow[],
	above: readonly {
		readonly row: ThingListRow;
		readonly place: WorkspaceId;
		readonly path: RolePlaceRow["path"];
	}[],
	places: readonly RolePlaceRow[],
	writing: WorkspaceId | undefined,
): readonly ThingRow[] {
	const named = new Map(places.flatMap(({ path }) => path.map(({ workspace, name }) => [workspace, name] as const)));
	const found = new Map<ThingId, ThingRow>();
	for (const { row, parent, kind, name } of below)
		found.set(row as ThingId, {
			kind: "thing",
			workspace: parent,
			thing: row as ThingId,
			thingKind: kind,
			name,
			from: null,
			// What the reader may do there the menu asks of the place itself.
			letIn: true,
			shares: true,
			places: true,
			fixed: false,
			kept: false,
			hidden: false,
			path: [parent],
		});
	for (const { row, place, path } of above) {
		// One listed in Global is opened from where its reader can write in it.
		const writes = place === writing && row.ticks.includes("write");
		if ((found.has(row.thing) && !writes) || !row.letIn || row.hidden) continue;
		found.set(row.thing, {
			kind: "thing",
			workspace: place,
			thing: row.thing,
			thingKind: row.kind,
			name: row.name,
			from: row.from,
			letIn: row.letIn,
			shares: row.shares,
			places: row.places,
			fixed: row.fixed,
			kept: row.kept !== null,
			hidden: row.hidden,
			path: path.map(({ workspace }) => workspace),
		});
	}
	const rows = [...found.values()].sort(compareNames);
	return rows.map((row, at) => {
		if (rows[at - 1]?.name !== row.name && rows[at + 1]?.name !== row.name) return row;
		const place = named.get(row.from ?? row.workspace);
		return place === undefined ? row : { ...row, kindTitle: place };
	});
}

/** Makes a channel where the reader may: at once where that is one place, else in the one they pick. */
function NewChannel({ root }: { readonly root: WorkspaceId }) {
	const { t } = useMessages(messages);
	const names = useNames();
	const places = useRolePlaces(root, MAKES);
	const [adding, setAdding] = useState<WorkspaceId>();
	const rows = places.kind === "ready" ? places.rows : NO_PLACES;
	const only = rows.length === 1 ? rows[0] : undefined;
	const button = (
		<IconButton
			aria-label={t("newChannel")}
			density="compact"
			hierarchy="tertiary"
			onClick={only === undefined ? undefined : () => setAdding(only.workspace)}
		>
			<AddIcon />
		</IconButton>
	);
	if (rows.length === 0) return null;
	return (
		<>
			{only !== undefined ? (
				button
			) : (
				<Menu.Root>
					<Menu.Trigger render={button} />
					<Menu.Portal>
						<Menu.Positioner align="end" sideOffset={4}>
							<Menu.Popup>
								<Menu.Group>
									<Menu.GroupLabel>{t("newChannelIn")}</Menu.GroupLabel>
									{rows.map((row) => (
										<Menu.Item key={row.workspace} onClick={() => setAdding(row.workspace)}>
											{names.place(row.kind, row.name)}
										</Menu.Item>
									))}
								</Menu.Group>
							</Menu.Popup>
						</Menu.Positioner>
					</Menu.Portal>
				</Menu.Root>
			)}
			{adding === undefined ? null : (
				<AddThing
					onAdded={() => setAdding(undefined)}
					onClose={() => setAdding(undefined)}
					opens
					start={{ kind: ChannelKind.name }}
					workspace={adding}
				/>
			)}
		</>
	);
}
