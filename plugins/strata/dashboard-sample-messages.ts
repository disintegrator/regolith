import { strataPlugin } from "./plugin.ts";

export const sampleMessages = strataPlugin.messages(
	{
		en: {
			layout: "Simulated layout",
			detail: "These values, gaps and times are invented. This preview runs no queries and does not refresh.",
			series: (name: string) => `Simulated ${name}`,
		},
		de: {
			layout: "Simuliertes Layout",
			detail:
				"Werte, Lücken und Zeiten sind erfunden. Diese Vorschau führt keine Abfragen aus und aktualisiert sich nicht.",
			series: (name: string) => `Simulation ${name}`,
		},
	},
	"dashboard-sample",
);
