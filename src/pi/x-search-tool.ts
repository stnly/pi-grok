import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CLI_PROXY_BASE_URL, applyDiscoveredModels, buildProxyHeaders, resolveModels } from "./models.js";
import { readBoundedJson, readBoundedText, safeFetch } from "./http.js";
const SEARCH_MODEL_FALLBACK = "grok-4.7";
export function resolveSearchModel(): string {
    const override = process.env.PI_XAI_X_SEARCH_MODEL;
    if (override)
        return override;
    const ranked = applyDiscoveredModels(resolveModels())
        .map((m) => /^grok-(\d+)\.(\d+)$/.exec(m.id))
        .filter((match): match is RegExpExecArray => match !== null)
        .sort((a, b) => Number(a[1]) - Number(b[1]) || Number(a[2]) - Number(b[2]));
    return ranked.at(-1)?.[0] ?? SEARCH_MODEL_FALLBACK;
}
export function resolveSearchReasoning(): { effort: string } | undefined {
    const raw = (process.env.PI_XAI_SEARCH_REASONING_EFFORT ?? "low").trim().toLowerCase();
    if (raw === "default")
        return undefined;
    return { effort: raw === "low" || raw === "medium" || raw === "high" ? raw : "low" };
}
export const SEARCH_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const SEARCH_TIMEOUT_MS = 120000;
interface XSearchResult {
    answer: string;
    citations?: Array<{
        url: string;
        title?: string;
    }>;
}
export function formatXSearchError(err: unknown): {
    text: string;
    status?: number;
} {
    if (err instanceof XSearchHttpError) {
        if (err.status === 401) {
            return { text: "xAI authentication failed. Run /login to re-authenticate.", status: 401 };
        }
        return { text: `x_search failed: ${err.message}`, status: err.status };
    }
    return { text: `x_search failed: ${err instanceof Error ? err.message : String(err)}` };
}
export class XSearchHttpError extends Error {
    constructor(public readonly status: number) {
        super(`x_search failed: HTTP ${status}`);
        this.name = "XSearchHttpError";
    }
}
export async function callXSearch(apiKey: string, baseUrl: string, query: string, options?: {
    allowedXHandles?: string[];
    excludedXHandles?: string[];
    fromDate?: string;
    toDate?: string;
}, signal?: AbortSignal): Promise<XSearchResult> {
    const xSearchTool: Record<string, unknown> = { type: "x_search" };
    if (options?.allowedXHandles?.length)
        xSearchTool.allowed_x_handles = options.allowedXHandles;
    if (options?.excludedXHandles?.length)
        xSearchTool.excluded_x_handles = options.excludedXHandles;
    if (options?.fromDate)
        xSearchTool.from_date = options.fromDate;
    if (options?.toDate)
        xSearchTool.to_date = options.toDate;
    const model = resolveSearchModel();
    const payload: Record<string, unknown> = {
        model,
        input: [{ role: "user", content: query }],
        tools: [xSearchTool],
        store: false };
    const reasoning = resolveSearchReasoning();
    if (reasoning)
        payload.reasoning = reasoning;
    const response = await safeFetch(`${baseUrl}/responses`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
            ...buildProxyHeaders(model) },
        body: JSON.stringify(payload),
        signal: AbortSignal.any([AbortSignal.timeout(SEARCH_TIMEOUT_MS), ...(signal ? [signal] : [])]) });
    if (!response.ok) {
        await readBoundedText(response, SEARCH_MAX_RESPONSE_BYTES).catch(() => undefined);
        throw new XSearchHttpError(response.status);
    }
    const data = (await readBoundedJson(response, SEARCH_MAX_RESPONSE_BYTES)) as {
        output?: Array<{
            type: string;
            content?: Array<{
                type: string;
                text?: string;
            }>;
        }>;
        citations?: Array<{
            url: string;
            title?: string;
        }>;
    };
    const textParts: string[] = [];
    for (const item of data.output ?? []) {
        if (item.type === "message" && Array.isArray(item.content)) {
            for (const part of item.content) {
                if (part.type === "output_text" && part.text) {
                    textParts.push(part.text);
                }
            }
        }
    }
    const citations: XSearchResult["citations"] = [];
    for (const c of data.citations ?? []) {
        if (c.url)
            citations.push({ url: c.url, title: c.title });
    }
    return {
        answer: textParts.join("\n") || "(no results)",
        citations: citations.length > 0 ? citations : undefined };
}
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
            let text = result.answer;
            if (result.citations?.length) {
                text += "\n\nSources:\n";
                for (const c of result.citations) {
                    text += `- ${c.title ? c.title + " " : ""}${c.url}\n`;
                }
            }
            return {
                content: [{ type: "text", text }],
                details: {} };
        } });
}
