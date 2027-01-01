import { strataPlugin } from "./plugin.ts";
export const plotMessages = strataPlugin.messages(
	{
		en: {
			bucket: (aggregation: string, step: string) => `${aggregation} every ${step}`,
			firstPeak: (first: string, peak: string) => `First ${first} → peak ${peak}`,
			latestValue: (value: string) => `Latest: ${value}`,
		},
		de: {
			bucket: (aggregation: string, step: string) => `${aggregation} alle ${step}`,
			firstPeak: (first: string, peak: string) => `Startwert ${first} → Höchstwert ${peak}`,
			latestValue: (value: string) => `Letzter Wert: ${value}`,
		},
	},
	"plot",
);
