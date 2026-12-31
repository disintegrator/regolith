import { petPlugin } from "./plugin.ts";
import { en, de } from "./view-messages.ts";

export const messages = petPlugin.messages({
	en: {
		kindTitle: "Pet",
		view: "Garden",
		tickRead: "Visit",
		tickWrite: "Care",
		careUnavailable: "Your pet can’t do that right now. Check its needs and try again.",
		...en,
	},
	de: {
		kindTitle: "Haustier",
		view: "Garten",
		tickRead: "Besuchen",
		tickWrite: "Pflegen",
		careUnavailable: "Das geht gerade nicht. Schau nach, was dein Haustier braucht, und versuche es erneut.",
		...de,
	},
});
