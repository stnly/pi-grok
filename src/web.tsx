import { defineFacet, type InputOf, Translations } from "@earendil-works/pi-roam/v1";
import type { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import { Stack, Text } from "@earendil-works/elanor-react";
import { ErrorLine, type MakeProps, RowList, type ThingSettingsProps, thingPage, useAction, useMakeState, useMessages } from "@earendil-works/pi-roam/v1/web";
import { SignInForm, SignInResume } from "@earendil-works/pi-roam/v1/web/auth";
import { ModelsRefreshedRow, ModelsRow, PromptCacheSettings } from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import { GROK_PROVIDER_NAME, GROK_SIGN_IN_METHOD, GrokKind, messages } from "./contract.ts";
const STATUS_READ = ["info"] as const;
const SETTINGS_READ = ["info", "models", "modelsRefreshedAt", "promptCache"] as const;
const flow = flowOf(GrokKind);
const OAUTH = [GROK_SIGN_IN_METHOD] as const;
function XaiIcon() {
    return (<svg aria-hidden="true" fill="currentColor" height="1em" viewBox="0 0 40 40" width="1em">
			<path d="M12.4579 15.6036L26.1529 35H20.0656L6.37059 15.6036H12.4579ZM12.4524 26.3764L15.4974 30.6909L12.4551 35H6.36377L12.4524 26.3764ZM33.6365 7.15727V35H28.647V14.2236L33.6365 7.15727ZM33.6365 5L20.0656 24.2205L17.0206 19.9073L27.5451 5H33.6365Z"/>
		</svg>);
}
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
    return (<Stack align="stretch" gap="small">
			<RowList data={{ "data-grok-settings": "" }}>
				<ModelsRow models={models.rows} providerName={info.providerName}/>
				<ModelsRefreshedRow refreshedAt={refreshed} refresh={refresh === undefined
            ? undefined
            : { run: () => void refreshing.run((ctx) => refresh({}, ctx)), pending: refreshing.pending }}/>
				{signIn === undefined ? null : action.pending ? (<Text data-grok-signing-in="">{t("signingIn")}</Text>) : (<SignInForm flow={flow} label={t(info.status === "signedIn" ? "signInAgain" : "signIn")} methods={OAUTH} name={info.providerName} onDone={(attempt) => void action.run((ctx) => signIn({ attempt }, ctx))} press="row"/>)}
			</RowList>
			<ErrorLine text={action.error ?? refreshing.error}/>
			<PromptCacheSettings promptCache={promptCache} provider={thing} set={manage?.setPromptCache}/>
		</Stack>);
}
function GrokMake({ onState, blocked }: MakeProps<InputOf<typeof GrokKind>>) {
    const { t } = useMessages(messages);
    const [done, setDone] = useState<AttemptId | undefined>(undefined);
    useMakeState(onState, () => done === undefined
        ? { kind: "missing", line: t("signInNeeded") }
        : { kind: "ready", input: { attempt: done } }, [done, t]);
    return (<div data-grok-make={blocked ? "blocked" : ""} inert={blocked}>
			<SignInResume value="started-here">
				<SignInForm flow={flow} name={GROK_PROVIDER_NAME} onDone={setDone} onUndone={() => setDone(undefined)} methods={OAUTH} press="choices"/>
			</SignInResume>
		</div>);
}
export default defineFacet((_host, self) => {
    thingPage(self, GrokKind, {
        title: messages.message("kindTitle"),
        icon: XaiIcon,
        views: [],
        configuration: true,
        make: { component: GrokMake },
        status: { component: GrokStatus, read: STATUS_READ },
        settings: { component: GrokSettings, read: SETTINGS_READ } });
    self.contribute(Translations, messages.translations);
});
