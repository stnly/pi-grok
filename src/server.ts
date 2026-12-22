import {
	bool,
	type Ctx,
	defineFacet,
	type EpochMs,
	invalid,
	type JsonValue,
	method,
	nul,
	obj,
	type PiRoamPrincipal,
	PluginError,
	type Problem,
	type Reference,
	str,
	union,
	query,
} from "@earendil-works/pi-roam/v1";
import { flowOf, type FlowName } from "@earendil-works/pi-roam/v1/auth";
import { CredentialFlows, saveSignInCredential, type CredentialFlow } from "@earendil-works/pi-roam/v1/server/auth";
import {
	ModelDefinitions,
	ModelRows,
	modelDefinition,
	modelRows,
	setPromptCache,
} from "@earendil-works/pi-roam/v1/server/providers";
import { Secrets, valueUnavailable, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	DEFAULT_PROMPT_CACHE,
	type ModelInfo,
	type ModelProviderInfo,
	ModelsRefreshedAt,
	PromptCache,
	ProviderId,
} from "@earendil-works/pi-roam/v1/providers";
import {
	CLI_PROXY_BASE_URL,
	applyDiscoveredModels,
	onCatalogUpdated,
	refreshCatalogNow,
	resolveModels,
	triggerDiscovery,
} from "../models.js";
import { loginDeviceCode, refresh as refreshOAuth } from "../oauth.js";
import { GROK_PROVIDER, GROK_PROVIDER_NAME, GrokKind, grokModel, grokModelInfo } from "./contract.ts";
import { messages } from "./messages.ts";
import { piGrokPlugin } from "./plugin.ts";

const ERROR_CODE = piGrokPlugin.id("problem");

function grokError(message: Problem["message"], details: string): PluginError {
	const problem: Problem = { message, details };
	return new PluginError(ERROR_CODE, details === "" ? `pi-grok: ${message.key}` : `pi-grok: ${message.key}: ${details}`, problem);
}

interface GrokCredential {
	access: string;
	refresh: string;
	expires: number;
	[key: string]: unknown;
}

const Credentials = piGrokPlugin.table("credentials", {
	version: 1,
	columns: { provider: ProviderId, token: str() },
	key: ["provider"],
});

const GrokStore = piGrokPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		signedIn: bool(),
		token: method(obj({ provider: ProviderId }), union([str(), nul()])),
		setToken: method(obj({ provider: ProviderId, token: str() }), nul()),
		clearToken: method(obj({ provider: ProviderId }), nul()),
	},
});

const CatalogState = piGrokPlugin.local("catalog", {
	version: 1,
	params: {},
	members: {
		rows: ModelRows,
		refreshedAt: ModelsRefreshedAt,
		refresh: method(obj({ token: str() }), nul()),
	},
});

const PromptCacheValue = piGrokPlugin.thingValue(GrokKind, "prompt-cache", {
	version: 1,
	schema: PromptCache,
	empty: DEFAULT_PROMPT_CACHE,
});

const flow: FlowName = flowOf(GrokKind);

function grokRows(): ModelInfo[] {
	return applyDiscoveredModels(resolveModels()).map(grokModelInfo);
}

