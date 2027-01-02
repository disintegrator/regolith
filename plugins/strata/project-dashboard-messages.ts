import { strataPlugin } from "./plugin.ts";

export const projectDashboardMessages = strataPlugin.messages(
	{
		en: {
			lost: "Couldn’t open this dashboard. Check the session and your permissions.",
			back: "Back to evidence",
			title: "Choose a session for this dashboard",
			why: "The session determines which sources you can use. Choosing one won’t start a worker or run a query.",
			loading: "Checking session access…",
			unavailable:
				"This board isn’t available for live access in that session. Check Edit, Preview and Send permissions.",
			empty: "No sessions are available in this project. Open or create a session here first.",
			failed: "Couldn’t list this project’s sessions.",
			current: "Current session",
			search: "Filter sessions",
			none: "No matching sessions.",
			again: "Choose another session",
		},
		de: {
			lost: "Dashboard konnte nicht geöffnet werden. Sitzung und Berechtigungen prüfen.",
			back: "Zurück zu Belegen",
			title: "Sitzung für dieses Dashboard wählen",
			why: "Die Sitzung bestimmt, welche Quellen verfügbar sind. Die Auswahl startet weder einen Worker noch eine Abfrage.",
			loading: "Zugriff auf die Sitzung wird geprüft…",
			unavailable:
				"Kein Live-Zugriff auf dieses Board in dieser Sitzung. Berechtigungen zum Bearbeiten, für die Vorschau und zum Senden prüfen.",
			empty: "In diesem Projekt sind keine Sitzungen verfügbar. Öffne oder erstelle hier zuerst eine Sitzung.",
			failed: "Die Sitzungen dieses Projekts konnten nicht geladen werden.",
			current: "Aktuelle Sitzung",
			search: "Sitzungen filtern",
			none: "Keine passenden Sitzungen.",
			again: "Andere Sitzung wählen",
		},
	},
	"project-dashboard",
);
