import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { type BoundedJsonOptions, parseBoundedJson, readBoundedJson, readBoundedText, RedirectError, safeFetch } from "./http.js";
export function agentDir(): string {
    const configured = process.env.PI_CODING_AGENT_DIR?.trim();
    return configured ? configured : join(homedir(), ".pi", "agent");
}
export const CLIENT_VERSION_FLOOR = "1.0.46";
export const CLIENT_VERSION_TTL_MS = 24 * 60 * 60 * 1000;
const VERSION_URLS = [
    "https://x.ai/cli/stable",
    "https://storage.googleapis.com/grok-build-public-artifacts/cli/stable",
];
const MAX_POINTER_BYTES = 256;
const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9._]+)?$/;
interface VersionRecord {
    version: string;
    fetchedAt: number;
}
function versionCachePath(): string {
    try {
        return join(agentDir(), "cache", "pi-grok", "version.json");
    }
    catch {
        return "";
    }
}
export function compareVersions(a: string, b: string): number {
    const parse = (v: string) => {
        const [core, suffix] = v.split(/-(.*)/, 2) as [
            string,
            string?
        ];
        const [major, minor, patch] = core.split(".").map(Number);
        return { major, minor, patch, suffix };
    };
    const av = parse(a);
    const bv = parse(b);
    const diff = av.major - bv.major || av.minor - bv.minor || av.patch - bv.patch;
    if (diff !== 0)
        return diff;
    if (av.suffix === bv.suffix)
        return 0;
    if (av.suffix === undefined)
        return -1;
    if (bv.suffix === undefined)
        return 1;
    return av.suffix < bv.suffix ? -1 : 1;
}
function readCache(path: string): VersionRecord | null {
    if (!path)
        return null;
    let text: string;
    try {
        text = readFileSync(path, "utf8");
    }
    catch {
        return null;
    }
    try {
        const parsed = JSON.parse(text) as Partial<VersionRecord>;
        if (typeof parsed.version !== "string" || !VERSION_RE.test(parsed.version))
            return null;
        if (typeof parsed.fetchedAt !== "number" || !Number.isFinite(parsed.fetchedAt))
            return null;
        if (compareVersions(parsed.version, CLIENT_VERSION_FLOOR) <= 0)
            return null;
        return { version: parsed.version, fetchedAt: parsed.fetchedAt };
    }
    catch {
        return null;
    }
}
async function writeCache(path: string, record: VersionRecord): Promise<void> {
    if (!path)
        return;
    const tmpPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(tmpPath, JSON.stringify(record), { mode: 0o600 });
        await rename(tmpPath, path);
    }
    catch {
        try {
            await unlink(tmpPath);
        }
        catch { }
    }
}
async function fetchPointer(url: string): Promise<string | null> {
    const response = await safeFetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok)
        return null;
    const text = (await readBoundedText(response, MAX_POINTER_BYTES)).trim();
    const line = text.split("\n", 1)[0]?.trim() ?? "";
    return VERSION_RE.test(line) ? line : null;
}
let refreshInFlight: Promise<void> | null = null;
let lastAttemptAt = 0;
export function resetClientVersionForTests(): void {
    lastAttemptAt = 0;
    refreshInFlight = null;
}
function refresh(path: string): Promise<void> {
    if (refreshInFlight)
        return refreshInFlight;
    refreshInFlight = (async () => {
        for (const url of VERSION_URLS) {
            try {
                const version = await fetchPointer(url);
                if (!version || compareVersions(version, CLIENT_VERSION_FLOOR) <= 0)
                    continue;
                await writeCache(path, { version, fetchedAt: Date.now() });
                return;
            }
            catch { }
        }
    })().finally(() => {
        lastAttemptAt = Date.now();
        refreshInFlight = null;
    });
    return refreshInFlight;
}
export function resolveClientVersion(): string {
    const override = process.env.PI_XAI_CLIENT_VERSION;
    if (override)
        return override;
    const path = versionCachePath();
    const cached = readCache(path);
    const stale = !cached || Date.now() - cached.fetchedAt > CLIENT_VERSION_TTL_MS;
    if (stale && Date.now() - lastAttemptAt > CLIENT_VERSION_TTL_MS) {
        void refresh(path);
    }
    return cached?.version ?? CLIENT_VERSION_FLOOR;
}
export const CATALOG_CACHE_SCHEMA_VERSION = 1;
export const CATALOG_FRESH_TTL_MS = 15 * 60 * 1000;
export const CATALOG_MAX_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;
export const CATALOG_BOUNDED_JSON_OPTIONS: Required<BoundedJsonOptions> = {
    maxDepth: 8,
    maxNodes: 16384,
    maxArrayItems: 512,
    maxObjectKeys: 64 };
