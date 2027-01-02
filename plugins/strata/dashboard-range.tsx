import { SegmentedControl } from "@earendil-works/elanor-react";
import { epochOf, type EpochMs } from "@earendil-works/pi-roam/v1";
import { CalendarMonthIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useId, useState } from "react";
import { Action } from "./action.tsx";
import { dashboardRangeMessages } from "./dashboard-range-messages.ts";
import styles from "./dashboard-range.module.css";
import { dashboardRangeEnd } from "./source/dashboard-args.ts";
import type { DashboardRecipe } from "./source/dashboard-recipe.ts";

type Minutes = DashboardRecipe["minutes"];
const minute = 60000;
const past = 30 * 24 * 60 * minute;
const aligned = (now: number) => Math.floor(now / minute) * minute;
const field = (instant: number) => new Date(instant).toISOString().slice(0, 16);

// datetime-local supplies wall-clock fields. Interpret those fields in UTC, not the
// browser timezone. Neither invalid fields nor an empty date can mean “latest”.
function parseEnd(text: string, now: number) {
	const end = Date.parse(`${text}:00Z`);
	const max = aligned(now);
	return dashboardRangeEnd(end, max) && field(end) === text ? epochOf(end) : undefined;
}

export function DashboardRange({
	initial,
	enabled,
	disabled,
	now,
	read,
}: {
	initial: Minutes;
	enabled: boolean;
	disabled: boolean;
	now: () => number;
	read: (minutes: Minutes, to: EpochMs | null) => void;
}) {
	const { t } = useMessages(dashboardRangeMessages);
	const [minutes, setMinutes] = useState(initial);
	const [end, setEnd] = useState<string>();
	const hint = useId();
	const max = aligned(now());
	const invalid = end !== undefined && parseEnd(end, max) === undefined;
	const submit = () => {
		if (disabled) return;
		const to = end === undefined ? null : parseEnd(end, now());
		if (to !== undefined) read(minutes, to);
	};
	return (
		<div role="group" aria-label={t("range")} className={styles.range}>
			<SegmentedControl.Root
				aria-label={t("duration")}
				disabled={disabled}
				density="compact"
				value={[String(minutes)]}
				onValueChange={([choice]) => {
					if (choice) setMinutes(choice === "15" ? 15 : choice === "30" ? 30 : 60);
				}}
			>
				{([15, 30, 60] as const).map((value) => (
					<SegmentedControl.Item key={value} value={String(value)}>
						{t("minutes", value)}
					</SegmentedControl.Item>
				))}
			</SegmentedControl.Root>
			<SegmentedControl.Root<"latest" | "at">
				aria-label={t("ending")}
				disabled={disabled}
				density="compact"
				value={[end === undefined ? "latest" : "at"]}
				onValueChange={([choice]) => {
					if (choice) setEnd(choice === "latest" ? undefined : field(aligned(now())));
				}}
			>
				<SegmentedControl.Item value="latest">{t("latest")}</SegmentedControl.Item>
				<SegmentedControl.Item value="at">{t("specific")}</SegmentedControl.Item>
			</SegmentedControl.Root>
			{end !== undefined && (
				<label className={styles.end}>
					{t("end")}
					<input
						data-sensitive=""
						type="datetime-local"
						dir="ltr"
						disabled={disabled}
						required
						step={60}
						min={field(max - past)}
						max={field(max)}
						value={end}
						aria-invalid={invalid}
						aria-describedby={hint}
						onChange={(event) => setEnd(event.currentTarget.value)}
					/>
				</label>
			)}
			<Action label={t("read")} onClick={submit} disabled={disabled || invalid} aria-describedby={hint}>
				<CalendarMonthIcon />
			</Action>
			<span id={hint} role={invalid ? "alert" : undefined}>
				{t(invalid ? "invalid" : enabled ? "once" : "off")}
			</span>
		</div>
	);
}
