import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useId, useMemo } from "react";
import styles from "./board.module.css";
import { DashboardPanels } from "./dashboard-panels.tsx";
import { sampleMessages } from "./dashboard-sample-messages.ts";
import { simulateLayout } from "./dashboard-simulation.ts";
import type { DashboardRecipe } from "./source/dashboard-recipe.ts";

// No live visit to pause: inspection stays entirely inside the sample charts.
const hold = () => {};

export function DashboardSample({ recipe }: { recipe: DashboardRecipe }) {
	const { t } = useMessages(sampleMessages);
	const heading = useId();
	const first = t("series", "A");
	const second = t("series", "B");
	const result = useMemo(() => simulateLayout(recipe, [first, second]), [recipe, first, second]);
	// A draft can remove the focused panel or shorten the window while the preview stays mounted.
	const layout = [recipe.minutes, ...recipe.panels.map((panel) => panel.id)].join("/");
	return (
		<section data-strata-sample="" aria-labelledby={heading} className={styles.stack}>
			<h3 id={heading} className={styles.heading}>
				{t("layout")}
			</h3>
			<p className={styles.secondary}>{t("detail")}</p>
			<DashboardPanels key={layout} recipe={recipe} result={result} hold={hold} />
		</section>
	);
}
