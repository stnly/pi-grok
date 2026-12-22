import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COST_GROK_4_6, COST_GROK_4_7, FALLBACK_MODELS, CLI_PROXY_BASE_URL as CLI_PROXY_URL, buildProxyHeaders, applyDiscoveredModels, filterModelsByEnv, mergeDiscoveredModels, mergeLiveModels, rebuildModelsForOAuth, resetDiscoveryForTests, discoveryStatus, supportsReasoningEffort, thinkingLevelMapFor, triggerDiscovery, refreshCatalogNow, onCatalogUpdated, _setCatalogCachePathForTests, _setDiscoveryRetryDelaysForTests, CLIENT_VERSION_FLOOR, compareVersions, resetClientVersionForTests, resolveClientVersion, CATALOG_CACHE_SCHEMA_VERSION, CATALOG_FRESH_TTL_MS, CATALOG_MAX_STALE_MS, loadCachedCatalog, serializeCatalog, writeCachedCatalog } from "../../src/pi/models.js";

{
const versionOverride = process.env.PI_XAI_CLIENT_VERSION;
beforeEach(() => {
    delete process.env.PI_XAI_CLIENT_VERSION;
});
afterEach(() => {
    if (versionOverride === undefined)
        delete process.env.PI_XAI_CLIENT_VERSION;
    else
        process.env.PI_XAI_CLIENT_VERSION = versionOverride;
});
describe("FALLBACK_MODELS", () => {
    it("includes grok-4.5", () => {
        const m = FALLBACK_MODELS.find((x) => x.id === "grok-4.5");
        expect(m).toBeDefined();
        expect(m?.name).toBe("Grok 4.5");
        expect(m?.reasoning).toBe(true);
        expect(m?.input).toEqual(["text", "image"]);
        expect(m?.contextWindow).toBe(500000);
    });
    it("includes grok-4.6", () => {
        const m = FALLBACK_MODELS.find((x) => x.id === "grok-4.6");
        expect(m).toBeDefined();
        expect(m?.name).toBe("Grok 4.6");
        expect(m?.reasoning).toBe(true);
        expect(m?.input).toEqual(["text", "image"]);
        expect(m?.contextWindow).toBe(500000);
        expect(m?.cost).toEqual(COST_GROK_4_6);
    });
    it("includes grok-4.7", () => {
        const m = FALLBACK_MODELS.find((x) => x.id === "grok-4.7");
        expect(m).toBeDefined();
        expect(m?.name).toBe("Grok 4.7");
        expect(m?.reasoning).toBe(true);
        expect(m?.input).toEqual(["text", "image"]);
        expect(m?.contextWindow).toBe(500000);
        expect(m?.cost).toEqual(COST_GROK_4_7);
    });
    it("grok-4.5 carries the observed max output tokens (128k)", () => {
        const m = FALLBACK_MODELS.find((x) => x.id === "grok-4.5");
        expect(m?.maxTokens).toBe(131072);
    });
    it("carries no routing hints (routing is owned by rebuildModelsForOAuth)", () => {
        for (const m of FALLBACK_MODELS) {
            expect(m.baseUrl).toBeUndefined();
            expect(m.headers).toBeUndefined();
        }
    });
});
describe("buildProxyHeaders", () => {
    let headersDir: string;
    beforeEach(async () => {
        headersDir = await mkdtemp(join(tmpdir(), "pi-grok-headers-"));
        process.env.PI_CODING_AGENT_DIR = headersDir;
    });
    afterEach(async () => {
        delete process.env.PI_CODING_AGENT_DIR;
        await rm(headersDir, { recursive: true, force: true });
    });
    it("carries the client identity, version, mode, and auth headers the proxy expects", () => {
        const h = buildProxyHeaders();
        expect(h["x-grok-client-identifier"]).toBe("grok-shell");
        expect(h["User-Agent"]).toMatch(/^grok-shell\/1\.0\.46 \((macos|windows|linux); (aarch64|x86_64)\)$/);
        expect(h["x-grok-client-version"]).toBe("1.0.46");
        expect(h["x-grok-client-mode"]).toBe("interactive");
        expect(h["X-XAI-Token-Auth"]).toBe("xai-grok-cli");
        expect(h["x-authenticateresponse"]).toBe("authenticate-response");
        expect(h["x-grok-client-surface"]).toBeUndefined();
    });
    it("omits x-grok-model-override for non-inference calls", () => {
        expect(buildProxyHeaders()["x-grok-model-override"]).toBeUndefined();
    });
    it("adds x-grok-model-override for an inference model", () => {
        expect(buildProxyHeaders("grok-4.5")["x-grok-model-override"]).toBe("grok-4.5");
    });
    it("returns a fresh object per call (no shared reference)", () => {
        expect(buildProxyHeaders()).not.toBe(buildProxyHeaders());
    });
    it("picks up a client version cached after the first call", async () => {
        expect(buildProxyHeaders()["x-grok-client-version"]).toBe("1.0.46");
        await mkdir(join(headersDir, "cache", "pi-grok"), { recursive: true });
        await writeFile(join(headersDir, "cache", "pi-grok", "version.json"), JSON.stringify({
            version: "1.2.3",
            fetchedAt: Date.now() }));
        const next = buildProxyHeaders("grok-4.7");
        expect(next["x-grok-client-version"]).toBe("1.2.3");
        expect(next["User-Agent"]).toMatch(/^grok-shell\/1\.2\.3 /);
    });
});
describe("COST_GROK_4_6", () => {
    it("matches the grok-4.6 rate, with the long-context tier", () => {
        expect(COST_GROK_4_6.input).toBe(2);
        expect(COST_GROK_4_6.output).toBe(6);
        expect(COST_GROK_4_6.cacheRead).toBe(0.5);
        expect(COST_GROK_4_6.cacheWrite).toBe(0);
        expect(COST_GROK_4_6.tiers).toEqual([
            { inputTokensAbove: 200000, input: 4, output: 12, cacheRead: 1, cacheWrite: 0 },
        ]);
    });
});
describe("FALLBACK_MODELS pricing", () => {
    it("grok-4.5 caches cheaper than grok-4.6 and grok-4.7", () => {
        const g45 = FALLBACK_MODELS.find((x) => x.id === "grok-4.5");
        expect(g45?.cost.cacheRead).toBe(0.3);
        expect(g45?.cost.tiers?.[0].cacheRead).toBe(0.6);
        for (const id of ["grok-4.6", "grok-4.7"]) {
            const m = FALLBACK_MODELS.find((x) => x.id === id);
            expect(m?.cost.cacheRead).toBe(0.5);
            expect(m?.cost.tiers?.[0].cacheRead).toBe(1);
        }
    });
});
describe("supportsReasoningEffort", () => {
    it("returns true for grok-4.5", () => {
        expect(supportsReasoningEffort("grok-4.5")).toBe(true);
    });
    it("returns true for grok-4.6", () => {
        expect(supportsReasoningEffort("grok-4.6")).toBe(true);
    });
    it("returns true for grok-4.7", () => {
        expect(supportsReasoningEffort("grok-4.7")).toBe(true);
        expect(supportsReasoningEffort("xai-oauth/grok-4.7")).toBe(true);
    });
    it("returns true for grok-4.5 with provider prefix", () => {
        expect(supportsReasoningEffort("xai-oauth/grok-4.5")).toBe(true);
    });
    it("returns false for a model outside the allowlist", () => {
        expect(supportsReasoningEffort("grok-imagine-image")).toBe(false);
    });
});
describe("supportsReasoningEffort with a live catalog", () => {
    const originalFetch = globalThis.fetch;
    function stubCatalog(data: Array<Record<string, unknown>>): void {
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ data }), {
            status: 200,
            headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch;
    }
    beforeEach(() => {
        resetDiscoveryForTests();
        _setCatalogCachePathForTests("");
    });
    afterEach(() => {
        globalThis.fetch = originalFetch;
        resetDiscoveryForTests();
        vi.clearAllMocks();
    });
    it("switches effort on for an id the fallback list has never seen", async () => {
        expect(supportsReasoningEffort("grok-4.8")).toBe(false);
        stubCatalog([{ id: "grok-4.8", context_window: 500000, supports_reasoning_effort: true }]);
        await refreshCatalogNow("token");
        expect(supportsReasoningEffort("grok-4.8")).toBe(true);
        expect(supportsReasoningEffort("xai-oauth/grok-4.8")).toBe(true);
        expect(thinkingLevelMapFor("grok-4.8", true)).toEqual({ off: null, minimal: null, xhigh: "xhigh" });
    });
    it("honours an explicit false over the prefix list", async () => {
        stubCatalog([{ id: "grok-4.5", context_window: 500000, supports_reasoning_effort: false }]);
        await refreshCatalogNow("token");
        expect(supportsReasoningEffort("grok-4.5")).toBe(false);
    });
    it("keeps the prefix fallback when the catalog entry omits the flag", async () => {
        stubCatalog([
            { id: "grok-4.7", context_window: 500000 },
            { id: "grok-9-new", context_window: 200000 },
        ]);
        await refreshCatalogNow("token");
        expect(supportsReasoningEffort("grok-4.7")).toBe(true);
        expect(supportsReasoningEffort("grok-9-new")).toBe(false);
    });
    it("reverts to the prefix list once the discovery cache is cleared", async () => {
        stubCatalog([{ id: "grok-4.8", supports_reasoning_effort: true }]);
        await refreshCatalogNow("token");
        expect(supportsReasoningEffort("grok-4.8")).toBe(true);
        resetDiscoveryForTests();
        expect(supportsReasoningEffort("grok-4.8")).toBe(false);
    });
});
describe("thinkingLevelMapFor", () => {
    it("exposes low/medium/high/xhigh for an effort-capable reasoning model", () => {
        expect(thinkingLevelMapFor("grok-4.5", true)).toEqual({ off: null, minimal: null, xhigh: "xhigh" });
    });
    it("exposes low/medium/high/xhigh for grok-4.6", () => {
        expect(thinkingLevelMapFor("grok-4.6", true)).toEqual({ off: null, minimal: null, xhigh: "xhigh" });
    });
    it("honors a provider-qualified id", () => {
        expect(thinkingLevelMapFor("xai-oauth/grok-4.7", true)).toEqual({ off: null, minimal: null, xhigh: "xhigh" });
    });
    it("returns undefined for a model outside the allowlist", () => {
        expect(thinkingLevelMapFor("grok-imagine-image", true)).toBeUndefined();
    });
    it("returns undefined for a non-reasoning model", () => {
        expect(thinkingLevelMapFor("grok-4.7", false)).toBeUndefined();
    });
});
describe("filterModelsByEnv", () => {
    it("returns the list unchanged when env ids are empty", () => {
        expect(filterModelsByEnv(FALLBACK_MODELS, [])).toEqual(FALLBACK_MODELS);
    });
    it("filters and reorders by the env id list", () => {
        const filtered = filterModelsByEnv(FALLBACK_MODELS, ["grok-4.5", "grok-4.7"]);
        expect(filtered.map((m) => m.id)).toEqual(["grok-4.5", "grok-4.7"]);
    });
    it("synthesizes a default entry for unknown env ids", () => {
        const filtered = filterModelsByEnv(FALLBACK_MODELS, ["grok-custom"]);
        expect(filtered).toHaveLength(1);
        expect(filtered[0].id).toBe("grok-custom");
        expect(filtered[0].baseUrl).toBeUndefined();
    });
    it("returns copies, not the fallback object references, so callers cannot mutate the source", () => {
        const empty = filterModelsByEnv(FALLBACK_MODELS, []);
        expect(empty).toEqual(FALLBACK_MODELS);
        expect(empty[0]).not.toBe(FALLBACK_MODELS[0]);
        const filtered = filterModelsByEnv(FALLBACK_MODELS, ["grok-4.5"]);
        const source = FALLBACK_MODELS.find((m) => m.id === "grok-4.5")!;
        expect(filtered[0]).not.toBe(source);
        filtered[0].contextWindow = 1;
        expect(source.contextWindow).not.toBe(1);
    });
});
describe("mergeLiveModels", () => {
    const base = FALLBACK_MODELS;
    it("returns the base list when the live response is null", () => {
        expect(mergeLiveModels(base, null)).toEqual(base);
    });
    it("returns the base list when the live response has no data array", () => {
        expect(mergeLiveModels(base, { data: undefined } as any)).toEqual(base);
    });
    it("reads the cli-chat-proxy field names (context_window, name, effort)", () => {
        const merged = mergeLiveModels(base, {
            data: [{
                    id: "grok-9",
                    name: "Grok Nine",
                    context_window: 777000,
                    supports_reasoning_effort: true }] });
        const m = merged.find((x) => x.id === "grok-9");
        expect(m).toBeDefined();
        expect(m?.name).toBe("Grok Nine");
        expect(m?.contextWindow).toBe(777000);
        expect(m?.reasoning).toBe(true);
        expect(m?.thinkingLevelMap).toEqual({ off: null, minimal: null, xhigh: "xhigh" });
        const known = mergeLiveModels(base, {
            data: [{ id: "grok-4.5", context_window: 424000, name: "Grok 4.5" }] }).find((x) => x.id === "grok-4.5");
        expect(known?.contextWindow).toBe(424000);
    });
    it("uses the largest context_windows entry, not the default context_window", () => {
        for (const id of ["grok-4.5", "grok-4.6", "grok-4.7"]) {
            const merged = mergeLiveModels(base, {
                data: [{ id, context_window: 256000, context_windows: [256000, 500000] }] }).find((x) => x.id === id);
            expect(merged?.contextWindow).toBe(500000);
        }
    });
    it("appends a newly discovered model id with sensible defaults", () => {
        const merged = mergeLiveModels(base, {
            data: [{ id: "grok-9", context_length: 2000000, max_output_tokens: 64000 }] });
        const m = merged.find((x) => x.id === "grok-9");
        expect(m).toBeDefined();
        expect(m?.contextWindow).toBe(2000000);
        expect(m?.maxTokens).toBe(64000);
        expect(m?.input).toEqual(["text", "image"]);
        expect(m?.reasoning).toBe(true);
    });
    it("lets live catalog fields override base metadata for a known id", () => {
        const merged = mergeLiveModels(base, {
            data: [
                { id: "grok-4.5", context_length: 999, max_output_tokens: 999 },
            ] });
        const m = merged.find((x) => x.id === "grok-4.5")!;
        expect(m.contextWindow).toBe(999);
        expect(m.maxTokens).toBe(999);
        expect(m.name).toBe("Grok 4.5");
        expect(m.cost.cacheRead).toBe(0.3);
        expect(m.cost.tiers?.[0].cacheRead).toBe(0.6);
    });
    it("does not set routing: merge is enrichment only", () => {
        const merged = mergeLiveModels(base, {
            data: [{ id: "grok-4.5", context_length: 500000 }] });
        const m = merged.find((x) => x.id === "grok-4.5")!;
        expect(m.baseUrl).toBeUndefined();
        expect(m.headers).toBeUndefined();
        const fresh = merged.find((x) => x.id === "grok-9-future" || undefined);
        if (fresh) {
            expect(fresh.baseUrl).toBeUndefined();
            expect(fresh.headers).toBeUndefined();
        }
    });
    it("filters out non-chat entries (embeddings, tts, grok-imagine)", () => {
        const merged = mergeLiveModels(base, {
            data: [
                { id: "grok-4.5" },
                { id: "embedding-001" },
                { id: "tts-1" },
                { id: "grok-imagine-image" },
                { id: "grok-imagine-video-1.5" },
            ] });
        const ids = merged.map((x) => x.id);
        expect(ids).not.toContain("embedding-001");
        expect(ids).not.toContain("tts-1");
        expect(ids).not.toContain("grok-imagine-image");
        expect(ids).not.toContain("grok-imagine-video-1.5");
    });
    it("keeps base models that are absent from the live response", () => {
        const merged = mergeLiveModels(base, { data: [{ id: "grok-4.5" }] });
        for (const fb of base) {
            expect(merged.some((x) => x.id === fb.id)).toBe(true);
        }
    });
});
describe("applyDiscoveredModels + env filter", () => {
    beforeEach(() => {
        resetDiscoveryForTests();
        _setCatalogCachePathForTests("");
    });
    afterEach(() => {
        resetDiscoveryForTests();
    });
    it("re-applies the env filter after discovery so new ids stay out", () => {
        const body = {
            data: [
                { id: "grok-4.5", context_length: 500000 },
                { id: "grok-9-future", context_length: 2000000 },
            ] };
        const base = FALLBACK_MODELS.filter((m) => m.id === "grok-4.7");
        const merged = mergeLiveModels(base, body);
        const filtered = filterModelsByEnv(merged, ["grok-4.7"]);
        expect(filtered.map((m) => m.id)).toEqual(["grok-4.7"]);
        expect(filtered.some((m) => m.id === "grok-9-future")).toBe(false);
    });
    it("returns the base list when the discovery cache is empty", () => {
        const base = FALLBACK_MODELS.filter((m) => m.id === "grok-4.5");
        expect(applyDiscoveredModels(base, [])).toEqual(base);
    });
});
describe("rebuildModelsForOAuth", () => {
    beforeEach(() => {
        resetDiscoveryForTests();
        _setCatalogCachePathForTests("");
    });
    afterEach(() => {
        resetDiscoveryForTests();
    });
    const foreign = {
        id: "claude-sonnet",
        name: "Claude Sonnet",
        provider: "anthropic",
        api: "anthropic-messages",
        baseUrl: "https://api.anthropic.com",
        reasoning: true,
        input: ["text"],
        cost: { input: 3, output: 15, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 200000,
        maxTokens: 8000 };
    const ours = FALLBACK_MODELS.map((m) => ({
        ...m,
        provider: "xai-oauth",
        api: "openai-responses" }));
    it("routes every OAuth model through the CLI proxy with the proxy headers", () => {
        const result = rebuildModelsForOAuth([...ours] as Array<Record<string, unknown>>, "xai-oauth");
        for (const m of result as Array<Record<string, unknown>>) {
            expect(m.baseUrl).toBe(CLI_PROXY_URL);
            expect(m.headers).toEqual(buildProxyHeaders(m.id as string));
        }
    });
    it("routes grok-4.5 through the proxy on the first load (no discovery needed)", () => {
        const bare = FALLBACK_MODELS
            .filter((m) => m.id === "grok-4.5")
            .map((m) => ({ ...m, provider: "xai-oauth", api: "openai-responses" }));
        const result = rebuildModelsForOAuth(bare as Array<Record<string, unknown>>, "xai-oauth");
        expect(result[0].baseUrl).toBe(CLI_PROXY_URL);
        expect(result[0].headers).toEqual(buildProxyHeaders("grok-4.5"));
    });
    it("stamps api/provider on entries that lack them", () => {
        const result = rebuildModelsForOAuth([...ours] as Array<Record<string, unknown>>, "xai-oauth");
        for (const m of result as Array<Record<string, unknown>>) {
            expect(m.api).toBe("openai-responses");
            expect(m.provider).toBe("xai-oauth");
        }
    });
    it("hides off/minimal and enables xhigh on effort-capable OAuth models", () => {
        const result = rebuildModelsForOAuth([...ours] as Array<Record<string, unknown>>, "xai-oauth");
        const grok45 = result.find((m) => (m as any).id === "grok-4.5") as any;
        expect(grok45.thinkingLevelMap).toEqual({ off: null, minimal: null, xhigh: "xhigh" });
    });
    it("stamps the off map on a discovered effort-capable model", () => {
        const discovered = {
            ...FALLBACK_MODELS[0],
            id: "grok-4.5-preview",
            name: "Grok 4.5 Preview",
            reasoning: true,
            provider: "xai-oauth",
            api: "openai-responses" };
        const result = rebuildModelsForOAuth([discovered] as Array<Record<string, unknown>>, "xai-oauth");
        const found = result.find((m) => (m as any).id === "grok-4.5-preview") as any;
        expect(found.thinkingLevelMap).toEqual({ off: null, minimal: null, xhigh: "xhigh" });
    });
    it("does not stamp a thinkingLevelMap on a non-reasoning model", () => {
        const rebuilt = rebuildModelsForOAuth([{ id: "grok-4.7", reasoning: false }] as Array<Record<string, unknown>>, "xai-oauth");
        expect((rebuilt[0] as any).thinkingLevelMap).toBeUndefined();
        expect((rebuilt[0] as any).reasoning).toBe(false);
    });
    it("preserves non-provider models untouched", () => {
        const result = rebuildModelsForOAuth([foreign, ...ours] as Array<Record<string, unknown>>, "xai-oauth");
        const claude = result.find((m) => (m as any).id === "claude-sonnet") as any;
        expect(claude).toBeDefined();
        expect(claude.provider).toBe("anthropic");
        expect(claude.baseUrl).toBe("https://api.anthropic.com");
    });
    it("re-applies env filter so discovery cannot bypass PI_XAI_OAUTH_MODELS", () => {
        const result = rebuildModelsForOAuth(ours as Array<Record<string, unknown>>, "xai-oauth", ["grok-4.7", "grok-4.5"]);
        expect(result.map((m) => (m as any).id)).toEqual(["grok-4.7", "grok-4.5"]);
    });
});
describe("discovery cache", () => {
    const originalFetch = globalThis.fetch;
    beforeAll(() => {
        globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
            const u = String(url);
            if (!u.endsWith("/models")) {
                return new Response("not found", { status: 404 });
            }
            return new Response(JSON.stringify({
                data: [
                    { id: "grok-4.5", context_length: 500000, max_output_tokens: 30000 },
                    { id: "grok-9-future", context_length: 2000000, max_output_tokens: 64000 },
                    { id: "grok-embedding-v1", context_length: 8000 },
                ] }), { status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch;
    });
    afterAll(() => {
        globalThis.fetch = originalFetch;
    });
    beforeEach(() => {
        resetDiscoveryForTests();
        _setCatalogCachePathForTests("");
    });
    afterEach(() => {
        resetDiscoveryForTests();
        vi.clearAllMocks();
    });
    it("returns the base list unchanged before any fetch completes", () => {
        const before = mergeDiscoveredModels(FALLBACK_MODELS);
        expect(before).toEqual(FALLBACK_MODELS);
    });
    it("refreshCatalogNow merges a live catalog and ignores the discovery TTL", async () => {
        const first = await refreshCatalogNow("token");
        expect(first.find((m) => m.id === "grok-9-future")?.contextWindow).toBe(2000000);
        expect(discoveryStatus().state).toBe("warm");
        const callsBefore = (globalThis.fetch as unknown as {
            mock: {
                calls: unknown[];
            };
        }).mock.calls.length;
        const second = await refreshCatalogNow("token");
        expect(second.find((m) => m.id === "grok-9-future")).toBeDefined();
        expect((globalThis.fetch as unknown as {
            mock: {
                calls: unknown[];
            };
        }).mock.calls.length).toBe(callsBefore + 1);
    });
    it("refreshCatalogNow notifies onCatalogUpdated so the provider re-registers", async () => {
        let hits = 0;
        onCatalogUpdated(() => { hits++; });
        await refreshCatalogNow("token");
        expect(hits).toBe(1);
        onCatalogUpdated(null);
    });
    it("reports cold state before any fetch and warm after", async () => {
        expect(discoveryStatus().state).toBe("cold");
        expect(discoveryStatus().lastError).toBeNull();
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 2000;
        while (discoveryStatus().state !== "warm" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
        }
        const status = discoveryStatus();
        expect(status.state).toBe("warm");
        expect(status.modelCount).toBe(2);
        expect(status.lastError).toBeNull();
        expect(status.fetchedAt).toBeGreaterThan(0);
    });
    it("does not drop a re-trigger when the token has changed", () => {
        triggerDiscovery("token-a", CLI_PROXY_URL);
        triggerDiscovery("token-a", CLI_PROXY_URL);
        triggerDiscovery("token-b", CLI_PROXY_URL);
        expect(discoveryStatus().state).not.toBe("cold");
    });
    it("a superseded fetch does not overwrite the cache or strand the in-flight flag", async () => {
        const sharedFetch = globalThis.fetch;
        let resolveA!: (v: Response) => void;
        const slowA = new Promise<Response>((r) => { resolveA = r; });
        let aCalls = 0;
        globalThis.fetch = (async (input: string | URL | Request) => {
            const url = String(input);
            if (!url.endsWith("/models"))
                return new Response("404", { status: 404 });
            if (aCalls++ === 0)
                return slowA;
            return new Response(JSON.stringify({ data: [
                    { id: "grok-4.5", context_length: 500000 },
                ] }), { status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch;
        try {
            triggerDiscovery("token-a", CLI_PROXY_URL);
            triggerDiscovery("token-b", CLI_PROXY_URL);
            const deadline = Date.now() + 2000;
            while (discoveryStatus().state === "in-flight" && Date.now() < deadline) {
                await new Promise((r) => setTimeout(r, 20));
            }
            expect(discoveryStatus().state).toBe("warm");
            expect(discoveryStatus().modelCount).toBe(1);
            resolveA(new Response(JSON.stringify({ data: [
                    { id: "grok-stale", context_length: 999999 },
                ] }), { status: 200, headers: { "Content-Type": "application/json" } }));
            await new Promise((r) => setTimeout(r, 50));
            const status = discoveryStatus();
            expect(status.modelCount).toBe(1);
            expect(mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-stale")).toBe(false);
            expect(status.state).not.toBe("in-flight");
        }
        finally {
            globalThis.fetch = sharedFetch;
        }
    });
    it("surfaces discovered models after a successful fetch (enrichment only)", async () => {
        triggerDiscovery("token", "https://api.x.ai/v1");
        let merged = mergeDiscoveredModels(FALLBACK_MODELS);
        const deadline = Date.now() + 2000;
        while (!merged.some((m) => m.id === "grok-9-future") && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
            merged = mergeDiscoveredModels(FALLBACK_MODELS);
        }
        const future = merged.find((m) => m.id === "grok-9-future");
        expect(future).toBeDefined();
        expect(future?.contextWindow).toBe(2000000);
        expect(future?.baseUrl).toBeUndefined();
        expect(future?.headers).toBeUndefined();
    });
    it("rebuild routes discovered ids through the proxy once the cache is warm", async () => {
        triggerDiscovery("token", "https://api.x.ai/v1");
        const deadline = Date.now() + 2000;
        while (!mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-9-future") && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
        }
        const ours = FALLBACK_MODELS.map((m) => ({
            ...m,
            provider: "xai-oauth",
            api: "openai-responses" }));
        const foreign = {
            id: "other",
            provider: "other",
            api: "openai-completions",
            baseUrl: "https://example.com" };
        const result = rebuildModelsForOAuth([foreign, ...ours] as Array<Record<string, unknown>>, "xai-oauth");
        const future = result.find((m) => (m as any).id === "grok-9-future") as any;
        expect(future).toBeDefined();
        expect(future.provider).toBe("xai-oauth");
        expect(future.api).toBe("openai-responses");
        expect(future.baseUrl).toBe(CLI_PROXY_URL);
        expect(future.headers).toEqual(buildProxyHeaders("grok-9-future"));
        const g45 = result.find((m) => (m as any).id === "grok-4.5") as any;
        expect(g45.baseUrl).toBe(CLI_PROXY_URL);
        const other = result.find((m) => (m as any).provider === "other") as any;
        expect(other.baseUrl).toBe("https://example.com");
    });
    it("skips a second fetch while the in-memory catalog is still fresh", async () => {
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 2000;
        while (discoveryStatus().state !== "warm" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(discoveryStatus().state).toBe("warm");
        const fetchMock = globalThis.fetch as unknown as {
            mock: {
                calls: unknown[][];
            };
        };
        const modelCalls = () => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/models")).length;
        const before = modelCalls();
        triggerDiscovery("token", CLI_PROXY_URL);
        await new Promise((r) => setTimeout(r, 30));
        expect(modelCalls()).toBe(before);
    });
    it("notifies onCatalogUpdated after a successful fetch", async () => {
        let hits = 0;
        onCatalogUpdated(() => { hits++; });
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 2000;
        while (hits === 0 && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(hits).toBe(1);
        expect(discoveryStatus().state).toBe("warm");
    });
    it("routes the OAuth catalog fetch through the cli-chat-proxy, not api.x.ai", async () => {
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 2000;
        while (!mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-9-future") && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
        }
        const calls = (globalThis.fetch as unknown as {
            mock: {
                calls: [
                    string,
                    unknown
                ][];
            };
        }).mock.calls;
        const modelsCall = calls.find(([url]) => String(url).endsWith("/models"));
        expect(modelsCall).toBeDefined();
        expect(String(modelsCall![0])).toBe(`${CLI_PROXY_URL}/models`);
        const init = modelsCall![1] as Record<string, unknown>;
        expect(init.headers).toMatchObject({
            Authorization: "Bearer token",
            "X-XAI-Token-Auth": "xai-grok-cli" });
    });
    it("retries a transient failure and warms the cache on a later success", async () => {
        _setDiscoveryRetryDelaysForTests([5, 5]);
        let calls = 0;
        globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
            if (!String(url).endsWith("/models"))
                return new Response("404", { status: 404 });
            calls++;
            if (calls < 3)
                return new Response("upstream", { status: 503 });
            return new Response(JSON.stringify({
                data: [{ id: "grok-after-retry", context_length: 500000 }] }), { status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch;
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 2000;
        while (discoveryStatus().state !== "warm" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(discoveryStatus().state).toBe("warm");
        expect(discoveryStatus().lastError).toBeNull();
        expect(mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-after-retry")).toBe(true);
        expect(calls).toBe(3);
    });
    it("records the HTTP status and stops retrying on 401", async () => {
        _setDiscoveryRetryDelaysForTests([5, 5]);
        let calls = 0;
        globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
            if (!String(url).endsWith("/models"))
                return new Response("404", { status: 404 });
            calls++;
            return new Response("expired", { status: 401 });
        }) as typeof fetch;
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 1000;
        while (discoveryStatus().state === "in-flight" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(discoveryStatus().state).toBe("cold");
        expect(discoveryStatus().lastError).toBe("catalog fetch failed (401)");
        await new Promise((r) => setTimeout(r, 40));
        expect(calls).toBe(1);
    });
    it("retries an empty catalog instead of adopting it as warm", async () => {
        _setDiscoveryRetryDelaysForTests([5]);
        let calls = 0;
        globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
            if (!String(url).endsWith("/models"))
                return new Response("404", { status: 404 });
            calls++;
            if (calls === 1) {
                return new Response(JSON.stringify({ data: [] }), {
                    status: 200, headers: { "Content-Type": "application/json" } });
            }
            return new Response(JSON.stringify({
                data: [{ id: "grok-after-empty", context_length: 500000 }] }), { status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch;
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 2000;
        while (discoveryStatus().state !== "warm" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(discoveryStatus().state).toBe("warm");
        expect(mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-after-empty")).toBe(true);
        expect(calls).toBe(2);
    });
    it("exhausts the retry budget and keeps the last error", async () => {
        _setDiscoveryRetryDelaysForTests([5, 5]);
        let calls = 0;
        globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
            if (!String(url).endsWith("/models"))
                return new Response("404", { status: 404 });
            calls++;
            return new Response("upstream", { status: 503 });
        }) as typeof fetch;
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 2000;
        while (discoveryStatus().state === "in-flight" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(discoveryStatus().state).toBe("cold");
        expect(discoveryStatus().lastError).toBe("catalog fetch failed (503)");
        expect(calls).toBe(3);
    });
    it("cancels a pending retry when a newer token supersedes", async () => {
        _setDiscoveryRetryDelaysForTests([200]);
        let calls = 0;
        globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
            if (!String(url).endsWith("/models"))
                return new Response("404", { status: 404 });
            calls++;
            const headers = init?.headers as Record<string, string> | undefined;
            if (headers?.Authorization === "Bearer token-a")
                return new Response("upstream", { status: 503 });
            return new Response(JSON.stringify({
                data: [{ id: "grok-from-b", context_length: 500000 }] }), { status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch;
        triggerDiscovery("token-a", CLI_PROXY_URL);
        const mid = Date.now() + 500;
        while (discoveryStatus().lastError === null && Date.now() < mid) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(discoveryStatus().lastError).toMatch(/503/);
        triggerDiscovery("token-b", CLI_PROXY_URL);
        const deadline = Date.now() + 2000;
        while (discoveryStatus().state !== "warm" && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(discoveryStatus().state).toBe("warm");
        expect(mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-from-b")).toBe(true);
        await new Promise((r) => setTimeout(r, 250));
        expect(calls).toBe(2);
    });
});
describe("on-disk catalog cache", () => {
    const originalFetch = globalThis.fetch;
    let tmpDir: string;
    let cachePath: string;
    beforeAll(async () => {
        tmpDir = await mkdtemp(join(tmpdir(), "pi-grok-cache-"));
        cachePath = join(tmpDir, "cache", "pi-grok", "models.json");
    });
    afterAll(async () => {
        await rm(tmpDir, { recursive: true, force: true });
    });
    beforeEach(() => {
        resetDiscoveryForTests();
        _setCatalogCachePathForTests(cachePath);
        globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
            const u = String(url);
            if (!u.endsWith("/models"))
                return new Response("not found", { status: 404 });
            return new Response(JSON.stringify({ data: [
                    { id: "grok-live", context_length: 800000, max_output_tokens: 32000 },
                ] }), { status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch;
    });
    afterEach(() => {
        resetDiscoveryForTests();
        globalThis.fetch = originalFetch;
    });
    it("adopts a fresh on-disk cache as the in-memory state before fetching", async () => {
        await mkdir(join(tmpDir, "cache", "pi-grok"), { recursive: true });
        const seeded = {
            schemaVersion: 1,
            fetchedAt: Date.now(),
            body: { data: [{ id: "grok-seeded-from-disk", context_length: 100000 }] } };
        await writeFile(cachePath, JSON.stringify(seeded), "utf8");
        let _resolveLive: (r: Response) => void = () => { };
        const held = new Promise<Response>((r) => { _resolveLive = r; });
        globalThis.fetch = vi.fn(async () => held) as typeof fetch;
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 1000;
        while (!mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-seeded-from-disk") && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-seeded-from-disk")).toBe(true);
        _resolveLive(new Response(JSON.stringify({ data: [{ id: "grok-live" }] }), {
            status: 200, headers: { "Content-Type": "application/json" } }));
    });
    it("writes a successful fetch to the cache file", async () => {
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 2000;
        while (!mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-live") && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
        }
        await new Promise((r) => setTimeout(r, 100));
        const text = await readFile(cachePath, "utf8");
        const parsed = JSON.parse(text);
        expect(parsed.schemaVersion).toBe(1);
        expect(parsed.body.data[0].id).toBe("grok-live");
        expect(parsed.fetchedAt).toBeGreaterThan(0);
    });
    it("ignores a corrupt cache file and falls back to the live fetch", async () => {
        await mkdir(join(tmpDir, "cache", "pi-grok"), { recursive: true });
        await writeFile(cachePath, "not-json", "utf8");
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 2000;
        while (!mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-live") && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 20));
        }
        expect(mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-live")).toBe(true);
    });
    it("treats a stale cache as usable and flags it for refresh", async () => {
        const stale = {
            schemaVersion: 1,
            fetchedAt: Date.now() - 20 * 60 * 1000,
            body: { data: [{ id: "grok-stale-from-disk", context_length: 100000 }] } };
        await mkdir(join(tmpDir, "cache", "pi-grok"), { recursive: true });
        await writeFile(cachePath, JSON.stringify(stale), "utf8");
        let _resolveLive: (r: Response) => void = () => { };
        const held = new Promise<Response>((r) => { _resolveLive = r; });
        globalThis.fetch = vi.fn(async () => held) as typeof fetch;
        triggerDiscovery("token", CLI_PROXY_URL);
        const deadline = Date.now() + 1000;
        while (!mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-stale-from-disk") && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(mergeDiscoveredModels(FALLBACK_MODELS).some((m) => m.id === "grok-stale-from-disk")).toBe(true);
        expect(discoveryStatus().lastError).toMatch(/stale|refreshing/i);
        _resolveLive(new Response(JSON.stringify({ data: [{ id: "grok-live" }] }), {
            status: 200, headers: { "Content-Type": "application/json" } }));
    });
});
}

{
describe("compareVersions", () => {
    it("orders by major, then minor, then patch", () => {
        expect(compareVersions("1.2.0", "1.10.0")).toBeLessThan(0);
        expect(compareVersions("2.0.0", "1.9.9")).toBeGreaterThan(0);
        expect(compareVersions("1.0.46", "1.0.46")).toBe(0);
    });
    it("treats a suffix as newer than the bare release", () => {
        expect(compareVersions("1.0.47-alpha", "1.0.47")).toBeGreaterThan(0);
        expect(compareVersions("1.0.47", "1.0.47-alpha")).toBeLessThan(0);
    });
});
describe("resolveClientVersion", () => {
    let tmpDir: string;
    const originalFetch = globalThis.fetch;
    beforeEach(async () => {
        tmpDir = await mkdtemp(join(tmpdir(), "pi-grok-version-"));
        process.env.PI_CODING_AGENT_DIR = tmpDir;
        delete process.env.PI_XAI_CLIENT_VERSION;
        resetClientVersionForTests();
        globalThis.fetch = vi.fn(async () => new Response("not called", { status: 500 })) as typeof fetch;
    });
    afterEach(async () => {
        delete process.env.PI_CODING_AGENT_DIR;
        delete process.env.PI_XAI_CLIENT_VERSION;
        globalThis.fetch = originalFetch;
        await rm(tmpDir, { recursive: true, force: true });
    });
    it("returns the env override and does not fetch", () => {
        process.env.PI_XAI_CLIENT_VERSION = "9.9.9";
        expect(resolveClientVersion()).toBe("9.9.9");
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });
    it("returns the shipped floor when the cache is empty", () => {
        expect(resolveClientVersion()).toBe(CLIENT_VERSION_FLOOR);
    });
    it("returns a cached version newer than the floor", async () => {
        const dir = join(tmpDir, "cache", "pi-grok");
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "version.json"), JSON.stringify({
            version: "1.2.3",
            fetchedAt: Date.now() }));
        expect(resolveClientVersion()).toBe("1.2.3");
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });
    it("ignores a cached version at or below the floor", async () => {
        const dir = join(tmpDir, "cache", "pi-grok");
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "version.json"), JSON.stringify({
            version: "1.0.13",
            fetchedAt: Date.now() }));
        expect(resolveClientVersion()).toBe(CLIENT_VERSION_FLOOR);
    });
    it("writes a fetched version newer than the floor", async () => {
        globalThis.fetch = vi.fn(async () => new Response("1.4.0\n")) as typeof fetch;
        expect(resolveClientVersion()).toBe(CLIENT_VERSION_FLOOR);
        await vi.waitFor(async () => {
            const text = await readFile(join(tmpDir, "cache", "pi-grok", "version.json"), "utf8");
            expect(JSON.parse(text).version).toBe("1.4.0");
        });
    });
    it("does not cache a fetched version at or below the floor", async () => {
        globalThis.fetch = vi.fn(async () => new Response("1.0.46")) as typeof fetch;
        resolveClientVersion();
        await new Promise((r) => setTimeout(r, 50));
        await expect(readFile(join(tmpDir, "cache", "pi-grok", "version.json"), "utf8")).rejects.toThrow();
    });
    it("does not refetch on every call while the pointer is down", async () => {
        const fetchMock = vi.fn(async () => new Response("nope", { status: 500 }));
        globalThis.fetch = fetchMock as typeof fetch;
        resolveClientVersion();
        await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBe(2));
        resolveClientVersion();
        resolveClientVersion();
        await new Promise((r) => setTimeout(r, 50));
        expect(fetchMock.mock.calls.length).toBe(2);
    });
    it("rejects a pointer body that is not a version", async () => {
        globalThis.fetch = vi.fn(async () => new Response("<html>nope</html>")) as typeof fetch;
        resolveClientVersion();
        await new Promise((r) => setTimeout(r, 50));
        await expect(readFile(join(tmpDir, "cache", "pi-grok", "version.json"), "utf8")).rejects.toThrow();
    });
});
}

{
describe("serializeCatalog / loadCachedCatalog", () => {
    it("round-trips a fetched body with a fetchedAt timestamp", () => {
        const fetchedAt = 1700000000000;
        const text = serializeCatalog({ data: [{ id: "grok-4.5" }] }, fetchedAt);
        const result = loadCachedCatalog(text, { fetchedAt: 0, now: fetchedAt + 1000 });
        expect(result?.body).toEqual({ data: [{ id: "grok-4.5" }] });
        expect(result?.fetchedAt).toBe(fetchedAt);
        expect(result?.source).toBe("fresh-cache");
    });
    it("labels a fresh cache as fresh-cache", () => {
        const now = 2000000000000;
        const text = serializeCatalog({ data: [] }, now - 60000);
        const result = loadCachedCatalog(text, { fetchedAt: 0, now });
        expect(result?.source).toBe("fresh-cache");
    });
    it("labels a stale-but-not-expired cache as stale-cache", () => {
        const now = 2000000000000;
        const fetchedAt = now - CATALOG_FRESH_TTL_MS - 1;
        const text = serializeCatalog({ data: [] }, fetchedAt);
        const result = loadCachedCatalog(text, { fetchedAt: 0, now });
        expect(result?.source).toBe("stale-cache");
    });
    it("returns null when the cache is older than the stale window", () => {
        const now = 2000000000000;
        const fetchedAt = now - CATALOG_MAX_STALE_MS - 1;
        const text = serializeCatalog({ data: [] }, fetchedAt);
        const result = loadCachedCatalog(text, { fetchedAt: 0, now });
        expect(result).toBeNull();
    });
    it("accepts a catalog data array larger than the shared default maxArrayItems", () => {
        const data = Array.from({ length: 100 }, (_, i) => ({ id: `grok-${i}` }));
        const now = 2000000000000;
        const text = serializeCatalog({ data }, now);
        const result = loadCachedCatalog(text, { fetchedAt: 0, now });
        expect(result?.body).toEqual({ data });
        expect(result?.source).toBe("fresh-cache");
    });
    it("returns null for an empty string", () => {
        expect(loadCachedCatalog("", { fetchedAt: 0, now: 0 })).toBeNull();
    });
    it("returns null for non-JSON content", () => {
        expect(loadCachedCatalog("not json", { fetchedAt: 0, now: 0 })).toBeNull();
    });
    it("returns null for JSON that is not an object", () => {
        expect(loadCachedCatalog("[1,2,3]", { fetchedAt: 0, now: 0 })).toBeNull();
    });
    it("returns null when the schema version does not match", () => {
        const text = JSON.stringify({
            schemaVersion: CATALOG_CACHE_SCHEMA_VERSION + 1,
            fetchedAt: Date.now(),
            body: { data: [] } });
        expect(loadCachedCatalog(text, { fetchedAt: 0, now: Date.now() })).toBeNull();
    });
    it("returns null when fetchedAt is missing or non-numeric", () => {
        const text = JSON.stringify({
            schemaVersion: CATALOG_CACHE_SCHEMA_VERSION,
            body: { data: [] } });
        expect(loadCachedCatalog(text, { fetchedAt: 0, now: Date.now() })).toBeNull();
    });
    it("returns null when body is missing or not an object", () => {
        const text = JSON.stringify({
            schemaVersion: CATALOG_CACHE_SCHEMA_VERSION,
            fetchedAt: Date.now(),
            body: "not-an-object" });
        expect(loadCachedCatalog(text, { fetchedAt: 0, now: Date.now() })).toBeNull();
    });
    it("returns null when the serialized object is pathologically deep", () => {
        let body: unknown = { id: "deep" };
        for (let i = 0; i < 50; i++)
            body = { nested: body };
        const text = serializeCatalog(body, Date.now());
        expect(loadCachedCatalog(text, { fetchedAt: 0, now: Date.now() })).toBeNull();
    });
    it("returns null for a fetchedAt from the future (clock-skewed past plausible)", () => {
        const text = serializeCatalog({ data: [] }, Date.now() + 100 * 365 * 24 * 60 * 60 * 1000);
        expect(loadCachedCatalog(text, { fetchedAt: 0, now: Date.now() })).toBeNull();
    });
});
describe("writeCachedCatalog", () => {
    let tmpDir: string;
    let cachePath: string;
    beforeEach(async () => {
        tmpDir = await mkdtemp(join(tmpdir(), "pi-grok-cache-"));
        cachePath = join(tmpDir, "cache", "pi-grok", "models.json");
    });
    afterEach(async () => {
        await rm(tmpDir, { recursive: true, force: true });
    });
    it("writes a readable cache file with the serialized body", async () => {
        await writeCachedCatalog(cachePath, { data: [{ id: "grok-4.5" }] }, 1700000000000);
        const text = await readFile(cachePath, "utf8");
        const loaded = loadCachedCatalog(text, { fetchedAt: 0, now: 1700000001000 });
        expect(loaded?.body).toEqual({ data: [{ id: "grok-4.5" }] });
        expect(loaded?.fetchedAt).toBe(1700000000000);
    });
    it("is a no-op when the cache path is empty", async () => {
        await expect(writeCachedCatalog("", { data: [] }, Date.now())).resolves.toBeUndefined();
    });
    it("does not collide when two concurrent writes target the same path", async () => {
        const bodyA = { data: [{ id: "grok-a" }] };
        const bodyB = { data: [{ id: "grok-b" }] };
        await Promise.all([
            writeCachedCatalog(cachePath, bodyA, 1700000000000),
            writeCachedCatalog(cachePath, bodyB, 1700000001000),
        ]);
        const text = await readFile(cachePath, "utf8");
        const loaded = loadCachedCatalog(text, { fetchedAt: 0, now: 1700000002000 });
        expect(loaded).not.toBeNull();
        const ids = (loaded!.body as {
            data?: Array<{
                id: string;
            }>;
        }).data?.map((e) => e.id) ?? [];
        expect(ids.length).toBe(1);
        expect(["grok-a", "grok-b"]).toContain(ids[0]);
        const versionMatches = text.match(/"schemaVersion"/g) ?? [];
        expect(versionMatches).toHaveLength(1);
    });
    it("overwrites an existing cache file atomically", async () => {
        await mkdir(join(tmpDir, "cache", "pi-grok"), { recursive: true });
        await writeFile(cachePath, "corrupt", "utf8");
        await writeCachedCatalog(cachePath, { data: [] }, 1700000000000);
        const text = await readFile(cachePath, "utf8");
        expect(text).not.toBe("corrupt");
        expect(loadCachedCatalog(text, { fetchedAt: 0, now: 1700000001000 })).not.toBeNull();
    });
});
}
