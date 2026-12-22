import { defineFacet } from "@earendil-works/pi-roam/v1";
import {
	type Api,
	type AssistantMessageEventStream,
	type Model,
	type Provider,
	type ProviderStreams,
	type SimpleStreamOptions,
	type StreamOptions,
	type TranscriptContext,
	mergeHeaders,
	openAIResponsesApi,
} from "@earendil-works/pi-roam/v1/worker";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { applyDiscoveredModels, buildProxyHeaders, resolveModels } from "../models.js";
import { sanitizePayload } from "../sanitize.js";
import { GROK_PROVIDER, GROK_PROVIDER_NAME, GrokKind, grokModel } from "./contract.ts";

export default defineFacet((_host, self) => {
	self.contribute(ModelProviderCode, [{ kind: GrokKind.name, load: async () => grokProvider() }]);
});

function streamGrok(
	api: ProviderStreams,
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions | undefined,
): AssistantMessageEventStream {
	const sessionId = options?.sessionId;
	const fresh = buildProxyHeaders(model.id);
	const grokHeaders = mergeHeaders(fresh, sessionId ? { "x-grok-conv-id": sessionId } : {});
	const headers = mergeHeaders(options?.headers, grokHeaders);
	return api.streamSimple(model, context, {
		...options,
		headers,
		onPayload: (payload) =>
			sanitizePayload(payload as Record<string, unknown>, model.id, sessionId, model.reasoning === true),
	});
}

export function grokProvider(): Provider {
	const api = openAIResponsesApi();
	return {
		id: GROK_PROVIDER,
		name: GROK_PROVIDER_NAME,
		auth: { apiKey: { name: GROK_PROVIDER_NAME, resolve: async () => ({ auth: {} }) } },
		getModels: () => applyDiscoveredModels(resolveModels()).map((spec) => grokModel(GROK_PROVIDER, spec)),
		stream: (model, context, options?: StreamOptions) =>
			streamGrok(api, model, context, options as SimpleStreamOptions | undefined),
		streamSimple: (model, context, options) => streamGrok(api, model, context, options),
	};
}
