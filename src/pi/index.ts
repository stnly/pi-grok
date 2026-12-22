import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Api, AssistantMessageEventStream, Context, Model, OAuthCredentials, OAuthLoginCallbacks, RefreshModelsContext, SimpleStreamOptions } from "@earendil-works/pi-ai";
import * as oauth from "./oauth.js";
import { type XaiOAuthCredentials, getBaseUrl } from "./oauth.js";
import { resolveModels, rebuildModelsForOAuth, applyDiscoveredModels, thinkingLevelMapFor, triggerDiscovery, refreshCatalogNow, discoveryStatus, onCatalogUpdated, CLI_PROXY_BASE_URL, buildProxyHeaders, type XaiModelConfig } from "./models.js";
import { fetchUser, formatStatusBlock, parsePrivacyArg, privacyLine, privacyUsage, setCodingDataRetention } from "./account.js";
import { runPrivacyPicker } from "./privacy.js";
import { sanitizePayload } from "./sanitize.js";
import { loadStreamOpenAIResponses } from "./streamer.js";
import { XaiOAuthError } from "./http.js";
import { registerXSearchTool } from "./x-search-tool.js";
import { registerWebSearchTool } from "./web-search-tool.js";
import { fetchUsage, formatUsageBlock, XaiUsageError } from "./account.js";
const streamSimpleOpenAIResponses = await loadStreamOpenAIResponses();
function streamGrok(model: Model<Api>, context: Context, options?: SimpleStreamOptions): AssistantMessageEventStream {
    const sessionId = options?.sessionId;
    const fresh = buildProxyHeaders(model.id);
    const headers = {
        ...options?.headers,
        "User-Agent": fresh["User-Agent"],
        "x-grok-client-version": fresh["x-grok-client-version"],
        ...(sessionId ? { "x-grok-conv-id": sessionId } : {}) };
    return streamSimpleOpenAIResponses(model as Model<"openai-responses">, context, {
        ...options,
        headers });
}
function formatProxyError(err: unknown, prefix: string): string {
    if (err instanceof XaiOAuthError) {
        if (err.reloginRequired)
            return "xAI session expired. Run /login to re-authenticate.";
        return `${prefix}: ${err.message} (code: ${err.code})`;
    }
    const msg = err instanceof Error ? err.message : String(err);
    return `${prefix}: ${msg}`;
}
export default function (pi: ExtensionAPI) {
    const baseUrl = getBaseUrl();
    const models = resolveModels();
    type XaiOAuthConfig = Parameters<ExtensionAPI["registerProvider"]>[1] extends {
        oauth?: infer O;
    } ? O & {
        usesCallbackServer: boolean;
    } : never;
    const oauthConfig: XaiOAuthConfig = {
        name: "xAI (pi-grok)",
        usesCallbackServer: true,
        async login(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials> {
            return oauth.login(callbacks);
        },
        async refreshToken(credentials: OAuthCredentials): Promise<OAuthCredentials> {
            return oauth.refresh(credentials);
        },
        getApiKey(credentials: OAuthCredentials): string {
            return credentials.access;
        },
        modifyModels(models: Model<Api>[], credentials: OAuthCredentials) {
            const creds = credentials as XaiOAuthCredentials;
            if (creds.access)
                triggerDiscovery(creds.access, CLI_PROXY_BASE_URL);
            return rebuildModelsForOAuth(models as unknown as Array<Record<string, unknown>>, "xai-oauth") as unknown as Model<Api>[];
        } };
    const toProviderModels = (list: XaiModelConfig[]) => list.map((m) => ({
        id: m.id,
        name: m.name,
        reasoning: m.reasoning,
        thinkingLevelMap: m.thinkingLevelMap ?? thinkingLevelMapFor(m.id, m.reasoning),
        input: m.input,
        cost: m.cost,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        baseUrl: CLI_PROXY_BASE_URL,
        headers: buildProxyHeaders(m.id) }));
    const refreshModels = async (context: RefreshModelsContext) => {
        if (!context.allowNetwork || context.signal.aborted)
            return toProviderModels(applyDiscoveredModels(resolveModels()));
        const token = context.credential?.type === "oauth"
            ? context.credential.access
            : process.env.XAI_OAUTH_TOKEN;
        if (!token)
            return toProviderModels(applyDiscoveredModels(resolveModels()));
        return toProviderModels(await refreshCatalogNow(token, context.signal));
    };
    const registerXaiProvider = (list: XaiModelConfig[]) => {
        pi.registerProvider("xai-oauth", {
            name: "xAI (pi-grok)",
            baseUrl,
            apiKey: "$XAI_OAUTH_TOKEN",
            api: "openai-responses",
            models: toProviderModels(list),
            oauth: oauthConfig,
            refreshModels,
            streamSimple: streamGrok });
    };
    registerXaiProvider(models);
    onCatalogUpdated(() => {
        registerXaiProvider(applyDiscoveredModels(resolveModels()));
    });
    pi.on("before_provider_request", (event, ctx) => {
        if (ctx.model?.provider !== "xai-oauth")
            return;
        const modelId = ctx.model?.id ?? "";
        const sessionId = ctx.sessionManager?.getSessionId();
        return sanitizePayload(event.payload as Record<string, unknown>, modelId, sessionId, ctx.model?.reasoning ?? false);
    });
    if ((process.env.PI_XAI_X_SEARCH ?? "true").toLowerCase() !== "false") {
        registerXSearchTool(pi);
    }
    if ((process.env.PI_XAI_X_WEB_SEARCH ?? "true").toLowerCase() !== "false") {
        registerWebSearchTool(pi);
    }
    pi.registerCommand("xai-status", {
        description: "Show xAI Grok account, privacy, and model status",
        handler: async (_args, ctx) => {
            const grokModels = ctx.modelRegistry.getAll().filter((m: Model<Api>) => m.provider === "xai-oauth");
            let token: string | undefined;
            try {
                token = await ctx.modelRegistry.getApiKeyForProvider("xai-oauth");
            }
            catch {
                token = undefined;
            }
            const tokenSource = process.env.XAI_OAUTH_TOKEN
                ? "env"
                : token
                    ? "oauth"
                    : "none";
            let user = null;
            if (token) {
                triggerDiscovery(token, CLI_PROXY_BASE_URL);
                try {
                    user = await fetchUser(token);
                }
                catch (err) {
                    ctx.ui.notify(formatProxyError(err, "xAI account lookup failed"), "warning");
                }
            }
            ctx.ui.notify(formatStatusBlock({ user, modelCount: grokModels.length, tokenSource, discovery: discoveryStatus() }), "info");
        } });
    pi.registerCommand("xai-privacy", {
        description: "Show or set xAI coding data retention (privacy mode)",
        handler: async (args, ctx) => {
            let token: string | undefined;
            try {
                token = await ctx.modelRegistry.getApiKeyForProvider("xai-oauth");
            }
            catch {
                token = undefined;
            }
            if (!token) {
                ctx.ui.notify("xAI: not logged in. Run /login, choose xAI (pi-grok).", "warning");
                return;
            }
            const parsed = parsePrivacyArg(args);
            if (parsed.kind === "invalid") {
                ctx.ui.notify(`Unknown argument \`${parsed.arg}\`. ${privacyUsage()}`, "warning");
                return;
            }
            let user;
            try {
                user = await fetchUser(token);
            }
            catch (err) {
                ctx.ui.notify(formatProxyError(err, "xAI privacy"), "warning");
                return;
            }
            if (user.isZdr) {
                ctx.ui.notify(`xAI privacy: ${privacyLine(user)}`, "info");
                return;
            }
            let target: boolean;
            if (parsed.kind === "select") {
                if (!ctx.hasUI)
                    return;
                const picked = await runPrivacyPicker(ctx.ui, user.codingDataRetentionOptOut);
                if (picked === undefined)
                    return;
                target = picked;
            }
            else {
                target = parsed.optOut;
            }
            if (target === user.codingDataRetentionOptOut) {
                ctx.ui.notify(`xAI privacy: ${privacyLine(user)} (no change)`, "info");
                return;
            }
            try {
                const applied = await setCodingDataRetention(token, target);
                ctx.ui.notify(`xAI privacy: ${privacyLine({ codingDataRetentionOptOut: applied })}`, "info");
            }
            catch (err) {
                ctx.ui.notify(formatProxyError(err, "xAI privacy"), "warning");
            }
        } });
    pi.registerCommand("xai-usage", {
        description: "Show xAI subscription credit usage",
        handler: async (_args, ctx) => {
            let token: string | undefined;
            try {
                token = await ctx.modelRegistry.getApiKeyForProvider("xai-oauth");
            }
            catch {
                token = undefined;
            }
            if (!token) {
                ctx.ui.notify("xAI: not logged in. Run /login, choose xAI (pi-grok).", "warning");
                return;
            }
            try {
                const snapshot = await fetchUsage(token);
                ctx.ui.notify(formatUsageBlock(snapshot), "info");
            }
            catch (err) {
                const message = err instanceof XaiUsageError
                    ? err.message
                    : `xAI usage lookup failed: ${err instanceof Error ? err.message : String(err)}`;
                ctx.ui.notify(message, "warning");
            }
        } });
    if (process.env.XAI_OAUTH_TOKEN) {
        pi.on("session_start", async (_event, ctx) => {
            ctx.ui.notify("[pi-grok] Using XAI_OAUTH_TOKEN bypass: no auto-refresh, no model discovery", "warning");
        });
    }
}
