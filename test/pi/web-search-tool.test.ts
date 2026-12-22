import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { buildProxyHeaders } from "../../src/pi/models.js";
import { ResponseSizeError } from "../../src/pi/http.js";
import { resolveSearchReasoning } from "../../src/pi/x-search-tool.js";
import { WEB_SEARCH_MAX_RESPONSE_BYTES, InvalidDomainError, WebSearchHttpError, buildWebSearchTool, callWebSearch, formatWebSearchError, formatWebSearchResult, normalizeDomains, registerWebSearchTool, resolveWebSearchModel, } from "../../src/pi/web-search-tool.js";
function multiHopResponse(hops: number, sourcesPerQuery: number) {
    const output: Array<Record<string, unknown>> = [];
    const urls: string[] = [];
    for (let i = 0; i < hops; i++) {
        output.push({ type: "reasoning", summary: [], encrypted_content: "blob" });
        const sources = Array.from({ length: sourcesPerQuery }, (_, j) => {
            const url = `https://example.com/${i}/${j}`;
            urls.push(url);
            return { type: "url", url };
        });
        output.push({ type: "web_search_call", status: "completed", action: { type: "search", query: `query ${i}`, sources } });
        output.push({ type: "web_search_call", status: "completed", action: { type: "open_page", url: `https://example.com/${i}/page` } });
    }
    output.push({
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{
                type: "output_text",
                text: "Multi-hop answer.",
                annotations: urls.map((url) => ({ type: "url_citation", url, start_index: 0, end_index: 1, title: "1" })),
            }],
    });
    return { output };
}
const OK_RESPONSE = {
    output: [
        { type: "reasoning", summary: [{ type: "summary_text", text: "I need to look this up." }], encrypted_content: "blob" },
        {
            type: "web_search_call",
            status: "completed",
            action: {
                type: "search",
                query: "latest stable Node.js",
                sources: [{ type: "url", url: "https://nodejs.org/en/about/previous-releases" }],
            },
        },
        {
            type: "web_search_call",
            status: "completed",
            action: { type: "open_page", url: "https://nodejs.org/en/download" },
        },
        {
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
                {
                    type: "output_text",
                    text: "The latest stable version of Node.js is v26.13.1 (LTS). [[1]](https://nodejs.org/en/download)",
                    annotations: [
                        { type: "url_citation", url: "https://nodejs.org/en/download", start_index: 56, end_index: 93, title: "1" },
                    ],
                },
                { type: "output_text", text: " See the release schedule.", annotations: [] },
            ],
        },
    ],
};
function mockFetchOk(body: unknown) {
    return vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    })));
}
function mockFetchStatus(status: number, body = "") {
    return vi.fn().mockResolvedValue(new Response(body, { status }) as unknown as Response);
}
const INVALID_ARGUMENT_BODY = JSON.stringify({
    code: "invalid-argument",
    error: "invalid domains for `allowed_domains`: github.com/owner/repo",
});
function searchCall(fetchMock: ReturnType<typeof vi.fn>) {
    const call = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/responses"));
    expect(call).toBeTruthy();
    return call as unknown as [
        string,
        {
            method: string;
            headers: Record<string, string>;
            body: BodyInit | null | undefined;
        }
    ];
}
describe("normalizeDomains", () => {
    it("returns bare hostnames unchanged", () => {
        expect(normalizeDomains(["example.com", "docs.example.com"])).toEqual(["example.com", "docs.example.com"]);
    });
    it("strips a scheme, a path, a trailing slash, a port, and a query from a full URL", () => {
        expect(normalizeDomains(["https://example.com/docs/start"])).toEqual(["example.com"]);
        expect(normalizeDomains(["http://example.com/"])).toEqual(["example.com"]);
        expect(normalizeDomains(["example.com:8443/guide"])).toEqual(["example.com"]);
        expect(normalizeDomains(["example.com?page=2"])).toEqual(["example.com"]);
        expect(normalizeDomains(["user:pw@example.com/x"])).toEqual(["example.com"]);
    });
    it("lowercases the host, which the proxy accepts, and drops surrounding whitespace", () => {
        expect(normalizeDomains([" EXAMPLE.com "])).toEqual(["example.com"]);
    });
    it("drops duplicate hosts so a repaired list cannot exceed the 5-domain limit", () => {
        expect(normalizeDomains(["example.com", "https://example.com/a", "example.com/"])).toEqual(["example.com"]);
    });
    it("rejects a wildcard, which the proxy refuses as a domain", () => {
        expect(() => normalizeDomains(["*.example.com"])).toThrow(InvalidDomainError);
        expect(() => normalizeDomains(["*.example.com"])).toThrow(/\*\.example\.com/);
    });
    it("rejects an empty entry instead of sending it for the proxy to refuse", () => {
        expect(() => normalizeDomains(["example.com", ""])).toThrow(InvalidDomainError);
    });
    it("rejects an entry with no dot, since it cannot name a public host", () => {
        expect(() => normalizeDomains(["localhost"])).toThrow(InvalidDomainError);
    });
    it("rejects more than 5 entries with the count in the message", () => {
        expect(() => normalizeDomains(["a.com", "b.com", "c.com", "d.com", "e.com", "f.com"]))
            .toThrow(/6/);
    });
    it("rejects both a host and its URL form once they repair to the same host only when the list still exceeds 5", () => {
        expect(normalizeDomains(["a.com", "https://a.com/x", "b.com", "c.com", "d.com", "e.com"]))
            .toEqual(["a.com", "b.com", "c.com", "d.com", "e.com"]);
    });
    it("returns undefined for an absent or empty list so no filter is sent", () => {
        expect(normalizeDomains(undefined)).toBeUndefined();
        expect(normalizeDomains([])).toBeUndefined();
    });
});
describe("buildWebSearchTool", () => {
    it("normalizes URL-shaped allowed domains down to bare hosts", () => {
        expect(buildWebSearchTool({ allowedDomains: ["https://example.com/docs", "other.com"] })).toEqual({
            type: "web_search",
            filters: { allowed_domains: ["example.com", "other.com"] },
        });
    });
    it("normalizes excluded domains the same way", () => {
        expect(buildWebSearchTool({ excludedDomains: ["example.com/"] })).toEqual({
            type: "web_search",
            filters: { excluded_domains: ["example.com"] },
        });
    });
    it("throws InvalidDomainError, so nothing is sent, when a domain cannot be repaired", () => {
        expect(() => buildWebSearchTool({ allowedDomains: ["*.example.com"] })).toThrow(InvalidDomainError);
    });
});
describe("callWebSearch", () => {
    const realFetch = globalThis.fetch;
    afterEach(() => {
        globalThis.fetch = realFetch;
        vi.restoreAllMocks();
    });
    it("sends a POST to the proxy /responses with a server-side web_search tool", async () => {
        const fetchMock = mockFetchOk(OK_RESPONSE);
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        await callWebSearch("tok", "https://cli-chat-proxy.grok.com/v1", "latest Node.js");
        const [url, init] = searchCall(fetchMock);
        expect(url).toBe("https://cli-chat-proxy.grok.com/v1/responses");
        expect(init.method).toBe("POST");
        expect(init.headers.Authorization).toBe("Bearer tok");
        expect(init.headers["X-XAI-Token-Auth"]).toBe(buildProxyHeaders()["X-XAI-Token-Auth"]);
        const payload = JSON.parse(init.body as string);
        expect(payload.model).toBe(process.env.PI_XAI_WEB_SEARCH_MODEL ?? process.env.PI_XAI_X_SEARCH_MODEL ?? "grok-4.7");
        expect(payload.store).toBe(false);
        expect(payload.input).toEqual([{ role: "user", content: "latest Node.js" }]);
        expect(payload.tools).toEqual([{ type: "web_search" }]);
    });
    it("passes domain filters inside the tool's filters object", async () => {
        const fetchMock = mockFetchOk(OK_RESPONSE);
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        await callWebSearch("tok", "https://p/v1", "grok docs", { allowedDomains: ["docs.x.ai", "x.ai"] });
        const [, init] = searchCall(fetchMock);
        const payload = JSON.parse(init.body as string);
        expect(payload.tools).toEqual([
            { type: "web_search", filters: { allowed_domains: ["docs.x.ai", "x.ai"] } },
        ]);
    });
    it("passes excluded_domains inside filters", async () => {
        const fetchMock = mockFetchOk(OK_RESPONSE);
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        await callWebSearch("tok", "https://p/v1", "grok docs", { excludedDomains: ["grokipedia.com"] });
        const [, init] = searchCall(fetchMock);
        const payload = JSON.parse(init.body as string);
        expect(payload.tools).toEqual([
            { type: "web_search", filters: { excluded_domains: ["grokipedia.com"] } },
        ]);
    });
    it("sends user_location with type approximate", async () => {
        const fetchMock = mockFetchOk(OK_RESPONSE);
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        await callWebSearch("tok", "https://p/v1", "weather today", {
            userLocation: { country: "US", city: "Austin", region: "Texas", timezone: "America/Chicago" },
        });
        const [, init] = searchCall(fetchMock);
        const payload = JSON.parse(init.body as string);
        expect(payload.tools).toEqual([
            {
                type: "web_search",
                user_location: {
                    type: "approximate",
                    country: "US",
                    city: "Austin",
                    region: "Texas",
                    timezone: "America/Chicago",
                },
            },
        ]);
    });
    it("sends empty filters for an empty domain list so a blank array never reaches xAI", async () => {
        const fetchMock = mockFetchOk(OK_RESPONSE);
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        await callWebSearch("tok", "https://p/v1", "grok", { allowedDomains: [], excludedDomains: [] });
        const [, init] = searchCall(fetchMock);
        const payload = JSON.parse(init.body as string);
        expect(payload.tools).toEqual([{ type: "web_search" }]);
    });
    it("extracts the answer text joined across output_text parts", async () => {
        globalThis.fetch = mockFetchOk(OK_RESPONSE) as unknown as typeof globalThis.fetch;
        const result = await callWebSearch("tok", "https://p/v1", "latest Node.js");
        expect(result.answer).toBe("The latest stable version of Node.js is v26.13.1 (LTS). [[1]](https://nodejs.org/en/download)"
            + " See the release schedule.");
    });
    it("collects url_citation annotations, de-duplicated by url and in first-seen order", async () => {
        globalThis.fetch = mockFetchOk(OK_RESPONSE) as unknown as typeof globalThis.fetch;
        const result = await callWebSearch("tok", "https://p/v1", "latest Node.js");
        expect(result.citations).toEqual([
            { url: "https://nodejs.org/en/download", title: "1" },
        ]);
    });
    it("collects the search queries the server ran", async () => {
        globalThis.fetch = mockFetchOk(OK_RESPONSE) as unknown as typeof globalThis.fetch;
        const result = await callWebSearch("tok", "https://p/v1", "latest Node.js");
        expect(result.queries).toEqual(["latest stable Node.js"]);
    });
    it("collects the sources from search actions and the open_page urls", async () => {
        globalThis.fetch = mockFetchOk(OK_RESPONSE) as unknown as typeof globalThis.fetch;
        const result = await callWebSearch("tok", "https://p/v1", "latest Node.js");
        expect(result.sources).toEqual([
            "https://nodejs.org/en/about/previous-releases",
            "https://nodejs.org/en/download",
        ]);
    });
    it("throws WebSearchHttpError carrying the status on a non-ok response", async () => {
        globalThis.fetch = mockFetchStatus(500, "boom") as unknown as typeof globalThis.fetch;
        await expect(callWebSearch("tok", "https://p/v1", "x")).rejects.toMatchObject({
            name: "WebSearchHttpError",
            status: 500,
        });
    });
    it("carries the proxy's invalid-argument message in detail on a 400, so the caller learns which input was wrong", async () => {
        globalThis.fetch = mockFetchStatus(400, INVALID_ARGUMENT_BODY) as unknown as typeof globalThis.fetch;
        const err = await callWebSearch("tok", "https://p/v1", "x").catch((e) => e);
        expect(err).toBeInstanceOf(WebSearchHttpError);
        expect(err.status).toBe(400);
        expect(err.detail).toBe("invalid domains for `allowed_domains`: github.com/owner/repo");
    });
    it("keeps detail undefined on a 400 whose body is not an invalid-argument error", async () => {
        globalThis.fetch = mockFetchStatus(400, "<html>Bad Request</html>") as unknown as typeof globalThis.fetch;
        const err = await callWebSearch("tok", "https://p/v1", "x").catch((e) => e);
        expect(err.status).toBe(400);
        expect(err.detail).toBeUndefined();
    });
    it("keeps detail undefined on a 400 whose body has a different code", async () => {
        const body = JSON.stringify({ code: "rate-limited", error: "slow down" });
        globalThis.fetch = mockFetchStatus(400, body) as unknown as typeof globalThis.fetch;
        const err = await callWebSearch("tok", "https://p/v1", "x").catch((e) => e);
        expect(err.detail).toBeUndefined();
    });
    it("keeps detail undefined on a non-400 status even when the body looks like invalid-argument", async () => {
        globalThis.fetch = mockFetchStatus(401, INVALID_ARGUMENT_BODY) as unknown as typeof globalThis.fetch;
        const err = await callWebSearch("tok", "https://p/v1", "x").catch((e) => e);
        expect(err.status).toBe(401);
        expect(err.detail).toBeUndefined();
    });
    it("reports status 401 on auth failure so the handler can map it", async () => {
        globalThis.fetch = mockFetchStatus(401, "unauthorized") as unknown as typeof globalThis.fetch;
        const err = await callWebSearch("tok", "https://p/v1", "x").catch((e) => e);
        expect(err).toBeInstanceOf(WebSearchHttpError);
        expect((err as WebSearchHttpError).status).toBe(401);
    });
    it("sends reasoning effort low so the proxy returns less encrypted reasoning", async () => {
        const fetchMock = mockFetchOk(OK_RESPONSE);
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        await callWebSearch("tok", "https://p/v1", "x");
        const payload = JSON.parse(searchCall(fetchMock)[1].body as string);
        expect(payload.reasoning).toEqual({ effort: "low" });
    });
    it("sends no reasoning object when the search effort is set to default", async () => {
        const saved = process.env.PI_XAI_SEARCH_REASONING_EFFORT;
        process.env.PI_XAI_SEARCH_REASONING_EFFORT = "default";
        try {
            const fetchMock = mockFetchOk(OK_RESPONSE);
            globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
            await callWebSearch("tok", "https://p/v1", "x");
            const payload = JSON.parse(searchCall(fetchMock)[1].body as string);
            expect(payload).not.toHaveProperty("reasoning");
        }
        finally {
            if (saved === undefined)
                delete process.env.PI_XAI_SEARCH_REASONING_EFFORT;
            else
                process.env.PI_XAI_SEARCH_REASONING_EFFORT = saved;
        }
    });
    it("accepts a body over the old 256 KiB cap, which a multi-hop search reaches through encrypted reasoning", async () => {
        const reasoning = Array.from({ length: 21 }, (_, i) => ({
            type: "reasoning",
            summary: [],
            encrypted_content: `${i}`.padStart(2, "0") + "A".repeat(16 * 1024),
        }));
        const body = { output: [...reasoning, ...OK_RESPONSE.output] };
        const bytes = Buffer.byteLength(JSON.stringify(body), "utf8");
        expect(bytes).toBeGreaterThan(256 * 1024);
        expect(bytes).toBeLessThanOrEqual(WEB_SEARCH_MAX_RESPONSE_BYTES);
        const fetchMock = mockFetchOk(body);
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        const result = await callWebSearch("tok", "https://p/v1", "x");
        expect(result.answer).toContain("v26.13.1");
    });
    it("accepts a multi-hop response with more output items and sources than the shared 64-item array default", async () => {
        const body = multiHopResponse(40, 40);
        expect(body.output.length).toBeGreaterThan(64);
        const bytes = Buffer.byteLength(JSON.stringify(body), "utf8");
        expect(bytes).toBeLessThan(WEB_SEARCH_MAX_RESPONSE_BYTES);
        const fetchMock = mockFetchOk(body);
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        const result = await callWebSearch("tok", "https://p/v1", "x");
        expect(result.answer).toBe("Multi-hop answer.");
        expect(result.citations).toHaveLength(40 * 40);
        expect(result.queries).toHaveLength(40);
        expect(result.sources).toHaveLength(40 * 40 + 40);
    });
    it("accepts a 4096-item output array, over the old 2048-node ceiling, because the byte cap is the only bound", async () => {
        const fetchMock = mockFetchOk(multiHopResponse(2048, 0));
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        const result = await callWebSearch("tok", "https://p/v1", "x");
        expect(result.answer).toBe("Multi-hop answer.");
        expect(result.queries).toHaveLength(2048);
    });
    it("still rejects a body over the raised cap", async () => {
        const padding = "A".repeat(WEB_SEARCH_MAX_RESPONSE_BYTES);
        const fetchMock = mockFetchOk({ output: [], padding });
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        await expect(callWebSearch("tok", "https://p/v1", "x")).rejects.toBeInstanceOf(ResponseSizeError);
    });
    it("returns (no results) with no citations when there is no output_text", async () => {
        globalThis.fetch = mockFetchOk({ output: [] }) as unknown as typeof globalThis.fetch;
        const result = await callWebSearch("tok", "https://p/v1", "x");
        expect(result.answer).toBe("(no results)");
        expect(result.citations).toBeUndefined();
        expect(result.queries).toBeUndefined();
        expect(result.sources).toBeUndefined();
    });
});
describe("formatWebSearchError", () => {
    it("maps a 401 to a re-login hint carrying the status", () => {
        const out = formatWebSearchError(new WebSearchHttpError(401));
        expect(out.status).toBe(401);
        expect(out.text).toMatch(/re-authenticate/i);
    });
    it("surfaces a non-401 HTTP error message with its status", () => {
        const out = formatWebSearchError(new WebSearchHttpError(500));
        expect(out.status).toBe(500);
        expect(out.text).toContain("x_web_search failed");
        expect(out.text).toContain("500");
    });
    it("surfaces a generic error with no status", () => {
        const out = formatWebSearchError(new Error("network down"));
        expect(out.status).toBeUndefined();
        expect(out.text).toContain("network down");
    });
    it("stringifies a non-Error throw", () => {
        const out = formatWebSearchError("oops");
        expect(out.status).toBeUndefined();
        expect(out.text).toContain("oops");
    });
    it("appends the invalid-argument detail to a 400, since it names the caller's own bad input", () => {
        const out = formatWebSearchError(new WebSearchHttpError(400, "invalid domains for `allowed_domains`: github.com/owner/repo"));
        expect(out.status).toBe(400);
        expect(out.text).toBe("x_web_search failed: HTTP 400: invalid domains for `allowed_domains`: github.com/owner/repo");
    });
    it("maps InvalidDomainError to a message that tells the model to pass a bare hostname", () => {
        const out = formatWebSearchError(new InvalidDomainError("*.example.com"));
        expect(out.status).toBeUndefined();
        expect(out.text).toBe("x_web_search failed: invalid domain '*.example.com'. Pass a bare hostname such as example.com, "
            + "without scheme, path, port, or wildcard.");
    });
});
describe("formatWebSearchResult", () => {
    it("renders the answer followed by the citations", () => {
        const text = formatWebSearchResult({
            answer: "Node.js v26 is latest.",
            citations: [{ url: "https://nodejs.org/en/download", title: "Node.js" }],
        });
        expect(text).toBe("Node.js v26 is latest.\n\nSources:\n- Node.js https://nodejs.org/en/download");
    });
    it("drops a numeric-only citation title, which is xAI's footnote number", () => {
        const text = formatWebSearchResult({
            answer: "a",
            citations: [{ url: "https://x.ai", title: "1" }],
        });
        expect(text).toBe("a\n\nSources:\n- https://x.ai");
    });
    it("omits the Sources block when there are no citations", () => {
        const text = formatWebSearchResult({ answer: "nothing found" });
        expect(text).toBe("nothing found");
        expect(text).not.toContain("Sources");
    });
    it("lists the queries the server ran under a Queries heading", () => {
        const text = formatWebSearchResult({
            answer: "a",
            queries: ["nodejs latest", "nodejs lts"],
        });
        expect(text).toContain("\n\nQueries:\n- nodejs latest\n- nodejs lts");
    });
    it("separates the citations and queries blocks with one blank line", () => {
        const text = formatWebSearchResult({
            answer: "a",
            citations: [{ url: "https://x.ai" }],
            queries: ["q"],
        });
        expect(text).toBe("a\n\nSources:\n- https://x.ai\n\nQueries:\n- q");
    });
});
function fakePi() {
    const registered: Array<{
        name: string;
        description: string;
        execute: Function;
    }> = [];
    const pi = {
        registerTool(tool: {
            name: string;
            description: string;
            execute: Function;
        }) {
            registered.push(tool);
        },
    } as unknown as ExtensionAPI;
    return { pi, registered };
}
function toolCtx(apiKey: string | null) {
    return {
        modelRegistry: {
            getApiKeyForProvider: async () => apiKey,
        },
    } as unknown as ExtensionContext;
}
describe("registerWebSearchTool", () => {
    const realFetch = globalThis.fetch;
    afterEach(() => {
        globalThis.fetch = realFetch;
        vi.restoreAllMocks();
    });
    it("registers a tool named x_web_search", () => {
        const { pi, registered } = fakePi();
        registerWebSearchTool(pi);
        expect(registered.map((t) => t.name)).toEqual(["x_web_search"]);
    });
    it("documents valid and invalid domain use in the tool description, using example.com", () => {
        const { pi, registered } = fakePi();
        registerWebSearchTool(pi);
        const desc: string = registered[0].description;
        for (const valid of ["example.com", "docs.example.com"]) {
            expect(desc).toContain(`"${valid}"`);
        }
        for (const invalid of ["https://example.com", "example.com/docs", "*.example.com"]) {
            expect(desc).toContain(`"${invalid}"`);
        }
        expect(desc).toMatch(/max 5/i);
        expect(desc).toMatch(/bare hostname/i);
    });
    it("repairs URL-shaped allowed_domains before the request is sent", async () => {
        const fetchMock = mockFetchOk(OK_RESPONSE);
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        const { pi, registered } = fakePi();
        registerWebSearchTool(pi);
        const result = await registered[0].execute("id", { query: "q", allowed_domains: ["https://github.com/owner/repo", "huggingface.co"] }, undefined, undefined, toolCtx("tok"));
        expect(result.isError).toBeUndefined();
        const [, init] = searchCall(fetchMock);
        expect(JSON.parse(init.body as string).tools).toEqual([
            { type: "web_search", filters: { allowed_domains: ["github.com", "huggingface.co"] } },
        ]);
    });
    it("returns an error result and sends no request when a domain cannot be repaired", async () => {
        const fetchMock = mockFetchOk(OK_RESPONSE);
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        const { pi, registered } = fakePi();
        registerWebSearchTool(pi);
        const result = await registered[0].execute("id", { query: "q", allowed_domains: ["*.example.com"] }, undefined, undefined, toolCtx("tok"));
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/invalid domain '\*\.example\.com'/);
        expect(result.content[0].text).toMatch(/bare hostname such as example\.com/);
        expect(fetchMock).not.toHaveBeenCalled();
    });
    it("returns an error result when there are no xAI credentials", async () => {
        const { pi, registered } = fakePi();
        registerWebSearchTool(pi);
        const result = await registered[0].execute("id", { query: "x" }, undefined, undefined, toolCtx(null));
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/no xAI credentials/);
    });
    it("returns the formatted answer with citations on the happy path", async () => {
        globalThis.fetch = mockFetchOk(OK_RESPONSE) as unknown as typeof globalThis.fetch;
        const { pi, registered } = fakePi();
        registerWebSearchTool(pi);
        const result = await registered[0].execute("id", { query: "latest Node.js", allowed_domains: ["nodejs.org"] }, undefined, undefined, toolCtx("tok"));
        expect(result.isError).toBeUndefined();
        expect(result.content[0].text).toBe("The latest stable version of Node.js is v26.13.1 (LTS). [[1]](https://nodejs.org/en/download)"
            + " See the release schedule."
            + "\n\nSources:\n- https://nodejs.org/en/download"
            + "\n\nQueries:\n- latest stable Node.js");
    });
    it("sends user_location only when a location field is set", async () => {
        const fetchMock = mockFetchOk(OK_RESPONSE);
        globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
        const { pi, registered } = fakePi();
        registerWebSearchTool(pi);
        await registered[0].execute("id", { query: "weather" }, undefined, undefined, toolCtx("tok"));
        const [, init] = searchCall(fetchMock);
        expect(JSON.parse(init.body as string).tools).toEqual([{ type: "web_search" }]);
    });
    it("maps a 401 to a re-login hint with the status in details", async () => {
        globalThis.fetch = mockFetchStatus(401, "unauthorized") as unknown as typeof globalThis.fetch;
        const { pi, registered } = fakePi();
        registerWebSearchTool(pi);
        const result = await registered[0].execute("id", { query: "x" }, undefined, undefined, toolCtx("tok"));
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/re-authenticate/);
        expect(result.details).toEqual({ status: 401 });
    });
    it("returns an error result with no status when the call throws a plain Error", async () => {
        globalThis.fetch = vi.fn().mockRejectedValue(new Error("network down")) as unknown as typeof globalThis.fetch;
        const { pi, registered } = fakePi();
        registerWebSearchTool(pi);
        const result = await registered[0].execute("id", { query: "x" }, undefined, undefined, toolCtx("tok"));
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("network down");
        expect(result.details).toEqual({});
    });
    it("surfaces the proxy's invalid-argument detail on a 400 so the model can correct the call", async () => {
        globalThis.fetch = mockFetchStatus(400, INVALID_ARGUMENT_BODY) as unknown as typeof globalThis.fetch;
        const { pi, registered } = fakePi();
        registerWebSearchTool(pi);
        const result = await registered[0].execute("id", { query: "x" }, undefined, undefined, toolCtx("tok"));
        expect(result.isError).toBe(true);
        expect(result.details).toEqual({ status: 400 });
        expect(result.content[0].text).toBe("x_web_search failed: HTTP 400: invalid domains for `allowed_domains`: github.com/owner/repo");
    });
});
describe("resolveSearchReasoning", () => {
    const saved = process.env.PI_XAI_SEARCH_REASONING_EFFORT;
    afterEach(() => {
        if (saved === undefined)
            delete process.env.PI_XAI_SEARCH_REASONING_EFFORT;
        else
            process.env.PI_XAI_SEARCH_REASONING_EFFORT = saved;
    });
    it("defaults to low effort, which measured 3x smaller and 2x faster than the model default", () => {
        delete process.env.PI_XAI_SEARCH_REASONING_EFFORT;
        expect(resolveSearchReasoning()).toEqual({ effort: "low" });
    });
    it("passes a listed effort through", () => {
        process.env.PI_XAI_SEARCH_REASONING_EFFORT = "medium";
        expect(resolveSearchReasoning()).toEqual({ effort: "medium" });
    });
    it("drops the reasoning object on default so the model picks its own effort", () => {
        process.env.PI_XAI_SEARCH_REASONING_EFFORT = "default";
        expect(resolveSearchReasoning()).toBeUndefined();
    });
    it("falls back to low on an unknown value so a typo cannot send a rejected effort", () => {
        process.env.PI_XAI_SEARCH_REASONING_EFFORT = "turbo";
        expect(resolveSearchReasoning()).toEqual({ effort: "low" });
    });
    it("ignores case and whitespace", () => {
        process.env.PI_XAI_SEARCH_REASONING_EFFORT = " High ";
        expect(resolveSearchReasoning()).toEqual({ effort: "high" });
    });
});
describe("resolveWebSearchModel", () => {
    const saved = { ...process.env };
    afterEach(() => {
        for (const k of ["PI_XAI_WEB_SEARCH_MODEL", "PI_XAI_X_SEARCH_MODEL"]) {
            if (saved[k] === undefined)
                delete process.env[k];
            else
                process.env[k] = saved[k];
        }
    });
    it("prefers PI_XAI_WEB_SEARCH_MODEL over every other source", () => {
        process.env.PI_XAI_WEB_SEARCH_MODEL = "grok-4.5";
        process.env.PI_XAI_X_SEARCH_MODEL = "grok-4.6";
        expect(resolveWebSearchModel()).toBe("grok-4.5");
    });
    it("falls back to PI_XAI_X_SEARCH_MODEL so one variable pins both tools", () => {
        delete process.env.PI_XAI_WEB_SEARCH_MODEL;
        process.env.PI_XAI_X_SEARCH_MODEL = "grok-4.6";
        expect(resolveWebSearchModel()).toBe("grok-4.6");
    });
});
