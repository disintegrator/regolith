// Only the board's session can offer this preview. The page never opens a worker or holds an MCP server.
import { Button, Stack } from "@earendil-works/elanor-react";
import { isChordError, sessionOf, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	CloseIcon,
	locatedThing,
	messageOf,
	type Owned,
	PageConnection,
	SheetFrame,
	useAction,
	useLocate,
	useMessages,
	useNames,
	useRegistry,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Action } from "./action.tsx";
import type { Props } from "./board-view.tsx";
import type { McpPlan } from "./contract.ts";
import { messages } from "./messages.ts";
import { mcpMessages } from "./mcp-messages.ts";
import { ChooseSource, type Details, QueryReview, type Source } from "./mcp-sheet.tsx";
import type { Capture } from "./model.ts";
import { onceMessages } from "./once-messages.ts";
import styles from "./once.module.css";
import { datadogQuery, datadogTool, mcpLimits, validDatabase } from "./source/datadog-template.ts";

export type McpCalls = Pick<
	NonNullable<Props["held"]["can"]["previewOnce"]>,
	"mcpEnabled" | "mcpSources" | "prepareMcp" | "approveMcp" | "revokeMcp" | "mcpCurrent"
>;
type Launch = {
	board: Pick<Props, "thing" | "workspace">;
	access: Owned & McpCalls;
	base: number;
	hold?: () => void;
};
type Place = { home: string; sessionPath: string; boardName: string };
// Never render a remote error or its parameters. Only recognize these private refusal keys.
function recognized(key: string) {
	return key === "mcpReply" || key === "mcpTool" || key === "mcpNoData";
}
function failure(error: unknown) {
	const message = isChordError(error, "invalid") ? messageOf(error) : undefined;
	return message?.namespace === messages.namespace && recognized(message.key) ? message.key : "failed";
}
type Notice = ReturnType<typeof failure> | "disabled" | "empty" | "cancelled" | "unavailable" | "lost" | "expired";
type Step =
	| Details
	| { kind: "choose"; sources: Source[] }
	| { kind: "pending"; text: "checking" | "preparing" | "reading" }
	| { kind: "ended"; text: Notice };
type Visit = {
	controller: AbortController;
	phase: "checking" | "choose" | "preparing" | "review" | "reading";
	id?: string;
	expiry?: number;
	check?: number;
};

export function McpPreview(props: Launch) {
	const { workspace, thing } = props.board;
	const location = useLocate({ kind: "thing", workspace, thing });
	const names = useNames();
	const row = locatedThing(location);
	if (
		location.kind !== "ready" ||
		location.path.at(-1)?.kind !== SessionWorkspace.name ||
		!row?.letIn ||
		!row.available
	)
		return null;
	const home = row.from ?? workspace;
	const sessionPath = location.path.map((p) => names.place(p.kind, p.name)).join(" › ");
	return (
		<Launcher
			key={home}
			{...props}
			home={home}
			sessionPath={sessionPath}
			boardName={names.thing(row.kind, row.name)}
		/>
	);
}

function matches(plan: McpPlan, { board, base, home }: Launch & Place, source: Source, database: string) {
	return (
		plan.session === sessionOf(board.workspace) &&
		plan.board === board.thing &&
		plan.home === home &&
		plan.base === base &&
		plan.source === source.id &&
		plan.name === source.name &&
		plan.database === database &&
		plan.tool === datadogTool &&
		plan.query === datadogQuery(database) &&
		plan.stepMs === mcpLimits.stepMs &&
		plan.buckets === mcpLimits.buckets &&
		plan.timeoutMs === mcpLimits.timeoutMs &&
		plan.bytes === mcpLimits.bytes &&
		plan.window.from % plan.stepMs === 0 &&
		plan.window.to - plan.window.from === plan.buckets * plan.stepMs
	);
}

// A missing minute is an explicit null in its own slot. Never fill or interpolate it, or accept a shorter series.
function readings(plan: McpPlan, { frames, revision }: Capture) {
	const [series] = frames.series;
	if (
		revision !== plan.base ||
		frames.version !== "connections.v1" ||
		frames.truncated ||
		frames.series.length !== 1 ||
		!series ||
		series.unit !== "count" ||
		series.aggregation !== "sum" ||
		series.stepMs !== plan.stepMs ||
		series.offsetMs !== 0 ||
		series.samples.length !== plan.buckets ||
		series.samples.some(
			({ at, value }, i) =>
				at !== plan.window.from + i * plan.stepMs ||
				(value !== null && (!Number.isSafeInteger(value) || value < 0)),
		)
	)
		return;
	return series.samples;
}

