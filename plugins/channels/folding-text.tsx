// Markdown that an agent wrote, whole or its first paragraph with the rest a press away: an answer, or an agent's post.
import { githubTags, MarkdownBlocks, parseBlock } from "@earendil-works/elanor-markdown/core";
import {
	imageLinks,
	MarkdownBlock,
	type MarkdownComponents,
	type MarkdownHeadingProps,
	MarkdownRoot,
} from "@earendil-works/elanor-markdown/react";
import { Button, Heading } from "@earendil-works/elanor-react";
import { ExpandLessIcon, ExpandMoreIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import styles from "./answer.module.css";
import { useKeepPlace } from "./message-list.tsx";
import { messages } from "./messages.ts";

export function FoldingText({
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
						iconEnd={open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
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

/** How many of `blocks` show while a text is folded: up to its first paragraph, else the first block. */
export function openingOf(blocks: readonly Parameters<typeof parseBlock>[0][]): number {
	const first = blocks.findIndex((block) => parseBlock(block).nodes.some(({ type }) => type === "paragraph"));
	return Math.min(first === -1 ? 1 : first + 1, blocks.length);
}

/** Below the thread's own heading. */
const LEVEL = { 1: 3, 2: 4, 3: 5, 4: 6, 5: 6, 6: 6 } as const;
const SIZE = { 1: 5, 2: 6, 3: 6, 4: 6, 5: 6, 6: 6 } as const;

function TextHeading({ depth, children }: MarkdownHeadingProps) {
	return (
		<Heading dir="auto" level={LEVEL[depth]} size={SIZE[depth]}>
			{children}
		</Heading>
	);
}

/** Pictures as links: showing a channel asks no other server for anything. */
const COMPONENTS: Partial<MarkdownComponents> = { ...imageLinks, heading: TextHeading };
