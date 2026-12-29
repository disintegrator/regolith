// A list of messages that grows at both ends: new ones come at its end, earlier ones above as the reader goes up.
//
// The scroller stands on its end (`flex-direction: column-reverse`: position 0 is the end, negative above it), so rows
// that arrive above the reader move nothing, with no write. A reader at the end follows it. For anyone else what changes
// below the row they read is put right by hand, before the frame is drawn, in every browser alike; the browser's own
// anchoring is off, or the two would add up.
//
// It yields to the page's chrome, which puts the reader back where they were on Back and after a reload (`pi:page`, "A
// list keeps its reader's row"): meanwhile the scroller carries `data-restoring`, and `data-scroll-wanted` names a row
// to load.
import { IconButton } from "@earendil-works/elanor-react";
import { ArrowDownwardIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { TranscriptColumn } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	type ReactNode,
	type Ref,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { messages } from "./messages.ts";
import styles from "./message-list.module.css";

export type MessageListHandle = {
	/** Goes to the end, and follows it. */
	readonly toEnd: () => void;
};

export type MessageListProps<Row> = {
	/** The rows loaded, the oldest first. An unchanged row is the same object. */
	readonly rows: readonly Row[];
	/** A row's own key: it names the row for as long as it exists, also after a reload. */
	readonly keyOf: (row: Row) => string;
	readonly renderRow: (row: Row) => ReactNode;
	/** What stands above the first row: what is loading, or that nothing comes before. */
	readonly top?: ReactNode;
	readonly label: string;
	/** Which list this is, for the page's chrome: two lists shown one after the other in one place differ in it. */
	readonly name: "channel" | "thread";
	/** Whether earlier rows are left to load, and nothing is loading them now. */
	readonly canLoadEarlier: boolean;
	/** Loads the next earlier rows, or as many as it takes to have the row `key`. */
	readonly loadEarlier: (key?: string) => void;
	/** A row to bring into view, once for each `visit`; it is loaded first if it has to be. */
	readonly reveal?: { readonly key: string; readonly visit: string } | undefined;
	/** The reader came to the end, or left it. */
	readonly onAtEnd?: (atEnd: boolean) => void;
	readonly ref?: Ref<MessageListHandle>;
};

/** Within this many pixels of its end, the reader is at the end. */
const AT_END = 4;
/** Earlier rows load while less than this many viewports are left above the reader. */
const AHEAD = 1.5;
/** How many rows on screen are kept in mind: the first can go. */
const KEPT_ROWS = 3;

type KeptRow = { readonly element: HTMLElement; readonly top: number };

export function MessageList<Row>(props: MessageListProps<Row>) {
	const { rows, keyOf, renderRow, top, label, name, onAtEnd, ref } = props;
	const { t } = useMessages(messages);
	const scroller = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const [atEnd, setAtEnd] = useState(true);
	const state = useRef({ following: true, kept: [] as readonly KeptRow[], revealed: undefined as string | undefined });
	const latest = useRef(props);

	const follow = useCallback((following: boolean) => {
		state.current.following = following;
		setAtEnd(following);
	}, []);

	/** Keeps in mind where the rows on screen are. */
	const note = useCallback(() => {
		const list = scroller.current;
		if (list === null) return;
		state.current.kept = state.current.following ? [] : rowsOnScreen(list);
	}, []);

	/** Loads earlier rows when few are left above the reader, or one asked for isn't there. */
	const load = useCallback(() => {
		const list = scroller.current;
		const { canLoadEarlier, loadEarlier, reveal } = latest.current;
		if (list === null || list.clientHeight === 0 || !canLoadEarlier) return;
		const above = list.scrollHeight - list.clientHeight + list.scrollTop;
		const wanted = list.dataset["scrollWanted"];
		const missing = [wanted, state.current.revealed === reveal?.visit ? undefined : reveal?.key].find(
			(key) => key !== undefined && rowOf(list, key) === null,
		);
		if (missing !== undefined) loadEarlier(missing);
		else if (above < AHEAD * list.clientHeight) loadEarlier();
	}, []);

	/** Puts the list where it belongs after anything in it changed. */
	const settle = useCallback(() => {
		const list = scroller.current;
		const own = state.current;
		// Not shown (another tab of a pane): it is settled once it shows.
		if (list === null || list.clientHeight === 0) return;
		const { reveal } = latest.current;
		if (isPutBack(list)) {
			// The reader has been here: they go where they were, not to the message once more.
			own.revealed = reveal?.visit;
		} else if (reveal !== undefined && own.revealed !== reveal.visit) {
			const row = rowOf(list, reveal.key);
			if (row !== null) {
				own.revealed = reveal.visit;
				list.scrollTop +=
					row.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 4;
				follow(isAtEnd(list));
				note();
			}
		} else if (!own.following) {
			// At its end the list stays there by itself.
			const kept = own.kept.find(({ element }) => element.isConnected);
			const moved = kept === undefined ? 0 : topIn(list, kept.element) - kept.top;
			if (Math.abs(moved) >= 0.5) list.scrollTop += moved;
			note();
		}
		load();
	}, [follow, load, note]);

	useLayoutEffect(() => {
		latest.current = props;
	});
	useLayoutEffect(settle, [settle, rows, props.canLoadEarlier, props.reveal?.visit]);

	useEffect(() => {
		const list = scroller.current!;
		// Its own height changes with the composer's and an on-screen keyboard, its content's with a message unfolding.
		const sizes = new ResizeObserver(settle);
		sizes.observe(list);
		sizes.observe(content.current!);
		// Put back: where the reader is now is theirs again.
		const chrome = new MutationObserver(() => {
			if (!isPutBack(list)) follow(isAtEnd(list));
			settle();
		});
		chrome.observe(list, { attributeFilter: ["data-restoring", "data-scroll-wanted"] });
		return () => {
			sizes.disconnect();
			chrome.disconnect();
		};
	}, [follow, settle]);

	useEffect(() => onAtEnd?.(atEnd), [atEnd, onAtEnd]);

	const toEnd = useCallback(() => {
		const list = scroller.current;
		if (list === null) return;
		// A message still looked for is given up: the reader asked for the end.
		state.current.revealed = latest.current.reveal?.visit;
		follow(true);
		list.scrollTop = 0;
	}, [follow]);
	useImperativeHandle(ref, () => ({ toEnd }), [toEnd]);

	return (
		<div className={name === "channel" ? styles.channel : styles.thread}>
			<section
				aria-label={label}
				className={styles.scroller}
				data-follows-end=""
				data-message-list={name}
				onScroll={() => {
					const list = scroller.current;
					if (list === null || isPutBack(list)) return;
					follow(isAtEnd(list));
					note();
					load();
				}}
				ref={scroller}
				// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keys scroll it once it has the focus.
				tabIndex={0}
			>
				<div className={styles.content} data-selectable="" ref={content}>
					<TranscriptColumn>
						{top}
						{rows.map((row) => {
							const key = keyOf(row);
							return (
								<div data-scroll-anchor={key} key={key}>
									{renderRow(row)}
								</div>
							);
						})}
					</TranscriptColumn>
				</div>
			</section>
			<span className={styles.toEnd} data-shown={atEnd ? undefined : ""}>
				<IconButton
					aria-label={t("toEnd")}
					hierarchy="secondary"
					onClick={() => {
						toEnd();
						// The button goes: the focus stays in the list.
						scroller.current?.focus({ preventScroll: true });
					}}
					tabIndex={atEnd ? -1 : 0}
				>
					<ArrowDownwardIcon />
				</IconButton>
			</span>
		</div>
	);
}

/** Whether the page's chrome is putting the list back to a place away from its end (at its end the list goes itself). */
function isPutBack(list: HTMLElement): boolean {
	const { restoring } = list.dataset;
	return restoring !== undefined && restoring !== "end";
}

function isAtEnd(list: HTMLElement): boolean {
	return -list.scrollTop <= AT_END;
}

function rowOf(list: HTMLElement, key: string): HTMLElement | null {
	return list.querySelector<HTMLElement>(`[data-scroll-anchor="${CSS.escape(key)}"]`);
}

/** Where `row` starts, from the top of what the list shows. */
function topIn(list: HTMLElement, row: HTMLElement): number {
	return row.getBoundingClientRect().top - list.getBoundingClientRect().top;
}

function rowsOnScreen(list: HTMLElement): readonly KeptRow[] {
	const kept: KeptRow[] = [];
	for (const element of list.querySelectorAll<HTMLElement>("[data-scroll-anchor]")) {
		const { bottom } = element.getBoundingClientRect();
		if (bottom <= list.getBoundingClientRect().top) continue;
		kept.push({ element, top: topIn(list, element) });
		if (kept.length === KEPT_ROWS) break;
	}
	return kept;
}
