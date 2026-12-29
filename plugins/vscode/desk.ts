// The page's side of the Effects: its `Desk` (this browser's storage and its links) and `Review` (Pi's), and what it
// knows of a machine, decided on (`decide.ts`).
import { type Context, idOf, nullable, type SessionId } from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { SshHost } from "@earendil-works/pi-roam/v1/ssh";
import { Vcs } from "@earendil-works/pi-roam/v1/vcs";
import {
	plugin,
	slotOf,
	useHeld,
	useHost,
	usePageSlot,
	useRegistry,
	useThing,
	useThings,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { useMachines } from "@earendil-works/pi-roam/v1/web/environments";
import { SessionParts } from "@earendil-works/pi-roam/v1/web/transcript";
import { ChangesPaneToken } from "@earendil-works/pi-roam/v1/web/vcs";
import * as Effect from "effect/Effect";
import { useMemo, useSyncExternalStore } from "react";
import { fromRoam, type RoamError, runRoam } from "../../shared/roam.ts";
import { systemOf } from "./browser.ts";
import { Review } from "./changes.ts";
import { Device } from "./contract.ts";
import { type Decision, decide, type MachineFacts } from "./decide.ts";
import { Desk } from "./opening.ts";
import { vscodePlugin } from "./plugin.ts";
import { fromStored, StoredTarget, toStored } from "./target.ts";

/**
 * Where VS Code finds each machine's files, by the machine's id. A page slot is kept per person in this browser's
 * storage, never on the server: the same person's next computer has other answers.
 */
const Targets = plugin(vscodePlugin.name).pageSlot<StoredTarget | null>("targets", {
	initial: null,
	stored: { version: 1, schema: nullable(StoredTarget) },
});

export type RunOnDesk = <A>(effect: Effect.Effect<A, RoamError, Desk>, ctx: Context) => Promise<A>;

export function useDesk(): RunOnDesk {
	const host = useHost();
	return useMemo(() => {
		const desk = Desk.of({
			follow: (link) => Effect.sync(() => follow(link)),
			// Not kept in a full or absent storage: the page still has it, and asks again after a reload.
			keep: (machine, target) => Effect.sync(() => void slotOf(host, Targets, machine).set(toStored(target))),
		});
		return (effect, ctx) => runRoam(Effect.provideService(effect, Desk, desk), ctx);
	}, [host]);
}

/** A press on a link of its own, outside the document: the page's router never sees it, and the page stays. */
function follow(link: string): void {
	const anchor = document.createElement("a");
	anchor.href = link;
	anchor.rel = "noopener noreferrer";
	anchor.click();
}

/** A machine as the person sees it, and where VS Code on their computer finds its files. */
export type Place = {
	readonly machine: MachineId;
	/** `undefined` for one they can't see (any more). */
	readonly name: string | undefined;
	readonly decision: Decision;
};

const NO_READ = [] as const;
const FACTS = ["facts"] as const;

/** `machine` as `session` sees it; `undefined` for none, and while what decides about it loads. */
export function usePlace(session: SessionId, machine: MachineId | undefined): Place | undefined {
	const host = useHost();
	const key = machine ?? "";
	const [stored] = usePageSlot(Targets, key);
	const { subscribe, ready } = slotOf(host, Targets, key);
	const known = useSyncExternalStore(subscribe, ready);
	const machines = useMachines(session);
	const facts = useMachineFacts(session, machine);
	return useMemo(() => {
		if (machine === undefined || !known || facts === undefined || machines.kind === "loading") return undefined;
		const rows = machines.kind === "ready" ? machines.rows : [];
		return {
			machine,
			name: rows.find((row) => row.machine === machine)?.name,
			decision: decide({
				saved: fromStored(stored),
				machine: facts,
				pageHost: location.hostname,
				browser: systemOf(navigator),
			}),
		};
	}, [machine, stored, known, machines, facts]);
}

const OTHER: MachineFacts = { kind: "other" };

function useMachineFacts(session: SessionId, machine: MachineId | undefined): MachineFacts | undefined {
	const devices = useThings(session, { kind: ThisDevice });
	const hosts = useThings(session, { kind: SshHost });
	const isDevice = devices.kind === "ready" && devices.rows.some((row) => row.thing === machine);
	const row = hosts.kind === "ready" ? hosts.rows.find((each) => each.thing === machine) : undefined;
	const device = useHeld(Device, isDevice ? { workspace: session } : undefined, FACTS);
	const ssh = useThing(SshHost, session, row === undefined ? undefined : idOf(SshHost, row), NO_READ);
	const edit = ssh.kind === "ready" ? ssh.held.can.edit : undefined;
	const address = useWatch(edit?.address);
	const deviceFacts = device.kind === "ready" ? device.held.data.facts : undefined;
	return useMemo((): MachineFacts | undefined => {
		if (machine === undefined || devices.kind === "loading" || hosts.kind === "loading") return undefined;
		if (isDevice) return device.kind === "loading" ? undefined : { kind: "device", facts: deviceFacts };
		if (row === undefined) return OTHER;
		if (ssh.kind === "loading" || (edit !== undefined && address === undefined)) return undefined;
		return { kind: "ssh", address };
	}, [machine, devices.kind, hosts.kind, isDevice, device.kind, deviceFacts, row, ssh.kind, edit, address]);
}

/** The session's review: what runs an effect on it once it is held, or why it can't be (Pi's words, where it gave some). */
export type ReviewHold =
	| { readonly kind: "loading" }
	| { readonly kind: "refused"; readonly why: string | undefined }
	| {
			readonly kind: "ready";
			readonly run: <A>(effect: Effect.Effect<A, RoamError, Review>, ctx: Context) => Promise<A>;
	  };

export function useReview(session: SessionId): ReviewHold {
	// Holding what a plugin that is off serves waits for good, so its own entry in a session's area says whether it is on.
	const parts = useRegistry(SessionParts);
	const off = parts !== undefined && !parts.some((each) => each.part === ChangesPaneToken.part);
	const hold = useHeld(Vcs, off ? undefined : { session }, NO_READ);
	const kind = off ? "off" : hold.kind;
	const vcs = hold.kind === "ready" ? hold.held.plain : undefined;
	const why = hold.kind === "failed" ? hold.error : hold.kind === "unavailable" ? hold.why : undefined;
	return useMemo((): ReviewHold => {
		if (vcs === undefined) return kind === "loading" ? { kind } : { kind: "refused", why };
		const review = Review.of({
			stack: (at) => fromRoam((ctx) => vcs.stack({ at }, ctx)),
			files: (at, range, folder) =>
				fromRoam((ctx) => vcs.files({ at, range, ...(folder === undefined ? {} : { folder }) }, ctx)),
			patch: (at, range, { path, previous }) =>
				fromRoam((ctx) =>
					vcs.patch({ at, range, path, ...(previous === undefined ? {} : { previous }) }, ctx),
				).pipe(Effect.map(({ text }) => text)),
		});
		return {
			kind: "ready",
			run: (effect, ctx) => runRoam(Effect.provideService(effect, Review, review), ctx),
		};
	}, [vcs, kind, why]);
}
