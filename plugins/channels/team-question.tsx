// A question a team asks at the end of its thread: what it would do itself, and answers to press. A press sends the label
// as the person's own message, which is all there is to it, so nothing asks again.
import { Button } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import { ErrorLine, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { Question } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./offered-actions.module.css";

/** Answers `question` with option `option`. */
export type AnswerIt = (question: Question, option: string, ctx: Context) => Promise<unknown>;

export function TeamQuestion({
	question,
	answer,
}: {
	readonly question: Question;
	/** Left out: the reader may not write here. */
	readonly answer: AnswerIt | undefined;
}) {
	const { t } = useMessages(messages);
	const action = useAction();
	const { text, recommendation, options, state, answeredBy, option } = question;
	const chosen = options.find(({ id }) => id === option);
	const by = answeredBy?.name ?? "";
	return (
		<div className={styles.question} data-team-question={state}>
			<p className={styles.asked}>{text}</p>
			{recommendation === "" ? null : <p className={styles.recommended}>{recommendation}</p>}
			{state === "open" ? (
				<>
					{options.length === 0 ? null : (
						<ul aria-label={t("answerOptions")} className={styles.buttons}>
							{options.map(({ id, label }) => (
								<li className={styles.item} key={id}>
									<Button
										className={styles.button}
										data-team-option={id}
										// One at a time: a second one could only come too late.
										disabled={answer === undefined || action.pending}
										hierarchy="secondary"
										onClick={() => void action.run((ctx) => answer!(question, id, ctx))}
									>
										{label}
									</Button>
								</li>
							))}
						</ul>
					)}
					<p className={styles.note}>
						{t(answer === undefined ? "mayNotAnswer" : options.length === 0 ? "replyBelow" : "orReply")}
					</p>
				</>
			) : (
				<p className={styles.note}>
					{state === "closed"
						? t("noAnswerNeeded")
						: chosen === undefined
							? t("answeredInWords", by)
							: t("answeredWith", by, chosen.label)}
				</p>
			)}
			<ErrorLine text={action.error} />
		</div>
	);
}
