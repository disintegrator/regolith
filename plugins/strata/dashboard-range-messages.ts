import { strataPlugin } from "./plugin.ts";

export const dashboardRangeMessages = strataPlugin.messages(
	{
		en: {
			range: "Time range",
			duration: "Duration",
			minutes: (n: number) => `${n} min`,
			ending: "Range end",
			latest: "Latest",
			specific: "At time",
			end: "End (UTC)",
			read: "Show range",
			invalid: "Choose a whole UTC minute within the past 30 days, no later than the last complete minute.",
			once: "One read. Live refresh pauses.",
			off: "One read. Live refresh stays off.",
			live: "Return to live",
			discard: "Discard range",
		},
		de: {
			range: "Zeitraum",
			duration: "Dauer",
			minutes: (n: number) => `${n} Min.`,
			ending: "Zeitraumende",
			latest: "Aktuell",
			specific: "Zeitpunkt",
			end: "Ende (UTC)",
			read: "Zeitraum anzeigen",
			invalid:
				"Eine volle UTC-Minute der letzten 30 Tage wählen, spätestens das Ende der letzten abgeschlossenen Minute.",
			once: "Ein Abruf. Live-Aktualisierung pausiert.",
			off: "Ein Abruf. Live-Aktualisierung bleibt aus.",
			live: "Zurück zu Live",
			discard: "Zeitraum verwerfen",
		},
	},
	"dashboard-range",
);
