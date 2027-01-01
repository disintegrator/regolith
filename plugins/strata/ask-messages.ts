import { strataPlugin } from "./plugin.ts";

export const askMessages = strataPlugin.messages(
	{
		en: {
			ask: "Ask agent",
			destination: "Session",
			choose: "Choose a session",
			loading: "Checking access…",
			storage: "Can’t save the retry ID on this device. No prompt was sent. Allow browser storage before retrying.",
			none: "No sessions available here.",
			unavailable: "Can’t confirm the audience or your permission to send there.",
			denied: "The request is no longer open or the session’s agent can’t access this evidence. No prompt was sent.",
			audience: (place: string, session: string) => `Main conversation in ${place} · ${session}`,
			roles: (n: number) => `${n} visible access entries. Groups and inherited roles may include more people.`,
			transcript: "Message to the session",
			preview:
				"Session readers can see this message, the reference and any data the agent reads. The reference gives no access. A selection is not a privacy boundary: the whole board is readable. Share a reduced, redacted board to limit disclosure.",
			board: "Visible to board readers",
			boardInfo:
				"The request records the session ID. A new question posts as a comment before delivery. The agent’s answer is a separate post, not its chat transcript.",
			refresh: "Request an updated snapshot",
			refreshHelp: "Supplied data only. This does not reconnect to a source.",
			confirm: "I checked the session, audience and evidence.",
			send: "Send request",
			retry: "Retry same request",
			failed: "Delivery not confirmed. The board may already show your request. Retry here without duplicating it.",
			pending: "Sending request…",
			sent: "Request submitted to Pi. Watch the thread for a reply.",
			close: "Close",
			unnamed: "Unnamed",
		},
		de: {
			ask: "Agenten fragen",
			destination: "Sitzung",
			choose: "Sitzung wählen",
			loading: "Zugriff wird geprüft…",
			storage:
				"Die Anfrage-ID konnte nicht gespeichert werden. Es wurde keine Nachricht gesendet. Bitte erlaube dem Browser das Speichern und versuche es erneut.",
			none: "Hier sind keine Sitzungen verfügbar.",
			unavailable: "Empfängerkreis oder Senderecht konnte nicht geprüft werden.",
			denied:
				"Die Anfrage ist nicht mehr offen oder der Agent hat keinen Zugriff auf die Belege. Es wurde keine Nachricht gesendet.",
			audience: (place: string, session: string) => `Hauptunterhaltung in ${place} · ${session}`,
			roles: (n: number) =>
				`${n} sichtbare Zugriffsregeln. Gruppen und geerbte Rollen können weitere Personen einschließen.`,
			transcript: "Nachricht an die Sitzung",
			preview:
				"Leser der Sitzung sehen Nachricht, Verweis und die vom Agenten gelesenen Daten. Der Verweis gewährt keinen Zugriff. Die Auswahl schränkt die Sicht nicht ein: Der Agent kann das gesamte Board lesen. Teile bei Bedarf ein reduziertes, bereinigtes Board.",
			board: "Für Leser des Boards sichtbar",
			boardInfo:
				"Die Anfrage enthält die Sitzungs-ID. Neue Fragen werden vor dem Senden als Kommentar veröffentlicht. Der Agent antwortet in einem eigenen Beitrag, nicht mit dem Chatverlauf.",
			refresh: "Neuen Schnappschuss anfragen",
			refreshHelp: "Nur bereitgestellte Daten. Es wird keine Quelle verbunden.",
			confirm: "Ich habe Sitzung, Empfängerkreis und Belege geprüft.",
			send: "Anfrage senden",
			retry: "Dieselbe Anfrage erneut senden",
			failed:
				"Zustellung unbestätigt. Die Anfrage kann bereits auf dem Board stehen. Hier ohne Duplikat erneut senden.",
			pending: "Anfrage wird gesendet…",
			sent: "Anfrage an Pi übermittelt. Die Antwort erscheint im Thread.",
			close: "Schließen",
			unnamed: "Ohne Namen",
		},
	},
	"ask",
);
