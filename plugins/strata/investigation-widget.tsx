// The transcript keeps a receipt, never the evidence. Reopen that exact capture as the current reader.
import { Button } from "@earendil-works/elanor-react";
import { checkValue, lit, obj, type SessionId, type Static, union } from "@earendil-works/pi-roam/v1";
import {
	locatedThing,
	PageConnection,
	useLinks,
	useLocate,
	useMessages,
	useNames,
	useRegistry,
	useThing,
} from "@earendil-works/pi-roam/v1/web";
import type { ItemCall, ToolCard } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import type { Reader } from "./board-view.tsx";
import { type BoardId, BoardKind, BoardView } from "./contract.ts";
import { investigationExample } from "./investigation-example.ts";
import { investigationMessages as words } from "./investigation-messages.ts";
import { InvestigationView } from "./investigation-view.tsx";
import { Key, type Manifest } from "./model.ts";
import { boardRoute } from "./route.ts";
import { useRead } from "./use-read.ts";
import { viewMessages } from "./view-messages.ts";

const Receipt = union([obj({ board: Key, capture: Key }), obj({ example: lit(true) }), obj({ preview: lit(true) })]);
function isReceipt(value: unknown): value is Static<typeof Receipt> {
	return checkValue(Receipt, value) === undefined;
}

export const investigationCard: ToolCard = {
	describe: () => ({ kind: "tool", verb: words.message("done") }),
	running: () => ({ kind: "tool", verb: words.message("running") }),
	standalone: true,
	item: InvestigationItem,
	input: () => null,
};

function InvestigationItem({ call }: { call: ItemCall }) {
	const { t } = useMessages(words);
	// A settled script's subject is authoritative. Never try to recover evidence from cut arguments or output text.
	const receipt = call.subject === undefined ? call.details : call.subject;
	if (call.status !== "done" || !isReceipt(receipt)) return <span role="status">{t("unavailable")}</span>;
	if ("preview" in receipt) return <span role="status">{t("preview")}</span>;
	if ("example" in receipt) return <Example />;
	return <InvestigationWidget session={call.session} board={receipt.board as BoardId} capture={receipt.capture} />;
}

function Example() {
	const [{ definition, frames, marks }] = useState(investigationExample);
	return (
		<InvestigationView
			name={definition.panels[0].title}
			window={definition.scope.window}
			frames={frames!}
			marks={marks ?? []}
		/>
	);
}

type Target = { session: SessionId; board: BoardId; capture: string };
type Located = Target & { name: string };

export function InvestigationWidget(target: Target) {
	const { t } = useMessages(viewMessages);
	const names = useNames();
	const connection = useRegistry(PageConnection);
	const { board, session, capture } = target;
	const location = useLocate({ kind: "thing", workspace: session, thing: board });
	const row = locatedThing(location);
	if (location.kind === "loading") return <span role="status">{t("loading")}</span>;
	if (
		(connection !== undefined && connection !== "connected") ||
		row?.kind !== BoardKind.name ||
		row.thing !== board ||
		!row.letIn ||
		row.hidden ||
		!row.available
	)
		return <span role="status">{t("missing")}</span>;
	return (
		<Authorized key={JSON.stringify([session, board, capture])} {...target} name={names.thing(row.kind, row.name)} />
	);
}

function Authorized(target: Located) {
	const { t } = useMessages(viewMessages);
	const hold = useThing(BoardKind, target.session, target.board, ["manifest"]);
	if (hold.kind === "loading") return <span role="status">{t("loading")}</span>;
	const held = hold.kind === "ready" ? hold.held : undefined;
	const meta = held?.data.manifest.captures.find((entry) => entry.id === target.capture);
	if (!held?.can.read || !meta) return <span role="status">{t("missing")}</span>;
	return (
		<UntilExpiry key={meta.expiresAt ?? "pinned"} target={target} read={held.can.read} expiresAt={meta.expiresAt} />
	);
}

type Load = { target: Located; read: Reader };
function UntilExpiry({ target, read, expiresAt }: Load & { expiresAt: Manifest["captures"][number]["expiresAt"] }) {
	const { t } = useMessages(viewMessages);
	const [expired, expire] = useState(() => expiresAt !== null && expiresAt <= Date.now());
	useEffect(() => {
		if (expiresAt === null || expired) return;
		const timer = setTimeout(() => expire(true), Math.max(0, expiresAt - Date.now()));
		return () => clearTimeout(timer);
	}, [expiresAt, expired]);
	if (expired) return <span role="status">{t("missing")}</span>;
	return <Captured target={target} read={read} />;
}

function Captured({ target, read }: Load) {
	const { t } = useMessages(viewMessages);
	const links = useLinks();
	const { session, board, capture, name } = target;
	const data = useRead(read, capture, read.capture);
	const discussion = useRead(read, capture, read.review);
	const { value } = data;
	const { value: review } = discussion;
	if (
		value === null ||
		review === null ||
		(value && (value.id !== capture || value.definition.binding || value.frames.version !== "investigation.v1"))
	)
		return <span role="status">{t("missing")}</span>;
	const error = data.error ? data : discussion.error ? discussion : undefined;
	if (error)
		return (
			<span role="alert">
				{t("missing")}{" "}
				<Button hierarchy="tertiary" onClick={error.retry}>
					{t("retry")}
				</Button>
			</span>
		);
	if (!value || !review) return <span role="status">{t("loading")}</span>;
	// Only the publication's initial marks tell the story here. Later discussion remains on the board.
	return (
		<InvestigationView
			name={name}
			window={value.definition.scope.window}
			frames={value.frames}
			marks={review.anchors.filter((mark) => mark.at === value.createdAt)}
			href={(anchor) =>
				links.href(
					{ kind: "thing", workspace: session, thing: board },
					{ kind: "view", view: BoardView, piece: boardRoute.format({ kind: "capture", capture, anchor }) },
				)
			}
		/>
	);
}
