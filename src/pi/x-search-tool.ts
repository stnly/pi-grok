import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CLI_PROXY_BASE_URL } from "./models.js";
import { callXSearch, formatXSearchError, formatXSearchResult, type XSearchResult } from "./x-search.js";
export * from "./x-search.js";
export function registerXSearchTool(pi: ExtensionAPI) {
    pi.registerTool({
        name: "x_search",
        label: "X Search",
        description: "Search X (formerly Twitter) for posts, users, and threads. "
            + "Returns relevant posts and their content. Use this when you need "
            + "real-time social media information, public sentiment, or to find "
            + "specific posts by keyword, topic, or user.",
        promptSnippet: "Search X (Twitter) for posts and users",
        parameters: Type.Object({
            query: Type.String({
                description: "Search query: keywords, hashtags, or natural language description of what to find" }),
            allowed_x_handles: Type.Optional(Type.Array(Type.String(), {
                description: "Only include posts from these X handles (max 10)" })),
            excluded_x_handles: Type.Optional(Type.Array(Type.String(), {
                description: "Exclude posts from these X handles (max 10)" })),
            from_date: Type.Optional(Type.String({
                description: 'Start date for search range (ISO 8601, e.g. "2025-01-01")' })),
            to_date: Type.Optional(Type.String({
                description: 'End date for search range (ISO 8601, e.g. "2025-12-31")' })) }),
        async execute(_toolCallId, params, signal, _onUpdate, ctx) {
            const apiKey = await ctx.modelRegistry.getApiKeyForProvider("xai-oauth");
            if (!apiKey) {
                return {
                    content: [{ type: "text", text: "Error: no xAI credentials. Run /login to authenticate." }],
                    isError: true,
                    details: {} };
            }
            const baseUrl = CLI_PROXY_BASE_URL;
            let result: XSearchResult;
            try {
                result = await callXSearch(apiKey, baseUrl, params.query, {
                    allowedXHandles: params.allowed_x_handles,
                    excludedXHandles: params.excluded_x_handles,
                    fromDate: params.from_date,
                    toDate: params.to_date }, signal);
            }
            catch (err) {
                const mapped = formatXSearchError(err);
                return {
                    content: [{ type: "text", text: mapped.text }],
                    isError: true,
                    details: mapped.status !== undefined ? { status: mapped.status } : {} };
            }
            return {
                content: [{ type: "text", text: formatXSearchResult(result) }],
                details: {} };
        } });
}
