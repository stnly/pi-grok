import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CLI_PROXY_BASE_URL } from "./models.js";
import { callWebSearch, formatWebSearchError, formatWebSearchResult, type WebSearchResult } from "./web-search.js";
export * from "./web-search.js";
export function registerWebSearchTool(pi: ExtensionAPI) {
    pi.registerTool({
        name: "x_web_search",
        label: "Web Search",
        description: "Search the web for current information. xAI's server-side web search "
            + "runs real search queries, browses pages, and returns a synthesized "
            + "answer with cited sources. Use this when you need up-to-date "
            + "information, documentation, release notes, or facts you are not "
            + "confident about. Each call runs a multi-step search, so prefer one "
            + "well-formed query over several narrow ones.\n"
            + "\n"
            + "Domain filters take a bare hostname. Valid: `\"example.com\"`, `\"docs.example.com\"`. "
            + "Invalid: `\"https://example.com\"` (scheme), `\"example.com/docs\"` (path), "
            + "`\"*.example.com\"` (wildcard). A repo or page url is not a domain; pass its "
            + "host, as in `\"github.com\"` for `https://github.com/owner/repo`. Each list "
            + "takes at most 5 domains (max 5), and never use both lists at once.\n"
            + "\n"
            + "Valid use: `{ \"query\": \"Qwen3.8 release date\", \"allowed_domains\": [\"qwen.ai\", \"github.com\"] }`\n"
            + "Invalid use: `{ \"query\": \"Qwen3.8 release date\", \"allowed_domains\": "
            + "[\"https://qwen.ai/blog\", \"github.com/QwenLM\"] }`, because both entries carry a path.",
        promptSnippet: "Search the web for current information with cited sources",
        parameters: Type.Object({
            query: Type.String({
                description: "What to look up on the web, as a natural-language question or search query",
            }),
            allowed_domains: Type.Optional(Type.Array(Type.String(), {
                description: "Only search these domains (max 5). Bare hostnames only: \"example.com\" is valid, "
                    + "\"https://example.com/docs\" is not. Cannot be combined with excluded_domains",
            })),
            excluded_domains: Type.Optional(Type.Array(Type.String(), {
                description: "Never search these domains (max 5). Bare hostnames only: \"example.com\" is valid, "
                    + "\"https://example.com/docs\" is not. Cannot be combined with allowed_domains",
            })),
            country: Type.Optional(Type.String({ description: "Two-letter ISO country code to localize results, e.g. US" })),
            city: Type.Optional(Type.String({ description: "City name to localize results" })),
            region: Type.Optional(Type.String({ description: "Region or state name to localize results" })),
            timezone: Type.Optional(Type.String({ description: "IANA time zone to localize results, e.g. America/Chicago" })),
        }),
        async execute(_toolCallId, params, signal, _onUpdate, ctx) {
            const apiKey = await ctx.modelRegistry.getApiKeyForProvider("xai-oauth");
            if (!apiKey) {
                return {
                    content: [{ type: "text", text: "Error: no xAI credentials. Run /login to authenticate." }],
                    isError: true,
                    details: {},
                };
            }
            const location = {
                country: params.country,
                city: params.city,
                region: params.region,
                timezone: params.timezone,
            };
            const hasLocation = Object.values(location).some((v) => typeof v === "string" && v.length > 0);
            let result: WebSearchResult;
            try {
                result = await callWebSearch(apiKey, CLI_PROXY_BASE_URL, params.query, {
                    allowedDomains: params.allowed_domains,
                    excludedDomains: params.excluded_domains,
                    userLocation: hasLocation ? location : undefined,
                }, signal);
            }
            catch (err) {
                const mapped = formatWebSearchError(err);
                return {
                    content: [{ type: "text", text: mapped.text }],
                    isError: true,
                    details: mapped.status !== undefined ? { status: mapped.status } : {},
                };
            }
            return {
                content: [{ type: "text", text: formatWebSearchResult(result) }],
                details: {},
            };
        },
    });
}
