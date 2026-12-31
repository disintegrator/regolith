// The Raven pane: Raven's page for the folder a conversation works in, in a sandboxed frame. The page there reviews;
// Pi's page passes on what it asks for, and asks the person first where that says something in their name.
import { Button, IconButton, Text } from "@earendil-works/elanor-react";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { ConversationKey, ShownThings } from "@earendil-works/pi-roam/v1/harness";
import {
	ErrorLine,
	type PlainAccess,
	RefreshIcon,
	type RouteShape,
	useAction,
	useEvents,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { type Answer, asksForPage, connect, type Refusals, saysReady } from "./frame-port.ts";
import { loadFonts, lookOf, watchLook } from "./look.ts";
import { messages } from "./messages.ts";
import { Pane, Proposal, Trust, type Where } from "./own.ts";
import { keepsPages, pageOf } from "./page-cache.ts";
import { RavenPane } from "./pane-token.ts";
import { type Question, QuestionSheet } from "./question.tsx";
import styles from "./raven.module.css";
import { spotOf } from "./spot.ts";

/**
 * The pane's piece of the address: a conversation, or none for the view's own. Pi hands `format` what an agent showed
 * too, a word of `spot.ts`: the change it names is no part of the address, and the pane hears of it by itself.
 */
export const paneRoute: RouteShape<ConversationKey | undefined> = {
	parse: ([conversation, ...inner]) => {
		if (conversation === undefined) return { value: undefined, inner: [] };
		return checkValue(ConversationKey, conversation) === undefined
			? { value: conversation as ConversationKey, inner }
			: undefined;
	},
	format: (word) => (word === undefined ? [] : [spotOf(word)?.conversation ?? word]),
};

export function RavenPaneView({ session, conversation, route }: SidePartProps<ConversationKey | undefined>) {
	const { t } = useMessages(messages);
	const at = useConversationLocation(session, route.value ?? conversation);
	return (
		<div className={styles.pane} data-raven-pane="">
			{at.kind === "loading" ? (
				<Opening />
			) : at.kind === "failed" ? (
				<Said error={at.error} />
			) : at.kind === "unavailable" ? (
				<Said error={at.why} />
			) : at.chosen === null ? (
				<div className={styles.said}>
					<Text>{t("nowhere")}</Text>
				</div>
			) : (
				<Review
					key={`${at.key} ${at.chosen.machine} ${at.chosen.folder}`}
					where={{ session, conversation: at.key, ...at.chosen }}
				/>
			)}
		</div>
	);
}

/** Why there is no review. */
function Said({ error, onRetry }: { readonly error: string | undefined; readonly onRetry?: () => void }) {
	const { t } = useMessages(messages);
	return (
		<div className={styles.said} data-raven-error="">
			<ErrorLine text={error ?? t("noSend")} />
			{onRetry === undefined ? null : (
				<Button data-raven-retry="" hierarchy="secondary" onClick={onRetry}>
					{t("retry")}
				</Button>
			)}
		</div>
	);
}

function Opening() {
	const { t } = useMessages(messages);
	return (
		<div className={styles.opening} data-raven-opening="" role="status">
			<Text>{t("opening")}</Text>
		</div>
	);
}

const NO_READ = [] as const;

/** How long the page in the frame gets to say that it listens. It comes whole, from a program that runs already. */
const READY_MS = 15_000;

function Review({ where }: { readonly where: Where }) {
	const hold = useHeld(Pane, where, NO_READ);
	switch (hold.kind) {
		case "loading":
			return <Opening />;
		case "unavailable":
			return <Said error={hold.why} />;
		case "failed":
			return <Said error={hold.error} />;
		case "ready":
			return <RavenFrame where={where} pane={hold.held.plain} />;
	}
}

type Loaded =
	| {
			readonly kind: "url";
			readonly url: string;
			/** What the page at `url` is to become; none where it is Raven's page itself. */
			readonly page: Promise<string> | undefined;
	  }
	| {
			readonly kind: "failed";
			/** In words for the person, where the server gave some. */
			readonly error?: string;
	  };

function RavenFrame({ pane, where }: { readonly pane: PlainAccess<typeof Pane>; readonly where: Where }) {
	const { session, conversation, folder } = where;
	const { t } = useMessages(messages);
	const { overlap } = useAction(pane);
	const frame = useRef<HTMLIFrameElement>(null);
	const [question, setQuestion] = useState<Question>();
	const asking = useRef<Question>(undefined);
	const [loaded, setLoaded] = useState<Loaded>();
	// An address is good for one load: a frame that loads again (its pane was moved) needs another.
	const [load, setLoad] = useState(0);
	const answered = () => {
		asking.current = undefined;
		setQuestion(undefined);
	};
	/** Whether the page goes straight into the frame: next, or always where the frame didn't become it. */
	const direct = useRef<"next" | "always">(undefined);
	/** The address whose page listens, and the one whose page never said so. */
	const [listening, setListening] = useState<string>();
	const [silent, setSilent] = useState<string>();
	/** The change the page opened last, and the one the conversation's agent showed since the page was loaded. */
	const [opened, setOpened] = useState<string>();
	const [announced, setAnnounced] = useState<string>();
	const committed = useRef(false);
	const older = opened !== undefined && announced !== undefined && announced !== opened;
	// Not from the address: Pi leaves the one of the view the person is in as it was.
	const shows = useHeld(ShownThings, { session }, NO_READ);
	useEvents(shows.kind === "ready" ? shows.held.can.read?.shownPart : undefined, ({ value: { part, value } }) => {
		const spot = part === RavenPane.part ? spotOf(value) : undefined;
		if (spot?.conversation === conversation) setAnnounced(spot.review);
	});
	const again = () => {
		setOpened(undefined);
		setAnnounced(undefined);
		asking.current?.refused(t("notSent"));
		answered();
		setLoaded(undefined);
		setLoad((n) => n + 1);
	};
	const fetchAddress = useEffectEvent(() => {
		const cache = keepsPages() && direct.current === undefined;
		return overlap((ctx) => pane.frame(cache ? { cache } : {}, ctx));
	});
	useEffect(() => {
		const gone = new AbortController();
		void fetchAddress().then((answer) => {
			if (gone.signal.aborted) return;
			if (answer.kind === "failed") return setLoaded(answer);
			const { url, hash, asset } = answer.value;
			// At once, beside the frame's own load.
			const page = hash === undefined || asset === undefined ? undefined : pageOf({ hash, asset }, gone.signal);
			setLoaded({ kind: "url", url, page });
			page?.catch(() => {
				if (gone.signal.aborted) return;
				direct.current ??= "next";
				// Without the error's own words: they may name the address.
				setLoaded({ kind: "failed" });
			});
		});
		return () => gone.abort();
	}, [pane, load]);

	/** Puts a question to the person, one at a time; settles with what came of it. */
	const put = (asked: (settle: Pick<Question, "done" | "refused">) => Question) =>
		new Promise<unknown>((done, failed) => {
			if (asking.current !== undefined) return failed(new Error(t("oneQuestion")));
			asking.current = asked({ done, refused: (why) => failed(new Error(why)) });
			setQuestion(asking.current);
		});
	const answer: Answer = useEffectEvent(async (method, input) => {
		const call = async <T,>(run: Parameters<typeof overlap<T>>[0]): Promise<T> => {
			const result = await overlap(run);
			if (result.kind === "failed") throw new Error(result.error);
			return result.value;
		};
		if (method === "prepare") {
			if (checkValue(Proposal, input) !== undefined) throw new Error(t("unknownAsk"));
			const proposal = input as Proposal;
			if (asking.current !== undefined) throw new Error(t("oneQuestion"));
			const preview = await call((ctx) => pane.prepare(proposal, ctx));
			return put((settle) => ({
				kind: "send",
				decision: proposal.decision,
				preview,
				act: (ctx) => pane.send({ draft: preview.draft }, ctx),
				...settle,
			}));
		}
		const trust = method === "rpc" ? trustOf(input) : undefined;
		if (trust === undefined) {
			const result = await call((ctx) => pane.call({ method, input }, ctx));
			if (method === "open") committed.current = fieldOf(input, "scope") === "committed";
			// Without the uncommitted work a change has another name, and is no older one.
			if ((method === "open" || fieldOf(input, "method") === "review.setBase") && !committed.current) {
				const key = fieldOf(result, "key");
				if (typeof key === "string") setOpened(key);
			}
			return result;
		}
		if (checkValue(Trust, trust.input) !== undefined) throw new Error(t("unknownAsk"));
		const wanted = trust.input as { changeSetId: string; allowed: boolean };
		return put((settle) => ({
			kind: "trust",
			allowed: wanted.allowed,
			act: (ctx) => pane.trust(wanted, ctx),
			...settle,
		}));
	});

	const url = loaded?.kind === "url" ? loaded.url : undefined;
	const page = loaded?.kind === "url" ? loaded.page : undefined;
	/** How often the frame may load before it is another load of the same address. */
	const loads = useRef(0);
	const refusal = useEffectEvent((why: Parameters<Refusals>[0]) => t(why));
	// A layout effect: the frame may say that it listens before the effects after a commit run. It says so once, so this
	// runs again for nothing but another frame.
	useLayoutEffect(() => {
		if (url === undefined) return;
		loads.current = 1;
		const gone = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const wait = () => {
			if (gone.signal.aborted || connected) return;
			timer = setTimeout(() => {
				setSilent(url);
				if (page !== undefined) direct.current = "always";
			}, READY_MS);
		};
		let connected = false;
		let asked = false;
		const heard = (event: MessageEvent) => {
			const port = page === undefined || asked ? undefined : asksForPage(event, frame.current);
			if (port !== undefined) {
				asked = true;
				page?.then(
					(html) => {
						if (gone.signal.aborted) return port.close();
						// Written in its place, the page loads once more.
						loads.current += 1;
						port.postMessage(html);
						port.close();
					},
					() => port.close(),
				);
				return;
			}
			if (connected || frame.current === null || !saysReady(event, frame.current)) return;
			connected = true;
			clearTimeout(timer);
			setSilent(undefined);
			setListening(url);
			if (direct.current === "next") direct.current = undefined;
			const place = frame.current.parentElement ?? document.body;
			const look = lookOf(place);
			const link = connect(
				frame.current,
				look,
				(why) => refusal(why),
				(method, input) => answer(method, input),
			);
			const unwatch = watchLook(place, look, link.dress);
			loadFonts(gone.signal, link.lend);
			gone.signal.addEventListener("abort", () => {
				unwatch();
				link.close();
			});
		};
		window.addEventListener("message", heard);
		// How long the page takes to get here is the connection's.
		if (page === undefined) wait();
		else page.then(wait, () => undefined);
		return () => {
			clearTimeout(timer);
			window.removeEventListener("message", heard);
			gone.abort();
		};
	}, [url, page]);
	const framed = () => {
		loads.current -= 1;
		if (loads.current < 0) again();
	};

	return (
		<>
			<div className={styles.bar}>
				<Text className={styles.folder} title={folder}>
					{folder}
				</Text>
				{/* A program that started anew knows nothing of the review the page shows: only the page's own reload helps. */}
				<IconButton aria-label={t("reload")} data-raven-reload="" onClick={again} title={t("reload")}>
					<RefreshIcon />
				</IconButton>
			</div>
			{older ? (
				<div className={styles.said} data-raven-older="" role="status">
					<Text>{t("newer")}</Text>
					<Button data-raven-newer="" hierarchy="secondary" onClick={again}>
						{t("loadNewer")}
					</Button>
				</div>
			) : null}
			{url !== undefined && silent === url ? <Said error={t("silent")} onRetry={again} /> : null}
			{loaded?.kind === "failed" ? <Said error={loaded.error ?? t("pageFailed")} onRetry={again} /> : null}
			<div className={styles.stage}>
				{url === undefined ? null : (
					<iframe
						className={styles.frame}
						data-raven-frame=""
						key={url}
						onLoad={framed}
						ref={frame}
						referrerPolicy="no-referrer"
						// The answer's header sandboxes it too: this holds should a proxy drop it.
						sandbox="allow-scripts allow-forms"
						src={url}
						title={t("frameTitle")}
					/>
				)}
				{loaded?.kind === "failed" || (url !== undefined && (listening === url || silent === url)) ? null : (
					<Opening />
				)}
			</div>
			{question === undefined ? null : <QuestionSheet folder={folder} onClose={answered} question={question} />}
		</>
	);
}

/** The ask to run the repository's own programs, if `input` is one. */
function trustOf(input: unknown): { readonly input: unknown } | undefined {
	return fieldOf(input, "method") === "lsp.trust" ? { input: fieldOf(input, "input") } : undefined;
}

/** What `value` has under `name`, if it is anything with fields: it comes from Raven or its page. */
function fieldOf(value: unknown, name: string): unknown {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined;
}
