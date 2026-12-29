// A session's answer in the thread it works for: Markdown, whole or its first paragraph with the rest a press away, and
// the way to where it was said. Posted as a link alone it has no words, and says where they are.
import { githubTags, MarkdownBlocks, parseBlock } from "@earendil-works/elanor-markdown/core";
import {
	imageLinks,
	MarkdownBlock,
	type MarkdownComponents,
	type MarkdownHeadingProps,
	MarkdownRoot,
} from "@earendil-works/elanor-markdown/react";
import { Button, Heading } from "@earendil-works/elanor-react";
import { useComponent, useLinks, useMessages, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { TranscriptEntryLink, type TranscriptEntryLinkProps } from "@earendil-works/pi-roam/v1/web/transcript";
import * as Predicate from "effect/Predicate";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import styles from "./answer.module.css";
import type { AnswerSpot, Message } from "./contract.ts";
import { useKeepPlace } from "./message-list.tsx";
import { messages } from "./messages.ts";

export function Answer({ message }: { readonly message: Message }) {
	const { t } = useMessages(messages);
	const { answer, audience, cut } = message;
	const text = message.parts.filter(Predicate.isString).join("");
	const alone = text === "";
	const toSession = answer === null ? null : <ToSession answer={answer} needed={alone || cut} />;
	return (
		<div className={styles.answer} data-answer={alone ? "link" : audience === "details" ? "folded" : "whole"}>
			{alone ? (
				<>
					<p className={styles.note}>{t("answerInSession")}</p>
					<div className={styles.foot}>{toSession}</div>
				</>
			) : (
				<AnswerText
					end={cut ? <p className={styles.note}>{t("answerCut")}</p> : null}
					foot={toSession}
					folds={audience === "details"}
					text={text}
				/>
			)}
		</div>
	);
}

function AnswerText({
	text,
	folds,
	end,
	foot,
}: {
	readonly text: string;
	readonly folds: boolean;
	/** What stands under the last of its words. */
	readonly end: ReactNode;
	/** What stands beside the button that unfolds it: on its line, so that nothing moves as it comes. */
	readonly foot: ReactNode;
}) {
	const { t } = useMessages(messages);
	const blocks = useMemo(() => {
		const { settled, open } = new MarkdownBlocks({ allowedTags: githubTags }).update(text);
		return [...settled, ...open];
	}, [text]);
	const opening = useMemo(() => (folds ? openingOf(blocks) : blocks.length), [blocks, folds]);
	const [open, setOpen] = useState(false);
	const keepPlace = useKeepPlace();
	const whole = useRef<HTMLDivElement>(null);
	const rest = useRef<HTMLSpanElement>(null);
	const toggled = useRef(false);
	useEffect(() => {
		if (!toggled.current) return;
		toggled.current = false;
		// On to what has just come, for the keys and a screen reader; back to its start once it is folded again.
		if (open) rest.current?.focus({ preventScroll: true });
		else whole.current?.scrollIntoView({ block: "nearest" });
	}, [open]);
	const draw = (some: typeof blocks) => some.map((block) => <MarkdownBlock block={block} key={block.start} />);
	return (
		<>
			<div className={styles.text} ref={whole}>
				<MarkdownRoot allowedTags={githubTags} breaks components={COMPONENTS}>
					{draw(blocks.slice(0, opening))}
					{open ? (
						<>
							<span className={styles.rest} ref={rest} tabIndex={-1} />
							{draw(blocks.slice(opening))}
						</>
					) : null}
				</MarkdownRoot>
			</div>
			{opening === blocks.length || open ? end : null}
			<div className={styles.foot}>
				{opening === blocks.length ? null : (
					<Button
						aria-expanded={open}
						className={styles.fold}
						data-answer-fold=""
						density="compact"
						hierarchy="tertiary"
						onClick={() => {
							keepPlace();
							toggled.current = true;
							setOpen(!open);
						}}
					>
						{t(open ? "showLess" : "showMore")}
					</Button>
				)}
				{foot}
			</div>
		</>
	);
}

/** How many of `blocks` show while an answer is folded: up to its first paragraph, else the first block. */
export function openingOf(blocks: readonly Parameters<typeof parseBlock>[0][]): number {
	const first = blocks.findIndex((block) => parseBlock(block).nodes.some(({ type }) => type === "paragraph"));
	return Math.min(first === -1 ? 1 : first + 1, blocks.length);
}

const NOTHING = [] as const;

/** To the answer where it was given, for whoever may open the session; `needed`: the others are told they can't. */
function ToSession({ answer, needed }: { readonly answer: AnswerSpot; readonly needed: boolean }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const { session, conversation, entry } = answer;
	const held = useWorkspace(session, NOTHING);
	const toEntry = useComponent(TranscriptEntryLink) !== undefined;
	if (held.kind === "unavailable") return needed ? <p className={styles.note}>{t("sessionUnavailable")}</p> : null;
	if (held.kind !== "ready") return null;
	const link = (href: string) => (
		<a className={styles.link} data-answer-link="" href={href}>
			{t("openAnswer")}
		</a>
	);
	if (!toEntry) return link(links.href({ kind: "workspace", workspace: session }, { kind: "app", app: CodingApp }));
	return (
		<TranscriptEntryLink
			conversation={conversation}
			entry={entry as TranscriptEntryLinkProps["entry"]}
			session={session}
		>
			{link}
		</TranscriptEntryLink>
	);
}

/** Below the thread's own heading. */
const LEVEL = { 1: 3, 2: 4, 3: 5, 4: 6, 5: 6, 6: 6 } as const;
const SIZE = { 1: 5, 2: 6, 3: 6, 4: 6, 5: 6, 6: 6 } as const;

function AnswerHeading({ depth, children }: MarkdownHeadingProps) {
	return (
		<Heading dir="auto" level={LEVEL[depth]} size={SIZE[depth]}>
			{children}
		</Heading>
	);
}

/** Pictures as links: showing a channel asks no other server for anything. */
const COMPONENTS: Partial<MarkdownComponents> = { ...imageLinks, heading: AnswerHeading };
