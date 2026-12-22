import { defineFacet } from "@earendil-works/pi-roam/v1";
import { type Api, type AssistantMessageEventStream, type Model, type Provider, type SimpleStreamOptions, type StreamOptions, mergeHeaders, openAIResponsesApi } from "@earendil-works/pi-roam/v1/worker";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { grokSearchTools } from "./tools.ts";
import { applyDiscoveredModels, buildProxyHeaders, resolveModels } from "./pi/models.ts";
import { sanitizePayload } from "./pi/sanitize.ts";
import { GROK_PROVIDER, GROK_PROVIDER_NAME, GrokKind, grokModel } from "./contract.ts";
export default defineFacet((_host, self) => {
    self.contribute(ModelProviderCode, [{ kind: GrokKind.name, load: async () => grokProvider() }]);
    thingHarness(self, ModelProvider, (things) => {
        const held = things.filter((item) => item.kind === GrokKind.name && item.granted.has("use")).at(-1);
        if (held === undefined)
            return {};
        return { tools: grokSearchTools(held) };
    });
});
type GrokRequestOptions = Pick<StreamOptions, "headers" | "sessionId" | "onPayload">;
function grokRequestOptions(model: Model<Api>, options: GrokRequestOptions | undefined) {
    const sessionId = options?.sessionId;
    const fresh = buildProxyHeaders(model.id);
    const grokHeaders = mergeHeaders(fresh, sessionId ? { "x-grok-conv-id": sessionId } : {});
    const headers = mergeHeaders(options?.headers, grokHeaders);
    const previous = options?.onPayload;
    return {
        headers,
        onPayload: (payload: unknown, sent: Model<Api>) => {
            const cleaned = sanitizePayload(payload as Record<string, unknown>, model.id, sessionId, model.reasoning === true);
            if (previous === undefined)
                return cleaned;
            return Promise.resolve(previous(cleaned, sent)).then((result) => result ?? cleaned);
        } };
}
export function grokProvider(): Provider {
    const api = openAIResponsesApi();
    return {
        id: GROK_PROVIDER,
        name: GROK_PROVIDER_NAME,
        auth: { apiKey: { name: GROK_PROVIDER_NAME, resolve: async () => ({ auth: {} }) } },
        getModels: () => applyDiscoveredModels(resolveModels()).map((spec) => grokModel(GROK_PROVIDER, spec)),
        stream: (model, context, options?: StreamOptions): AssistantMessageEventStream => api.stream(model, context, { ...options, ...grokRequestOptions(model, options) }),
        streamSimple: (model, context, options?: SimpleStreamOptions): AssistantMessageEventStream => api.streamSimple(model, context, { ...options, ...grokRequestOptions(model, options) }) };
}