async function readCredential(
	secrets: Reference<typeof Secrets>,
	provider: ProviderId,
	token: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<GrokCredential> {
	let raw = "";
	try {
		await withSecret(
			secrets,
			{ thing: provider, token },
			(bytes) => {
				raw = new TextDecoder().decode(bytes);
			},
			ctx,
		);
	} catch (error) {
		if (valueUnavailable(error)) throw grokError(messages.message("notSignedIn"), "");
		throw error;
	}
	try {
		const parsed = JSON.parse(raw) as Partial<GrokCredential>;
		if (typeof parsed.access !== "string" || typeof parsed.refresh !== "string" || typeof parsed.expires !== "number") {
			throw new Error("stored credential is incomplete");
		}
		return parsed as GrokCredential;
	} catch (error) {
		throw grokError(messages.message("notSignedIn"), error instanceof Error ? error.message : String(error));
	}
}

async function freshCredential(
	secrets: Reference<typeof Secrets>,
	provider: ProviderId,
	token: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<GrokCredential> {
	let credential = await readCredential(secrets, provider, token, ctx);
	if (credential.expires > Date.now() + 5 * 60 * 1000) return credential;
	let refreshed: GrokCredential;
	try {
		refreshed = (await refreshOAuth(credential as never)) as unknown as GrokCredential;
	} catch (error) {
		throw grokError(messages.message("refreshFailed"), error instanceof Error ? error.message : String(error));
	}
	const bytes = new TextEncoder().encode(JSON.stringify(refreshed));
	try {
		await secrets.replace({ thing: provider, token, value: bytes }, ctx);
	} finally {
		bytes.fill(0);
	}
	return refreshed;
}

const GrokFlow: CredentialFlow = {
	flow,
	methods: [{ method: "oauth", label: messages.message("signInLabel") }],
	failures: "own",
	run: async (interaction, { method }) => {
		if (method !== "oauth") throw new Error(`pi-grok: xAI has no sign-in by ${method}`);
		const callbacks = {
			signal: interaction.signal,
			onAuth: (info: { url: string; instructions?: string }) =>
				interaction.notify({ type: "auth_url", url: info.url, instructions: info.instructions }),
			onDeviceCode: (info: {
				userCode: string;
				verificationUri: string;
				intervalSeconds?: number;
				expiresInSeconds?: number;
			}) =>
				interaction.notify({
					type: "device_code",
					userCode: info.userCode,
					verificationUri: info.verificationUri,
					intervalSeconds: info.intervalSeconds,
					expiresInSeconds: info.expiresInSeconds,
				}),
			onManualCodeInput: () =>
				interaction.prompt({ type: "manual_code", message: "Paste the code from xAI" }),
		};
		const credential = await loginDeviceCode(callbacks as never);
		return credential as unknown as JsonValue;
	},
};

export default defineFacet((host, self) => {
	self.contribute(CredentialFlows, [GrokFlow]);

	host.serve(GrokStore, (_params, own) => {
		const rows = own.table(Credentials);
		const signedInSource = own.writable(false);
		const signedIn = own.derive([signedInSource], ([value]) => value);
		own.open(
			async (ctx) => {
				let found = false;
				for await (const _row of rows.rows(query(Credentials), ctx)) {
					found = true;
					break;
				}
				signedInSource.set(found);
			},
			() => {},
		);
		return {
			signedIn,
			token: async ({ provider }: { provider: ProviderId }, ctx: Ctx<PiRoamPrincipal>) =>
				(await rows.get({ provider }, ctx))?.token ?? null,
			setToken: ({ provider, token }: { provider: ProviderId; token: string }, ctx: Ctx<PiRoamPrincipal>) =>
				own.tx(async (tx) => {
					tx.put(rows, { provider, token });
					return null;
				}, ctx).then(() => {
					signedInSource.set(true);
					return null;
				}),
			clearToken: ({ provider }: { provider: ProviderId }, ctx: Ctx<PiRoamPrincipal>) =>
				own.tx(async (tx) => {
					tx.delete(rows, { provider });
					return null;
				}, ctx).then(() => {
					signedInSource.set(false);
					return null;
				}),
		};
	});

	host.serve(CatalogState, (_params, own) => {
		const rowsSource = own.writable<ModelInfo[]>(grokRows());
		const refreshedSource = own.writable<ModelsRefreshedAt>({ kind: "never" });
		const rows = own.derive([rowsSource], ([list]) => list);
		const refreshedAt = own.derive([refreshedSource], ([value]) => value);
		onCatalogUpdated(() => {
			rowsSource.set(grokRows());
			refreshedSource.set({ kind: "refreshed", at: Date.now() as EpochMs });
		});
		return {
			rows: modelRows(own, rows),
			refreshedAt,
			refresh: async ({ token }: { token: string }, ctx: Ctx<PiRoamPrincipal>) => {
				const models = await refreshCatalogNow(token, ctx.abortSignal);
				rowsSource.set(models.map(grokModelInfo));
				refreshedSource.set({ kind: "refreshed", at: Date.now() as EpochMs });
				return null;
			},
		};
	});

	thingServer(host, GrokKind, {
		values: [PromptCacheValue],
		implement: ({ thing: provider, caller, self: object }) => {
			const store = object.get(GrokStore, {});
			const catalog = object.get(CatalogState, {});
			const promptCache = PromptCacheValue.at(object, provider);
			return {
				info: object.derive(
					[store.signedIn],
					([signedIn]): ModelProviderInfo => ({
						providerType: GROK_PROVIDER,
						providerName: GROK_PROVIDER_NAME,
						method: "oauth",
						status: signedIn ? "signedIn" : "signInAgain",
						catalog: { kind: "listed" },
					}),
				),
				models: object.list("models", catalog.rows).value,
				authorize: async (_args, ctx) => {
					const token = await store.token({ provider }, ctx);
					if (token === null) throw grokError(messages.message("notSignedIn"), "");
					const secrets = await ctx.get(Secrets, {});
					const credential = await freshCredential(secrets, provider, token, ctx);
					triggerDiscovery(credential.access, CLI_PROXY_BASE_URL);
					return {
						auth: { apiKey: credential.access, baseUrl: CLI_PROXY_BASE_URL },
						source: "OAuth",
					};
				},
				signInAgain: async ({ attempt }, ctx) => {
					if (caller.kind !== "person") {
						throw invalid("args", "pi-grok: a person signs in", { message: messages.message("signInNeeded") });
					}
					const previous = await store.token({ provider }, ctx);
					const secrets = await ctx.get(Secrets, {});
					const { token } = await saveSignInCredential(
						{ person: caller.person, attempt, flow, thing: provider, binding: "unbound" },
						async (credential) => ({ value: credential, metadata: {} }),
						ctx,
					);
					await store.setToken({ provider, token }, ctx);
					if (previous !== null && previous !== token) {
						await secrets.remove({ thing: provider, token: previous }, ctx).catch(() => undefined);
					}
					try {
						const credential = await readCredential(secrets, provider, token, ctx);
						triggerDiscovery(credential.access, CLI_PROXY_BASE_URL);
					} catch {
						// Discovery is enrichment only.
					}
					return null;
				},
				modelsRefreshedAt: catalog.refreshedAt,
				refreshModels: async (_args, ctx) => {
					const token = await store.token({ provider }, ctx);
					if (token === null) throw grokError(messages.message("notSignedIn"), "");
					const secrets = await ctx.get(Secrets, {});
					const credential = await freshCredential(secrets, provider, token, ctx);
					await catalog.refresh({ token: credential.access }, ctx);
					return null;
				},
				promptCache: promptCache.value,
				setPromptCache: (change, ctx) => setPromptCache(promptCache, change, ctx),
			};
		},
		deleted: async (provider, ctx) => {
			const store = await ctx.get(GrokStore, {});
			await store.clearToken({ provider }, ctx);
		},
	});

	self.contribute(ModelDefinitions, [
		{
			kind: GrokKind.name,
			definition: async (provider, model) => {
				const spec = applyDiscoveredModels(resolveModels()).find((entry) => entry.id === model);
				if (spec === undefined) return undefined;
				return modelDefinition(grokModel(provider, spec)) as JsonValue;
			},
		},
	]);
});
