import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import { Stack, Text } from "@earendil-works/elanor-react";
import {
	ErrorLine,
	RowList,
	type ThingSettingsProps,
	useAction,
	thingPage,
} from "@earendil-works/pi-roam/v1/web";
import { SignInForm } from "@earendil-works/pi-roam/v1/web/auth";
import { ModelsRefreshedRow, ModelsRow, PromptCacheSettings } from "@earendil-works/pi-roam/v1/web/providers";
import { GrokKind } from "./contract.ts";
import { messages } from "./messages.ts";

const STATUS_READ = ["info"] as const;
const SETTINGS_READ = ["info", "models", "modelsRefreshedAt", "promptCache"] as const;
const flow = flowOf(GrokKind);

function GrokIcon() {
	return (
		<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
			<path fill="currentColor" d="M4 4h16v16H4z" />
		</svg>
	);
}

function GrokStatus({ held }: ThingSettingsProps<typeof GrokKind, typeof STATUS_READ>) {
	const status = held.data.info.status;
	return <Text data-grok-status={status}>{status === "signedIn" ? "Signed in with SuperGrok or X Premium" : "Sign in needed"}</Text>;
}

function GrokSettings({ thing, held, readOnly }: ThingSettingsProps<typeof GrokKind, typeof SETTINGS_READ>) {
	const { info, models, modelsRefreshedAt: refreshed, promptCache } = held.data;
	const manage = readOnly ? undefined : held.can.manage;
	const signIn = manage?.signInAgain;
	const refresh = manage?.refreshModels;
	const action = useAction(manage);
	const refreshing = useAction(manage);
	return (
		<Stack align="stretch" gap="small">
			<RowList data={{ "data-grok-settings": "" }}>
				<ModelsRow models={models.rows} providerName={info.providerName} />
				<ModelsRefreshedRow
					refreshedAt={refreshed}
					refresh={
						refresh === undefined
							? undefined
							: { run: () => void refreshing.run((ctx) => refresh({}, ctx)), pending: refreshing.pending }
					}
				/>
				{signIn === undefined ? null : (
					<SignInForm
						flow={flow}
						label={info.status === "signedIn" ? "Sign in again" : "Sign in"}
						name={info.providerName}
						onDone={(attempt) => void action.run((ctx) => signIn({ attempt }, ctx))}
						press="row"
					/>
				)}
			</RowList>
			<ErrorLine text={action.error ?? refreshing.error} />
			<PromptCacheSettings
				promptCache={promptCache}
				provider={thing}
				set={manage?.setPromptCache}
			/>
		</Stack>
	);
}

export default defineFacet((_host, self) => {
	thingPage(self, GrokKind, {
		title: messages.message("kindTitle"),
		icon: GrokIcon,
		views: [],
		status: { component: GrokStatus, read: STATUS_READ },
		settings: { component: GrokSettings, read: SETTINGS_READ },
	});
	self.contribute(Translations, messages.translations);
});