function Launcher(props: Launch & Place) {
	const { access, hold, sessionPath, boardName, base } = props;
	const { t } = useMessages(mcpMessages);
	const common = useMessages(onceMessages);
	const server = useMessages(messages);
	const connection = useRegistry(PageConnection);
	const online = connection === undefined || connection === "connected";
	const sheet = useSheet();
	const body = useRef<HTMLDivElement>(null);
	const active = useRef<Visit>(undefined);
	const [step, setStep] = useState<Step>();
	const { overlap: call } = useAction(access);
	const { revokeMcp } = access;
	const finish = useCallback(
		(text?: Notice) => {
			const visit = active.current;
			active.current = undefined;
			if (visit) {
				clearTimeout(visit.expiry);
				clearTimeout(visit.check);
				visit.controller.abort();
				const id = visit.id;
				if (id && online) void call((ctx) => revokeMcp({ id }, ctx));
			}
			if (text) body.current?.focus();
			setStep(text ? { kind: "ended", text } : undefined);
		},
		[call, revokeMcp, online],
	);
	useLayoutEffect(() => {
		if (!online && active.current) finish("lost");
	}, [online, finish]);

	// Even checking for a worker's last report requires a click. Neither check dispatches a tool.
	const open = async () => {
		if (!online || active.current || sheet.isOpen("mcp")) return;
		hold?.();
		const visit: Visit = { controller: new AbortController(), phase: "checking" };
		const { signal } = visit.controller;
		active.current = visit;
		setStep({ kind: "pending", text: "checking" });
		sheet.open("mcp", { ended: () => finish() });
		const enabled = await call((ctx) => access.mcpEnabled({}, withAbortSignal(signal, ctx)));
		if (signal.aborted) return;
		if (enabled.kind === "failed") return finish("unavailable");
		if (!enabled.value) return finish("disabled");
		const listed = await call((ctx) => access.mcpSources({}, withAbortSignal(signal, ctx)));
		if (signal.aborted) return;
		if (listed.kind === "failed") return finish("unavailable");
		if (!listed.value.length) return finish("empty");
		visit.phase = "choose";
		setStep({ kind: "choose", sources: listed.value });
	};

	// Check the server's grants and worker report before showing either stage and while visible.
	// No MCP call here. Abort the review check before dispatch so late status cannot cross phases.
	const show = (visit: Visit, details: Details) => {
		const { signal } = visit.controller;
		const { id, expiresAt } = details.plan;
		const check = async () => {
			if (signal.aborted) return;
			const status = await call((ctx) => access.mcpCurrent({ id }, withAbortSignal(signal, ctx)));
			if (signal.aborted) return;
			if (Date.now() >= expiresAt) return finish("expired");
			if (status.kind === "failed" || !status.value) return finish("lost");
			if (details.kind === "review") visit.phase = "review";
			setStep(details);
			visit.check = window.setTimeout(check, 1000);
		};
		void check();
	};
	const prepare = async (source: Source, database: string) => {
		const visit = active.current;
		if (!online || visit?.phase !== "choose" || !validDatabase(database)) return;
		visit.phase = "preparing";
		body.current?.focus();
		setStep({ kind: "pending", text: "preparing" });
		// Preparation cannot run the query. Let a late receipt arrive only to release its ticket.
		const answer = await call((ctx) => access.prepareMcp({ base, source: source.id, database }, ctx));
		if (visit.controller.signal.aborted) {
			if (answer.kind === "done") void call((ctx) => revokeMcp({ id: answer.value.id }, ctx));
			return;
		}
		if (answer.kind === "failed") return finish("unavailable");
		const plan = answer.value;
		visit.id = plan.id;
		if (!matches(plan, props, source, database)) return finish("unavailable");
		if (Date.now() >= plan.expiresAt) return finish("expired");
		visit.expiry = window.setTimeout(() => finish("expired"), plan.expiresAt - Date.now());
		show(visit, { kind: "review", plan });
	};
	const approve = async (plan: McpPlan) => {
		const visit = active.current;
		if (!online || visit?.phase !== "review" || visit.id !== plan.id) return;
		if (Date.now() >= plan.expiresAt) return finish("expired");
		visit.phase = "reading";
		clearTimeout(visit.check);
		visit.controller.abort();
		visit.controller = new AbortController();
		const { signal } = visit.controller;
		body.current?.focus();
		setStep({ kind: "pending", text: "reading" });
		const reply = await call(async (ctx) => {
			try {
				return await access.approveMcp({ plan }, withAbortSignal(signal, ctx));
			} catch (error) {
				return failure(error);
			}
		});
		if (signal.aborted) return;
		if (Date.now() >= plan.expiresAt) return finish("expired");
		if (reply.kind === "failed") return finish("failed");
		if (typeof reply.value === "string") return finish(reply.value);
		const { snapshot } = reply.value;
		const samples = readings(plan, snapshot);
		if (!samples) return finish("failed");
		show(visit, { kind: "result", plan, samples, captured: snapshot.createdAt });
	};
	return (
		<>
			<Button hierarchy="secondary" aria-haspopup="dialog" disabled={!online} onClick={open}>
				{t("open")}
			</Button>
			{sheet.isOpen("mcp") && step && (
				<SheetFrame title={t("title")} onClose={sheet.close}>
					<Stack ref={body} tabIndex={-1} className={styles.sheet} gap="medium">
						{step.kind === "pending" || step.kind === "ended" ? (
							<>
								<p role="status">{recognized(step.text) ? server.t(step.text) : t(step.text)}</p>
								{step.text === "reading" ? (
									<Button onClick={() => finish("cancelled")}>{common.t("cancel")}</Button>
								) : (
									<Action label={t("close")} onClick={sheet.close}>
										<CloseIcon />
									</Action>
								)}
							</>
						) : step.kind === "choose" ? (
							<ChooseSource sources={step.sources} {...{ sessionPath, prepare }} close={sheet.close} />
						) : (
							<QueryReview key={step.kind} {...{ step, boardName, sessionPath, approve }} close={sheet.close} />
						)}
					</Stack>
				</SheetFrame>
			)}
		</>
	);
}