type CatalogCacheSource = "fresh-cache" | "stale-cache";
export interface CatalogCacheRecord {
    schemaVersion: number;
    fetchedAt: number;
    body: unknown;
}
export interface LoadedCatalog {
    body: unknown;
    fetchedAt: number;
    source: CatalogCacheSource;
}
export function serializeCatalog(body: unknown, fetchedAt: number): string {
    const record: CatalogCacheRecord = {
        schemaVersion: CATALOG_CACHE_SCHEMA_VERSION,
        fetchedAt,
        body };
    return JSON.stringify(record);
}
export function loadCachedCatalog(text: string, opts: {
    fetchedAt: number;
    now: number;
}): LoadedCatalog | null {
    if (!text)
        return null;
    let parsed: unknown;
    try {
        parsed = parseBoundedJson(text, CATALOG_BOUNDED_JSON_OPTIONS);
    }
    catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        return null;
    const record = parsed as Partial<CatalogCacheRecord>;
    if (record.schemaVersion !== CATALOG_CACHE_SCHEMA_VERSION)
        return null;
    if (typeof record.fetchedAt !== "number" || !Number.isFinite(record.fetchedAt))
        return null;
    if (record.body === undefined || record.body === null || typeof record.body !== "object")
        return null;
    const now = opts.now;
    const fetchedAt = record.fetchedAt;
    if (fetchedAt > now + MAX_FUTURE_SKEW_MS)
        return null;
    const ageMs = now - fetchedAt;
    if (ageMs > CATALOG_MAX_STALE_MS)
        return null;
    if (opts.fetchedAt && fetchedAt < opts.fetchedAt)
        return null;
    const source: CatalogCacheSource = ageMs > CATALOG_FRESH_TTL_MS ? "stale-cache" : "fresh-cache";
    return { body: record.body, fetchedAt, source };
}
export async function writeCachedCatalog(cachePath: string, body: unknown, fetchedAt: number): Promise<void> {
    if (!cachePath)
        return;
    const text = serializeCatalog(body, fetchedAt);
    const tmpPath = `${cachePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
        await mkdir(dirname(cachePath), { recursive: true });
        await writeFile(tmpPath, text, { mode: 0o600 });
        await rename(tmpPath, cachePath);
    }
    catch {
        try {
            await unlink(tmpPath);
        }
        catch { }
    }
}
type ModelCostTier = {
    inputTokensAbove: number;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
};
type ModelCost = {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    tiers?: ModelCostTier[];
};
const LONG_CONTEXT = 200000;
const tier = (input: number, output: number, cacheRead: number): ModelCostTier => ({ inputTokensAbove: LONG_CONTEXT, input, output, cacheRead, cacheWrite: 0 });
export const COST_GROK_4_5: ModelCost = { input: 2, output: 6, cacheRead: 0.3, cacheWrite: 0, tiers: [tier(4, 12, 0.6)] };
export const COST_GROK_4_6: ModelCost = { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0, tiers: [tier(4, 12, 1)] };
export const COST_GROK_4_7: ModelCost = { input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0, tiers: [tier(4, 12, 1)] };
const COST_UNKNOWN: ModelCost = COST_GROK_4_7;
export interface XaiModelConfig {
    id: string;
    name: string;
    reasoning: boolean;
    input: ("text" | "image")[];
    cost: ModelCost;
    contextWindow: number;
    maxTokens: number;
    thinkingLevelMap?: Record<string, string | null>;
    baseUrl?: string;
    headers?: Record<string, string>;
}
export const CLI_PROXY_BASE_URL = "https://cli-chat-proxy.grok.com/v1";
function defaultCatalogCachePath(): string {
    try {
        return join(agentDir(), "cache", "pi-grok", "models.json");
    }
    catch {
        return "";
    }
}
let catalogCachePath = defaultCatalogCachePath();
const CLIENT_IDENTIFIER = process.env.PI_XAI_CLIENT_NAME || "grok-shell";
function platformLabel(): string {
    const os = process.platform === "darwin" ? "macos"
        : process.platform === "win32" ? "windows"
            : process.platform;
    const arch = process.arch === "arm64" ? "aarch64"
        : process.arch === "x64" ? "x86_64"
            : process.arch;
    return `${os}; ${arch}`;
}
export function buildProxyHeaders(modelId?: string): Record<string, string> {
    const version = resolveClientVersion();
    const headers: Record<string, string> = {
        "User-Agent": `${CLIENT_IDENTIFIER}/${version} (${platformLabel()})`,
        "x-grok-client-identifier": CLIENT_IDENTIFIER,
        "x-grok-client-version": version,
        "x-grok-client-mode": "interactive",
        "X-XAI-Token-Auth": "xai-grok-cli",
        "x-authenticateresponse": "authenticate-response" };
    if (modelId)
        headers["x-grok-model-override"] = modelId;
    return headers;
}
export const FALLBACK_MODELS: XaiModelConfig[] = [
    {
        id: "grok-4.6",
        name: "Grok 4.6",
        reasoning: true,
        input: ["text", "image"],
        cost: COST_GROK_4_6,
        contextWindow: 500000,
        maxTokens: 131072 },
    {
        id: "grok-4.7",
        name: "Grok 4.7",
        reasoning: true,
        input: ["text", "image"],
        cost: COST_GROK_4_7,
        contextWindow: 500000,
        maxTokens: 131072 },
    {
        id: "grok-4.5",
        name: "Grok 4.5",
        reasoning: true,
        input: ["text", "image"],
        cost: COST_GROK_4_5,
        contextWindow: 500000,
        maxTokens: 131072 },
];
const EFFORT_CAPABLE_PREFIXES = ["grok-4.5", "grok-4.6", "grok-4.7"];
export function supportsReasoningEffort(modelId: string): boolean {
    const name = modelId.includes("/") ? modelId.split("/").pop()! : modelId;
    const advertised = liveEffortFlag(name);
    if (advertised !== undefined)
        return advertised;
    return EFFORT_CAPABLE_PREFIXES.some((p) => name.toLowerCase().startsWith(p));
}
export function thinkingLevelMapFor(modelId: string, reasoning: boolean): Record<string, string | null> | undefined {
    if (!reasoning || !supportsReasoningEffort(modelId))
        return undefined;
    return { off: null, minimal: null, xhigh: "xhigh" };
}
function envModelIds(): string[] {
    return (process.env.PI_XAI_OAUTH_MODELS || "").split(",").map((s) => s.trim()).filter(Boolean);
}
export function filterModelsByEnv(models: XaiModelConfig[], envIds: string[]): XaiModelConfig[] {
    if (envIds.length === 0)
        return models.map((m) => ({ ...m }));
    const byId = new Map(models.map((m) => [m.id, m]));
    return envIds.map((id) => {
        const found = byId.get(id);
        return found ? { ...found } : {
            id,
            name: id,
            reasoning: true,
            input: ["text"] as ("text" | "image")[],
            cost: COST_UNKNOWN,
            contextWindow: 1000000,
            maxTokens: 30000,
            baseUrl: undefined,
            headers: undefined };
    });
}
export function resolveModels(): XaiModelConfig[] {
    return filterModelsByEnv(FALLBACK_MODELS, envModelIds());
}
interface ApiModelEntry {
    id: string;
    name?: string;
    owned_by?: string;
    context_window?: number;
    context_length?: number;
    context_windows?: number[];
    max_output_tokens?: number;
    supports_reasoning_effort?: boolean;
}
function liveContextWindow(entry: ApiModelEntry): number | undefined {
    const advertised = (entry.context_windows ?? []).filter((n) => typeof n === "number" && Number.isFinite(n) && n > 0);
    if (advertised.length > 0)
        return Math.max(...advertised);
    return entry.context_window ?? entry.context_length;
}
function liveEffortFlag(modelId: string): boolean | undefined {
    const lower = modelId.toLowerCase();
    for (const entry of discoveredBody?.data ?? []) {
        if (typeof entry.id !== "string")
            continue;
        if (entry.id.toLowerCase() === lower && typeof entry.supports_reasoning_effort === "boolean") {
            return entry.supports_reasoning_effort;
        }
    }
    return undefined;
}
function liveThinkingMap(entry: ApiModelEntry, reasoning: boolean): Record<string, string | null> | undefined {
    if (entry.supports_reasoning_effort) {
        return { off: null, minimal: null, xhigh: "xhigh" };
    }
    return thinkingLevelMapFor(entry.id, reasoning);
}
const COST_OVERRIDES: Record<string, ModelCost> = {
    "grok-4.5": COST_GROK_4_5,
    "grok-4.6": COST_GROK_4_6,
    "grok-4.7": COST_GROK_4_7 };
function isChatModelEntry(id: string): boolean {
    if (!id.startsWith("grok"))
        return false;
    const lower = id.toLowerCase();
    if (lower.includes("imagine"))
        return false;
    if (lower.includes("embedding"))
        return false;
    if (lower.includes("tts"))
        return false;
    return true;
}
export function mergeLiveModels(base: XaiModelConfig[], body: {
    data?: ApiModelEntry[];
} | null): XaiModelConfig[] {
    if (!body || !Array.isArray(body.data))
        return base;
    const grokEntries = body.data.filter((e) => isChatModelEntry(e.id));
    const baseById = new Map(base.map((m) => [m.id, m]));
    const seen = new Set<string>();
    const merged: XaiModelConfig[] = [];
    for (const entry of grokEntries) {
        seen.add(entry.id);
        const existing = baseById.get(entry.id);
        if (existing) {
            const reasoning = existing.reasoning;
            const thinkingLevelMap = liveThinkingMap(entry, reasoning)
                ?? existing.thinkingLevelMap;
            merged.push({
                ...existing,
                name: entry.name ?? existing.name,
                contextWindow: liveContextWindow(entry) ?? existing.contextWindow,
                maxTokens: entry.max_output_tokens ?? existing.maxTokens,
                ...(thinkingLevelMap ? { thinkingLevelMap } : {}) });
        }
        else {
            const reasoning = true;
            const thinkingLevelMap = liveThinkingMap(entry, reasoning);
            merged.push({
                id: entry.id,
                name: entry.name ?? entry.id,
                reasoning,
                input: ["text", "image"],
                cost: COST_OVERRIDES[entry.id] ?? COST_UNKNOWN,
                contextWindow: liveContextWindow(entry) ?? 1000000,
                maxTokens: entry.max_output_tokens ?? 30000,
                ...(thinkingLevelMap ? { thinkingLevelMap } : {}) });
        }
    }
    for (const fb of base) {
        if (!seen.has(fb.id))
            merged.push(fb);
    }
    return merged;
}
const CATALOG_MAX_RESPONSE_BYTES = 256 * 1024;
type CatalogFetchResult = {
    ok: true;
    body: {
        data?: ApiModelEntry[];
    };
} | {
    ok: false;
    retryable: boolean;
    error: string;
};
function isRetryableStatus(status: number): boolean {
    return status === 408 || status === 429 || status >= 500;
}
async function fetchLiveCatalog(accessToken: string, baseUrl: string, signal?: AbortSignal): Promise<CatalogFetchResult> {
    try {
        const response = await safeFetch(`${baseUrl}/models`, {
            headers: {
                Authorization: `Bearer ${accessToken}`,
                ...buildProxyHeaders() },
            signal: signal
                ? AbortSignal.any([AbortSignal.timeout(10000), signal])
                : AbortSignal.timeout(10000) });
        if (!response.ok) {
            return {
                ok: false,
                retryable: isRetryableStatus(response.status),
                error: `catalog fetch failed (${response.status})` };
        }
        const parsed = await readBoundedJson(response, CATALOG_MAX_RESPONSE_BYTES, CATALOG_BOUNDED_JSON_OPTIONS);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return { ok: false, retryable: true, error: "catalog fetch failed (invalid body)" };
        }
        return { ok: true, body: parsed as {
                data?: ApiModelEntry[];
            } };
    }
    catch (err) {
        if (err instanceof RedirectError) {
            return { ok: false, retryable: false, error: "catalog fetch failed (redirect)" };
        }
        const name = err instanceof Error ? err.name : "";
        if (name === "TimeoutError" || name === "AbortError") {
            return { ok: false, retryable: true, error: "catalog fetch failed (timeout)" };
        }
        return { ok: false, retryable: true, error: "catalog fetch failed (network)" };
    }
}
let discoveredBody: {
    data?: ApiModelEntry[];
} | null = null;
let discoveryInFlight: Promise<void> | null = null;
let discoveryLastToken: string | null = null;
let discoveryLastError: string | null = null;
let discoveryFetchedAt = 0;
let discoveryLoadedFromDisk = false;
const DISCOVERY_RETRY_DELAYS_MS = [10000, 30000, 90000];
let discoveryRetryDelaysMs = DISCOVERY_RETRY_DELAYS_MS;
let discoveryRetryTimer: ReturnType<typeof setTimeout> | null = null;
let discoveryRetryWaitResolve: (() => void) | null = null;
type CatalogUpdatedHandler = (body: {
    data?: ApiModelEntry[];
}) => void;
let catalogUpdatedHandler: CatalogUpdatedHandler | null = null;
export function onCatalogUpdated(handler: CatalogUpdatedHandler | null): void {
    catalogUpdatedHandler = handler;
}
export function mergeDiscoveredModels(base: XaiModelConfig[]): XaiModelConfig[] {
    return discoveredBody ? mergeLiveModels(base, discoveredBody) : base;
}
export function applyDiscoveredModels(providerModels: XaiModelConfig[], envIds: string[] = envModelIds()): XaiModelConfig[] {
    return filterModelsByEnv(mergeDiscoveredModels(providerModels), envIds);
}
export async function refreshCatalogNow(accessToken: string, signal?: AbortSignal): Promise<XaiModelConfig[]> {
    if (signal?.aborted)
        return applyDiscoveredModels(resolveModels());
    const result = await fetchLiveCatalog(accessToken, CLI_PROXY_BASE_URL, signal);
    if (result.ok && Array.isArray(result.body.data) && result.body.data.length > 0) {
        discoveredBody = result.body;
        discoveryLastError = null;
        discoveryFetchedAt = Date.now();
        discoveryLastToken = accessToken;
        void writeCachedCatalog(catalogCachePath, result.body, discoveryFetchedAt);
        if (catalogUpdatedHandler) {
            try {
                catalogUpdatedHandler(result.body);
            }
            catch { }
        }
    }
    else if (!result.ok) {
        discoveryLastError = result.error;
    }
    return applyDiscoveredModels(resolveModels());
}
export function triggerDiscovery(accessToken: string, baseUrl: string): void {
    if (discoveryInFlight && discoveryLastToken === accessToken)
        return;
    if (discoveryLastToken === accessToken
        && discoveredBody
        && discoveryFetchedAt > 0
        && Date.now() - discoveryFetchedAt < CATALOG_FRESH_TTL_MS
        && discoveryLastError === null) {
        return;
    }
    discoveryLastToken = accessToken;
    cancelPendingRetryWait();
    const seed = discoveryLoadedFromDisk
        ? Promise.resolve()
        : (() => {
            discoveryLoadedFromDisk = true;
            return loadCatalogFromDisk();
        })();
    const myToken = accessToken;
    const p: Promise<void> = (async () => {
        await seed;
        for (let attempt = 0;; attempt++) {
            const result = await fetchLiveCatalog(accessToken, baseUrl);
            if (discoveryLastToken !== myToken)
                return;
            if (result.ok && Array.isArray(result.body.data) && result.body.data.length > 0) {
                discoveredBody = result.body;
                discoveryLastError = null;
                discoveryFetchedAt = Date.now();
                void writeCachedCatalog(catalogCachePath, result.body, discoveryFetchedAt);
                if (catalogUpdatedHandler) {
                    try {
                        catalogUpdatedHandler(result.body);
                    }
                    catch { }
                }
                return;
            }
            const error = result.ok
                ? (Array.isArray(result.body.data)
                    ? "catalog fetch failed (empty catalog)"
                    : "catalog fetch failed (invalid body)")
                : result.error;
            discoveryLastError = error;
            const retryable = result.ok || result.retryable;
            if (!retryable)
                return;
            const delay = discoveryRetryDelaysMs[attempt];
            if (delay === undefined)
                return;
            const total = discoveryRetryDelaysMs.length + 1;
            discoveryLastError = `${error}; retrying ${attempt + 2}/${total}`;
            await waitForRetry(delay);
            if (discoveryLastToken !== myToken)
                return;
        }
    })();
    discoveryInFlight = p;
    p.finally(() => {
        if (discoveryInFlight === p)
            discoveryInFlight = null;
    });
}
function waitForRetry(ms: number): Promise<void> {
    return new Promise((resolve) => {
        discoveryRetryWaitResolve = resolve;
        discoveryRetryTimer = setTimeout(() => {
            discoveryRetryTimer = null;
            discoveryRetryWaitResolve = null;
            resolve();
        }, ms);
    });
}
function cancelPendingRetryWait(): void {
    if (discoveryRetryTimer) {
        clearTimeout(discoveryRetryTimer);
        discoveryRetryTimer = null;
    }
    if (discoveryRetryWaitResolve) {
        const resolve = discoveryRetryWaitResolve;
        discoveryRetryWaitResolve = null;
        resolve();
    }
}
async function loadCatalogFromDisk(): Promise<void> {
    if (!catalogCachePath)
        return;
    let text: string;
    try {
        text = await readFile(catalogCachePath, "utf8");
    }
    catch {
        return;
    }
    const loaded = loadCachedCatalog(text, {
        fetchedAt: discoveryFetchedAt,
        now: Date.now() });
    if (!loaded)
        return;
    if (!isCatalogBody(loaded.body))
        return;
    discoveredBody = loaded.body;
    if (loaded.source === "stale-cache") {
        discoveryLastError = "cache stale; refreshing";
    }
}
function isCatalogBody(body: unknown): body is {
    data?: ApiModelEntry[];
} {
    return !!body && typeof body === "object" && !Array.isArray(body);
}
export function discoveryStatus(): {
    state: "cold" | "in-flight" | "warm";
    modelCount: number;
    fetchedAt: number;
    lastError: string | null;
} {
    let state: "cold" | "in-flight" | "warm";
    if (discoveryInFlight)
        state = "in-flight";
    else if (discoveredBody)
        state = "warm";
    else
        state = "cold";
    const chatCount = discoveredBody?.data?.filter((e) => isChatModelEntry(e.id)).length ?? 0;
    return {
        state,
        modelCount: chatCount,
        fetchedAt: discoveryFetchedAt,
        lastError: discoveryLastError };
}
export function resetDiscoveryForTests(): void {
    discoveryLastToken = null;
    cancelPendingRetryWait();
    discoveredBody = null;
    discoveryInFlight = null;
    discoveryLastError = null;
    discoveryFetchedAt = 0;
    discoveryLoadedFromDisk = false;
    discoveryRetryDelaysMs = DISCOVERY_RETRY_DELAYS_MS;
    catalogUpdatedHandler = null;
}
export function _setDiscoveryRetryDelaysForTests(delaysMs: number[]): void {
    discoveryRetryDelaysMs = delaysMs;
}
export function _setCatalogCachePathForTests(path: string): void {
    catalogCachePath = path;
    discoveryLoadedFromDisk = false;
}
export function rebuildModelsForOAuth(allModels: Array<Record<string, unknown>>, provider: string, envIds: string[] = envModelIds()): Array<Record<string, unknown>> {
    const others = allModels.filter((m) => m.provider !== provider);
    const ours = allModels.filter((m) => m.provider === provider);
    const template = ours[0];
    const merged = applyDiscoveredModels(ours as unknown as XaiModelConfig[], envIds).map((m) => {
        const row = m as XaiModelConfig & {
            api?: string;
            provider?: string;
        };
        const thinkingLevelMap = row.thinkingLevelMap ?? thinkingLevelMapFor(row.id, row.reasoning);
        return {
            ...row,
            api: row.api ?? (template?.api as string | undefined) ?? "openai-responses",
            provider: row.provider ?? provider,
            baseUrl: CLI_PROXY_BASE_URL,
            headers: buildProxyHeaders(row.id),
            ...(thinkingLevelMap ? { thinkingLevelMap } : {}) };
    });
    return [...others, ...merged];
}
