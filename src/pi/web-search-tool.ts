import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CLI_PROXY_BASE_URL, buildProxyHeaders } from "./models.js";
import { readBoundedText, safeFetch } from "./http.js";
import { SEARCH_MAX_RESPONSE_BYTES, resolveSearchModel, resolveSearchReasoning } from "./x-search-tool.js";
const WEB_SEARCH_MODEL_FALLBACK = "grok-4.7";
export function resolveWebSearchModel(): string {
    return process.env.PI_XAI_WEB_SEARCH_MODEL
        || process.env.PI_XAI_X_SEARCH_MODEL
        || resolveSearchModel()
        || WEB_SEARCH_MODEL_FALLBACK;
}
export const WEB_SEARCH_MAX_RESPONSE_BYTES = SEARCH_MAX_RESPONSE_BYTES;
const WEB_SEARCH_TIMEOUT_MS = 120000;
export const MAX_SEARCH_DOMAINS = 5;
const MAX_DOMAIN_LENGTH = 253;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export class InvalidDomainError extends Error {
    constructor(public readonly domain: string) {
        super(`invalid domain '${domain}'. Pass a bare hostname such as example.com, `
            + "without scheme, path, port, or wildcard.");
        this.name = "InvalidDomainError";
    }
}
export class TooManyDomainsError extends Error {
    constructor(public readonly count: number) {
        super(`too many domains: ${count}. Pass at most ${MAX_SEARCH_DOMAINS}.`);
        this.name = "TooManyDomainsError";
    }
}
function toBareHost(entry: string): string {
    if (entry.length > MAX_DOMAIN_LENGTH) {
        throw new InvalidDomainError(`${entry.slice(0, 40)}...`);
    }
    let candidate = entry.trim().toLowerCase();
    if (candidate === "")
        throw new InvalidDomainError(entry);
    const at = candidate.lastIndexOf("@");
    if (at >= 0 && !candidate.includes("://"))
        candidate = candidate.slice(at + 1);
    const schemeEnd = candidate.search(/:/);
    const hasScheme = schemeEnd > 0 && !candidate.slice(0, schemeEnd).includes(".") && /^[a-z][a-z0-9+.-]*$/i.test(candidate.slice(0, schemeEnd));
    const withScheme = hasScheme ? candidate : `http://${candidate}`;
    let url: URL;
    try {
        url = new URL(withScheme);
    }
    catch {
        throw new InvalidDomainError(entry);
    }
    const host = url.hostname;
    if (host === "")
        throw new InvalidDomainError(entry);
    if (host.startsWith("[") || /^\d+\.\d+\.\d+\.\d+$/.test(host))
        throw new InvalidDomainError(entry);
    const labels = host.split(".");
    if (labels.length < 2 || !labels.every((label) => LABEL_RE.test(label))) {
        throw new InvalidDomainError(entry);
    }
    return host;
}
export function normalizeDomains(domains?: string[]): string[] | undefined {
    if (!domains?.length)
        return undefined;
    const hosts: string[] = [];
    for (const entry of domains) {
        if (typeof entry !== "string")
            throw new InvalidDomainError(String(entry));
        const host = toBareHost(entry);
        if (!hosts.includes(host))
            hosts.push(host);
    }
    if (hosts.length > MAX_SEARCH_DOMAINS)
        throw new TooManyDomainsError(hosts.length);
    return hosts;
}
export interface WebSearchCitation {
    url: string;
    title?: string;
}
export interface WebSearchResult {
    answer: string;
    citations?: WebSearchCitation[];
    queries?: string[];
    sources?: string[];
}
function citationLabel(c: WebSearchCitation): string {
    return c.title && !/^\d+$/.test(c.title) ? `${c.title} ` : "";
}
export class WebSearchHttpError extends Error {
    constructor(public readonly status: number, public readonly detail?: string) {
        super(`x_web_search failed: HTTP ${status}${detail ? `: ${detail}` : ""}`);
        this.name = "WebSearchHttpError";
    }
}
async function readInvalidArgumentDetail(response: Response): Promise<string | undefined> {
    if (response.status !== 400)
        return undefined;
    const text = await readBoundedText(response, INVALID_ARGUMENT_MAX_BYTES).catch(() => undefined);
    if (!text)
        return undefined;
    try {
        const body = JSON.parse(text) as {
            code?: unknown;
            error?: unknown;
        };
        if (body?.code !== "invalid-argument" || typeof body.error !== "string" || !body.error)
            return undefined;
        return body.error;
    }
    catch {
        return undefined;
    }
}
const INVALID_ARGUMENT_MAX_BYTES = 4 * 1024;
export function formatWebSearchError(err: unknown): {
    text: string;
    status?: number;
} {
    if (err instanceof WebSearchHttpError) {
        if (err.status === 401) {
            return { text: "xAI authentication failed. Run /login to re-authenticate.", status: 401 };
        }
        return { text: err.message, status: err.status };
    }
    if (err instanceof InvalidDomainError || err instanceof TooManyDomainsError) {
        return { text: `x_web_search failed: ${err.message}` };
    }
    return { text: `x_web_search failed: ${err instanceof Error ? err.message : String(err)}` };
}
function asRecord(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
function collectUrls(value: unknown, into: string[]): void {
    if (Array.isArray(value)) {
        for (const item of value)
            collectUrls(item, into);
        return;
    }
    const rec = asRecord(value);
    if (!rec)
        return;
    if (typeof rec.url === "string" && rec.url) {
        if (!into.includes(rec.url))
            into.push(rec.url);
        return;
    }
    for (const child of Object.values(rec))
        collectUrls(child, into);
}
export function buildWebSearchTool(options?: {
    allowedDomains?: string[];
    excludedDomains?: string[];
    userLocation?: {
        country?: string;
        city?: string;
        region?: string;
        timezone?: string;
    };
}): Record<string, unknown> {
    const tool: Record<string, unknown> = { type: "web_search" };
    const allowed = normalizeDomains(options?.allowedDomains);
    const excluded = normalizeDomains(options?.excludedDomains);
    const filters: Record<string, unknown> = {};
    if (allowed)
        filters.allowed_domains = allowed;
    if (excluded)
        filters.excluded_domains = excluded;
    if (Object.keys(filters).length > 0)
        tool.filters = filters;
    if (options?.userLocation)
        tool.user_location = { type: "approximate", ...options.userLocation };
    return tool;
}
export async function callWebSearch(apiKey: string, baseUrl: string, query: string, options?: {
    allowedDomains?: string[];
    excludedDomains?: string[];
    userLocation?: {
        country?: string;
        city?: string;
        region?: string;
        timezone?: string;
    };
}, signal?: AbortSignal): Promise<WebSearchResult> {
    const model = resolveWebSearchModel();
    const payload: Record<string, unknown> = {
        model,
        input: [{ role: "user", content: query }],
        tools: [buildWebSearchTool(options)],
        store: false,
    };
    const reasoning = resolveSearchReasoning();
    if (reasoning)
        payload.reasoning = reasoning;
    const response = await safeFetch(`${baseUrl}/responses`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
            ...buildProxyHeaders(model),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.any([AbortSignal.timeout(WEB_SEARCH_TIMEOUT_MS), ...(signal ? [signal] : [])]),
    });
    if (!response.ok) {
        const detail = await readInvalidArgumentDetail(response);
        await readBoundedText(response, WEB_SEARCH_MAX_RESPONSE_BYTES).catch(() => undefined);
        throw new WebSearchHttpError(response.status, detail);
    }
    const data = JSON.parse(await readBoundedText(response, WEB_SEARCH_MAX_RESPONSE_BYTES)) as {
        output?: Array<{
            type: string;
            content?: Array<{
                type: string;
                text?: string;
                annotations?: Array<{
                    type: string;
                    url?: string;
                    title?: string;
                }>;
            }>;
            action?: {
                type?: string;
                query?: string;
                url?: string;
                sources?: Array<{
                    url?: string;
                }>;
            };
        }>;
    };
    const textParts: string[] = [];
    const citations: WebSearchCitation[] = [];
    const queries: string[] = [];
    const sources: string[] = [];
    for (const item of data.output ?? []) {
        if (item.type === "message" && Array.isArray(item.content)) {
            for (const part of item.content) {
                if (part.type !== "output_text")
                    continue;
                if (part.text)
                    textParts.push(part.text);
                for (const a of part.annotations ?? []) {
                    if (a.type !== "url_citation" || !a.url)
                        continue;
                    if (citations.some((c) => c.url === a.url))
                        continue;
                    citations.push({ url: a.url, title: a.title });
                }
            }
        }
        else if (item.type === "web_search_call" && item.action) {
            if (item.action.type === "search" && item.action.query && !queries.includes(item.action.query)) {
                queries.push(item.action.query);
            }
            if (item.action.url)
                collectUrls({ url: item.action.url }, sources);
            if (Array.isArray(item.action.sources))
                collectUrls(item.action.sources, sources);
        }
    }
    return {
        answer: textParts.join("") || "(no results)",
        citations: citations.length > 0 ? citations : undefined,
        queries: queries.length > 0 ? queries : undefined,
        sources: sources.length > 0 ? sources : undefined,
    };
}
export function formatWebSearchResult(result: WebSearchResult): string {
    const blocks: string[] = [result.answer];
    if (result.citations?.length) {
        blocks.push(["Sources:", ...result.citations.map((c) => `- ${citationLabel(c)}${c.url}`)].join("\n"));
    }
    if (result.queries?.length) {
        blocks.push(["Queries:", ...result.queries.map((q) => `- ${q}`)].join("\n"));
    }
    return blocks.join("\n\n");
}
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
