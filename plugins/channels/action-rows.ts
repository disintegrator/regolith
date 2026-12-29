// The writes of the buttons on a session's answers, and of what its agents offer and declare: each a step of one
// transaction of the store.
import {
	and,
	type ColumnsOf,
	eq,
	type EpochMs,
	epochNow,
	int,
	obj,
	query,
	type RowOf,
	type SessionId,
	type Static,
	str,
	type Tx,
} from "@earendil-works/pi-roam/v1";
import { type Action, type Author, ChannelId } from "./contract.ts";
import { isOver, type RunRow, runOf, type Tables, worksAgain } from "./run-rows.ts";
import { Actions } from "./tables.ts";

type ActionRow = RowOf<ColumnsOf<typeof Actions>>;

/** A button by its place. */
export const Button = obj({ channel: ChannelId, n: int(), id: str() });
export type Button = Static<typeof Button>;

/** A button for the next answer. `handle` and its name are "" for the thread's own run. */
export const Offer = obj({ label: str(), text: str(), handle: str(), handleName: str() });
export type Offer = Static<typeof Offer>;

/** What a run declares when nothing goes on. */
export const NOTHING = { running: "", waitingFor: "" };

export const ACTION = [
	"n",
	"id",
	"label",
	"text",
	"handle",
	"handleName",
	"state",
	"usedBy",
] as const satisfies (keyof ActionRow)[];

/** A button as the contract has it: this plugin alone writes one. */
export function actionOf(row: Pick<ActionRow, (typeof ACTION)[number]>): Action {
	const { n, id, label, text, handle, handleName, state, usedBy } = row;
	return {
		n,
		id,
		label,
		text,
		handle: handle === "" ? null : { handle, name: handleName },
		state: state as Action["state"],
		usedBy: usedBy as Action["usedBy"],
	};
}

/** Keeps what the agents of `session` offer or declare; false: it has no run. */
export async function offer(
	tx: Tx,
	tables: Tables,
	session: SessionId,
	what: { readonly offered: Offer[] } | { readonly declared: RunRow["declared"] },
): Promise<boolean> {
	const run = await runOf(tx, tables, session);
	if (run === undefined) return false;
	// Its agent is at work, or it couldn't call. Before anybody else says so: what it says now is not of before.
	const again = isOver(run.standing) ? await worksAgain(tx, tables, run) : {};
	tx.update(tables.runs, { channel: run.channel, root: run.root }, { ...again, ...what });
	return true;
}

/** Puts what the run offered on message `n`, its answer. */
export function attach(tx: Tx, { actions }: Tables, { channel, root, offered }: RunRow, n: number): void {
	for (const [at, { label, text, handle, handleName }] of offered.entries())
		tx.put(actions, {
			channel,
			n,
			id: String(at + 1),
			root,
			label,
			text,
			handle,
			handleName,
			state: "open",
			usedBy: null,
			usedAt: 0 as EpochMs,
		});
}

/** The buttons in the run's thread that nobody pressed can't be pressed any more. */
export async function expire(
	tx: Tx,
	{ actions }: Tables,
	{ channel, root }: Pick<RunRow, "channel" | "root">,
): Promise<void> {
	// by_root
	const its = query(Actions).where((row) => and(eq(row.channel, channel), eq(row.root, root)));
	const open: ActionRow[] = [];
	for await (const row of tx.rows(actions, its)) if (row.state === "open") open.push(row);
	for (const { n, id } of open) tx.update(actions, { channel, n, id }, { state: "expired" });
}

/** Whether `button` may be pressed still; none: nothing is pressed. */
export async function isOpen(tx: Tx, { actions }: Tables, button: Button | undefined): Promise<boolean> {
	return button === undefined || (await tx.get(actions, button))?.state === "open";
}

/** Marks `button` as pressed by `by`. */
export function use(tx: Tx, { actions }: Tables, button: Button | undefined, by: Author): void {
	if (button === undefined || by.kind !== "person") return;
	tx.update(actions, button, {
		state: "used",
		usedBy: { person: by.person, name: by.name },
		usedAt: epochNow(),
	});
}
