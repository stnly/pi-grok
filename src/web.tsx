import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import { Stack, Text } from "@earendil-works/elanor-react";
import {
	AutoAwesomeIcon,
	ErrorLine,
	RowList,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { SignInForm } from "@earendil-works/pi-roam/v1/web/auth";
import { ModelsRefreshedRow, ModelsRow, PromptCacheSettings } from "@earendil-works/pi-roam/v1/web/providers";
import { GROK_SIGN_IN_METHOD, GrokKind } from "./contract.ts";
import { messages } from "./messages.ts";

const STATUS_READ = ["info"] as const;
const SETTINGS_READ = ["info", "models", "modelsRefreshedAt", "promptCache"] as const;
const flow = flowOf(GrokKind);
const OAUTH = [GROK_SIGN_IN_METHOD] as const;

function GrokStatus({ held }: ThingSettingsProps<typeof GrokKind, typeof STATUS_READ>) {
	const { t } = useMessages(messages);
	const status = held.data.info.status;
	return <Text data-grok-status={status}>{t(status === "signedIn" ? "signedIn" : "signedOut")}</Text>;
}

function GrokSettings({ thing, held, readOnly }: ThingSettingsProps<typeof GrokKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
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
				{signIn === undefined ? null : action.pending ? (
					<Text data-grok-signing-in="">{t("signingIn")}</Text>
				) : (
					<SignInForm
						flow={flow}
						label={t(info.status === "signedIn" ? "signInAgain" : "signIn")}
						methods={OAUTH}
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
		icon: AutoAwesomeIcon,
		views: [],
		status: { component: GrokStatus, read: STATUS_READ },
		settings: { component: GrokSettings, read: SETTINGS_READ },
	});
	self.contribute(Translations, messages.translations);
});
