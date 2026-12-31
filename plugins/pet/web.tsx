import { Button } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	AutoAwesomeIcon,
	ConfirmSheet,
	ErrorLine,
	locatedThing,
	type Target,
	thingPage,
	type ThingViewProps,
	useAction,
	useLocate,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useMemo, useState } from "react";
import { pet, petView } from "./contract.ts";
import { type Action, canCare, mood, playDamage, project, stage, type State } from "./game.ts";
import { Garden, Sprite } from "./garden.tsx";
import { messages } from "./messages.ts";
import styles from "./pet.module.css";

export default defineFacet((_host, self) => {
	thingPage(self, pet, {
		title: messages.message("kindTitle"),
		icon: AutoAwesomeIcon,
		views: [{ id: petView, title: messages.message("view"), area: "main", component: PetScreen, read: ["snapshot"] }],
	});
	self.contribute(Translations, messages.translations);
});

const answers = { feed: "fed", play: "played", wash: "washed", sleep: "slept", wake: "woke" } as const;
const needs = ["food", "joy", "hygiene", "energy", "health", "growth"] as const;
const colors = {
	health: "#d95483",
	food: "#eb6868",
	joy: "#e7ab32",
	hygiene: "#469ddd",
	energy: "#4dba84",
	growth: "#9a77dc",
};

function Meter({ name, value }: { name: keyof typeof colors; value: number }) {
	const { t } = useMessages(messages);
	const rounded = value > 0 ? Math.max(1, Math.round(value)) : 0;
	return (
		<div className={styles.need}>
			<div className={styles.row}>
				<span>{t(name)}</span>
				<strong>{rounded}%</strong>
			</div>
			<div
				role="meter"
				aria-label={t(name)}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={rounded}
				className={styles.track}
			>
				<div style={{ width: `${rounded}%`, backgroundColor: colors[name] }} />
			</div>
		</div>
	);
}

function unavailable(state: State, action: Action) {
	if (canCare(state, action)) return;
	if (state.sleeping) return "asleep";
	if (action === "feed") return "full";
	if (action === "wash") return "clean";
	return;
}

function PetScreen({ workspace, thing, held }: ThingViewProps<typeof pet, ["snapshot"]>) {
	const target = useMemo<Target>(() => ({ kind: "thing", workspace, thing }), [workspace, thing]);
	const at = useLocate(target);
	const { t } = useMessages(messages);
	const name = (at.kind === "ready" ? locatedThing(at)?.name : undefined) || t("kindTitle");
	const write = held.can.write;
	const request = useAction(held);
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const refresh = () => setNow(Date.now());
		const timer = setInterval(refresh, 15000);
		document.addEventListener("visibilitychange", refresh);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, []);
	const state = project(held.data.snapshot, now);
	const dead = state.health <= 0;
	const face = dead ? "memorial" : mood(state);
	const damage = canCare(state, "play") ? playDamage(state) : 0;
	const fatal = !dead && damage >= state.health;
	const [confirming, setConfirming] = useState(false);
	const risk = damage ? [t("risk", damage), fatal && t("fatal")].filter(Boolean).join(" ") : undefined;
	const declining = state.food <= 0 || (!state.sleeping && state.energy <= 0);
	const growth = stage(state);
	const [reaction, setReaction] = useState<Action>();
	useEffect(() => {
		if (!reaction) return;
		const timer = setTimeout(() => setReaction(undefined), 2200);
		return () => clearTimeout(timer);
	}, [reaction]);
	const care = async (action: Action) => {
		if (!write) return;
		setReaction(undefined);
		if (action === "play" && fatal) {
			setConfirming(true);
			return;
		}
		const result = await request.run((ctx) => write.care({ action }, ctx));
		if (result.kind === "done" && !(action === "play" && damage)) setReaction(action);
	};
	const actions: Action[] = ["feed", "play", "wash", state.sleeping ? "wake" : "sleep"];

	function status() {
		if (!write) return t("watching");
		if (request.pending) return t("caring");
		if (reaction) return t(answers[reaction]);
		return state.sleeping ? t("asleep") : null;
	}
	return (
		<div className={styles.page}>
			<div className={styles.card}>
				<div className={styles.row}>
					<strong className={styles.name}>{name}</strong>
					<span>{t(growth)}</span>
				</div>
				<Garden face={face} growth={growth} reaction={reaction} />
				{dead ? (
					<div role="status" className={styles.memorial}>
						<strong>{t("memorial")}</strong>
						<div>{t("died", name)}</div>
						<div>{t("newPet")}</div>
					</div>
				) : (
					<>
						<div className={styles.row} role="status">
							<strong>{t(face)}</strong>
							<span className={styles.note}>{status()}</span>
						</div>
						<div className={styles.needs}>
							{needs.map((key) => (
								<Meter key={key} name={key} value={state[key]} />
							))}
						</div>
						<div className={styles.guide} role="status">
							<div>
								{state.grace ? t("grace") : declining ? <strong>{t("declining")}</strong> : t("neglect")}{" "}
								{t("recover")}
							</div>
							{risk && <strong className={fatal ? styles.fatal : styles.warning}>{risk}</strong>}
						</div>
						<div className={styles.controls}>
							{actions.map((action) => {
								const reason = !write ? "watching" : unavailable(state, action);
								const title = reason ? t(reason) : action === "play" ? risk : undefined;
								return (
									<Button
										key={action === "wake" ? "sleep" : action}
										hierarchy="secondary"
										disabled={request.pending || !!reason}
										title={title}
										aria-description={title}
										onClick={() => void care(action)}
										iconStart={<Sprite action={action} />}
									>
										{t(action)}
									</Button>
								);
							})}
						</div>
						<ErrorLine text={request.error} />
						{confirming && fatal && write && (
							<ConfirmSheet
								danger
								act={t("confirmAct")}
								title={t("confirmTitle")}
								text={t("confirmText", name)}
								onClose={() => setConfirming(false)}
								onConfirm={async (ctx) => {
									await write.care({ action: "play", confirmDeath: true }, ctx);
								}}
							/>
						)}
					</>
				)}
			</div>
		</div>
	);
}
