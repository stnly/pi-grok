import { arr, described, forbidden, obj, opt, str, type Context } from "@earendil-works/pi-roam/v1";
import type { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { defineTool, type DirectTool, type InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import { CLI_PROXY_BASE_URL } from "./pi/models.ts";
import { callXSearch, formatXSearchError, formatXSearchResult } from "./pi/x-search.ts";
import { callWebSearch, formatWebSearchError, formatWebSearchResult } from "./pi/web-search.ts";

const XSearchArgs = obj({
  query: described(str({ min: 1, max: 4000 }), "Search query: keywords, hashtags, or natural language description of what to find"),
  allowed_x_handles: opt(described(arr(str({ min: 1, max: 200 }), { max: 10 }), "Only include posts from these X handles (max 10)")),
  excluded_x_handles: opt(described(arr(str({ min: 1, max: 200 }), { max: 10 }), "Exclude posts from these X handles (max 10)")),
  from_date: opt(described(str({ min: 1, max: 64 }), 'Start date for search range (ISO 8601, e.g. "2025-01-01")')),
  to_date: opt(described(str({ min: 1, max: 64 }), 'End date for search range (ISO 8601, e.g. "2025-12-31")')),
});

const WebSearchArgs = obj({
  query: described(str({ min: 1, max: 4000 }), "What to look up on the web, as a natural-language question or search query"),
  allowed_domains: opt(described(arr(str({ min: 1, max: 253 }), { max: 5 }), 'Only search these domains (max 5). Bare hostnames only: "example.com" is valid, "https://example.com/docs" is not. Cannot be combined with excluded_domains')),
  excluded_domains: opt(described(arr(str({ min: 1, max: 253 }), { max: 5 }), 'Never search these domains (max 5). Bare hostnames only: "example.com" is valid, "https://example.com/docs" is not. Cannot be combined with allowed_domains')),
  country: opt(described(str({ min: 1, max: 100 }), "Two-letter ISO country code to localize results, e.g. US")),
  city: opt(described(str({ min: 1, max: 200 }), "City name to localize results")),
  region: opt(described(str({ min: 1, max: 200 }), "Region or state name to localize results")),
  timezone: opt(described(str({ min: 1, max: 100 }), "IANA time zone to localize results, e.g. America/Chicago")),
});

const WEB_SEARCH_DESCRIPTION = "Search the web for current information. xAI's server-side web search "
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
  + "[\"https://qwen.ai/blog\", \"github.com/QwenLM\"] }`, because both entries carry a path.";

type SearchAuth = { apiKey: string; baseUrl: string };

async function searchAuth(held: InterfaceHeld<typeof ModelProvider>, context: Context): Promise<SearchAuth> {
  const authorize = held.ref.authorize;
  if (authorize === undefined) throw forbidden("pi-grok: the xAI provider is not given with Use");
  const request = await authorize({}, context);
  const apiKey = request.auth.apiKey;
  if (typeof apiKey !== "string" || apiKey === "") {
    throw new Error("xAI is not signed in. Sign in to xAI in the provider settings.");
  }
  return { apiKey, baseUrl: request.auth.baseUrl ?? CLI_PROXY_BASE_URL };
}

function errorText(mapped: { text: string; status?: number }): string {
  if (mapped.status === 401) return "xAI authentication failed. Sign in to xAI again in the provider settings.";
  return mapped.text;
}

function xSearchTool(held: InterfaceHeld<typeof ModelProvider>): DirectTool {
  return defineTool({
    name: "x_search",
    description: "Search X (formerly Twitter) for posts, users, and threads. "
      + "Returns relevant posts and their content. Use this when you need "
      + "real-time social media information, public sentiment, or to find "
      + "specific posts by keyword, topic, or user.",
    parameters: XSearchArgs,
    direct: true,
    replay: "safe",
    execute: async (args, _api, context) => {
      try {
        const { apiKey, baseUrl } = await searchAuth(held, context);
        const result = await callXSearch(apiKey, baseUrl, args.query, {
          allowedXHandles: args.allowed_x_handles,
          excludedXHandles: args.excluded_x_handles,
          fromDate: args.from_date,
          toDate: args.to_date,
        }, context.abortSignal);
        return { output: [{ type: "text" as const, text: formatXSearchResult(result) }] };
      } catch (error) {
        return {
          output: [{ type: "text" as const, text: errorText(formatXSearchError(error)) }],
          isError: true as const,
        };
      }
    },
  });
}

function webSearchTool(held: InterfaceHeld<typeof ModelProvider>): DirectTool {
  return defineTool({
    name: "x_web_search",
    description: WEB_SEARCH_DESCRIPTION,
    parameters: WebSearchArgs,
    direct: true,
    replay: "safe",
    execute: async (args, _api, context) => {
      try {
        const { apiKey, baseUrl } = await searchAuth(held, context);
        const location = {
          country: args.country,
          city: args.city,
          region: args.region,
          timezone: args.timezone,
        };
        const hasLocation = Object.values(location).some((value) => typeof value === "string" && value.length > 0);
        const result = await callWebSearch(apiKey, baseUrl, args.query, {
          allowedDomains: args.allowed_domains,
          excludedDomains: args.excluded_domains,
          userLocation: hasLocation ? location : undefined,
        }, context.abortSignal);
        return { output: [{ type: "text" as const, text: formatWebSearchResult(result) }] };
      } catch (error) {
        return {
          output: [{ type: "text" as const, text: errorText(formatWebSearchError(error)) }],
          isError: true as const,
        };
      }
    },
  });
}

export function grokSearchTools(held: InterfaceHeld<typeof ModelProvider>): DirectTool[] {
  const tools: DirectTool[] = [];
  if ((process.env.PI_XAI_X_SEARCH ?? "true").toLowerCase() !== "false") tools.push(xSearchTool(held));
  if ((process.env.PI_XAI_X_WEB_SEARCH ?? "true").toLowerCase() !== "false") tools.push(webSearchTool(held));
  return tools;
}
