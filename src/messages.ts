import { piGrokPlugin } from "./plugin.ts";

export const messages = piGrokPlugin.messages({
	en: {
		kindTitle: "xAI (SuperGrok Subscription)",
		signInLabel: "Sign in with SuperGrok or X Premium",
		signInNeeded: "Sign in to xAI",
		notSignedIn: "Sign in to xAI first",
		signInOnly: "xAI OAuth has no API key sign-in; sign in instead",
		refreshFailed: "Could not refresh the xAI model list",
		signedIn: "Signed in with SuperGrok or X Premium",
		signedOut: "Sign in needed",
	},
});
