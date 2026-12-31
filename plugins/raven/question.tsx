// What Pi asks the person before something Raven's page asked for happens. It is drawn by Pi, outside the frame, so
// nothing in the frame can press its button.
import { ConfirmSheet, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { Context } from "@earendil-works/pi-roam/v1";
import { useRef } from "react";
import { messages } from "./messages.ts";
import type { Preview, Proposal } from "./own.ts";
import styles from "./raven.module.css";

export type Question = (
	| { readonly kind: "send"; readonly decision: Proposal["decision"]; readonly preview: Preview }
	| { readonly kind: "trust"; readonly allowed: boolean }
) & {
	/** Does it, once the person said so; answers what the frame gets to know. */
	readonly act: (ctx: Context) => Promise<unknown>;
	readonly done: (result: unknown) => void;
	/** Not done, in words for the frame. */
	readonly refused: (why: string) => void;
};

export function QuestionSheet({
	question,
	folder,
	onClose,
}: {
	readonly question: Question;
	readonly folder: string;
	readonly onClose: () => void;
}) {
	const { t } = useMessages(messages);
	const tried = useRef(false);
	const words = wordsOf(question);
	return (
		<ConfirmSheet
			act={t(words.act)}
			danger={question.kind === "trust" && question.allowed}
			data={{ "data-raven-confirm": question.kind }}
			onClose={() => {
				// Does nothing where it was done.
				question.refused(t(tried.current ? words.unsure : words.refused));
				onClose();
			}}
			onConfirm={async (ctx) => {
				tried.current = true;
				question.done(await question.act(ctx));
			}}
			text={words.text === "sendText" ? t(words.text) : t(words.text, folder)}
			title={t(words.title)}
		>
			{question.kind === "send" ? (
				<pre className={styles.preview} data-raven-preview="" tabIndex={0}>
					{question.preview.text}
				</pre>
			) : null}
		</ConfirmSheet>
	);
}

function wordsOf(question: Question) {
	if (question.kind === "send") {
		const approves = question.decision === "approved";
		return {
			title: approves ? "approveTitle" : "sendTitle",
			text: "sendText",
			act: approves ? "approve" : "send",
			refused: "notSent",
			unsure: "unsure",
		} as const;
	}
	return question.allowed
		? ({
				title: "trustTitle",
				text: "trustText",
				act: "trust",
				refused: "notAllowed",
				unsure: "notAllowed",
			} as const)
		: ({
				title: "distrustTitle",
				text: "distrustText",
				act: "distrust",
				refused: "stillAllowed",
				unsure: "stillAllowed",
			} as const);
}
