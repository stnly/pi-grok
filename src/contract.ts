import type { Api, Model } from "@earendil-works/pi-roam/v1";
import { obj, opt } from "@earendil-works/pi-roam/v1";
import { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import { type ModelId, type ModelInfo, ModelProvider, type ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { piGrokPlugin } from "./plugin.ts";
export const GROK_PROVIDER = "xai-oauth" as ProviderTypeId;
export const GROK_PROVIDER_NAME = "xAI (SuperGrok Subscription)";
export const GROK_BASE_URL = "https://cli-chat-proxy.grok.com/v1";
export const GROK_SIGN_IN_METHOD = "oauth";
export interface GrokCostTier {
    inputTokensAbove: number;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
}
export interface GrokModelSpec {
    id: string;
    name: string;
    reasoning: boolean;
    input: ("text" | "image")[];
    cost: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        tiers?: GrokCostTier[];
    };
    contextWindow: number;
    maxTokens: number;
    thinkingLevelMap?: Record<string, string | null>;
}
export function grokModel(provider: string, spec: GrokModelSpec): Model<Api> {
    return {
        id: spec.id,
        name: spec.name,
        api: "openai-responses" as Api,
        provider,
        baseUrl: GROK_BASE_URL,
        reasoning: spec.reasoning,
        input: spec.input,
        cost: spec.cost,
        contextWindow: spec.contextWindow,
        maxTokens: spec.maxTokens,
        ...(spec.thinkingLevelMap ? { thinkingLevelMap: spec.thinkingLevelMap } : {}) } as Model<Api>;
}
export function grokModelInfo(spec: GrokModelSpec): ModelInfo {
    const { input, output, cacheRead, cacheWrite } = spec.cost;
    return {
        model: spec.id as ModelId,
        name: spec.name,
        reasoning: spec.reasoning,
        contextWindow: spec.contextWindow,
        cost: { input, output, cacheRead, cacheWrite } };
}
export const GrokKind = piGrokPlugin.thing("provider", {
    implements: ModelProvider,
    version: 1,
    seed: { name: GROK_PROVIDER_NAME, input: {} },
    input: obj({ attempt: opt(AttemptId) }),
    ticks: {} });
export const messages = piGrokPlugin.messages({
    en: {
        kindTitle: "xAI (SuperGrok Subscription)",
        signInLabel: "Sign in with SuperGrok or X Premium",
        signInNeeded: "Sign in to xAI",
        notSignedIn: "Sign in to xAI first",
        refreshFailed: "Could not refresh the xAI model list",
        signedIn: "Signed in with SuperGrok or X Premium",
        signedOut: "Sign in needed",
        signIn: "Sign in",
        signInAgain: "Sign in again",
        signingIn: "Signing in..." } });
