export const XaiErrorCode = {
    DISCOVERY_FAILED: "discovery_failed",
    DISCOVERY_INVALID_ORIGIN: "discovery_invalid_origin",
    AUTHORIZATION_FAILED: "authorization_failed",
    STATE_MISMATCH: "state_mismatch",
    CODE_MISSING: "code_missing",
    TOKEN_EXCHANGE_FAILED: "token_exchange_failed",
    TOKEN_EXCHANGE_INVALID: "token_exchange_invalid",
    ID_TOKEN_INVALID: "id_token_invalid",
    ID_TOKEN_SIGNATURE_INVALID: "id_token_signature_invalid",
    REFRESH_MISSING: "refresh_missing",
    REFRESH_FAILED: "refresh_failed",
    AUTH_MISSING: "auth_missing",
    PROXY_REQUEST_FAILED: "proxy_request_failed",
    DEVICE_CODE_FAILED: "device_code_failed" } as const;
export type XaiErrorCode = (typeof XaiErrorCode)[keyof typeof XaiErrorCode];
export class XaiOAuthError extends Error {
    constructor(message: string, public readonly code: XaiErrorCode, public readonly reloginRequired = false) {
        super(message);
        this.name = "XaiOAuthError";
    }
}
export function classifyHttpStatus(status: number): {
    code: XaiErrorCode;
    label: string;
    fatal: boolean;
} {
    if (status === 401 || status === 403) {
        return { code: XaiErrorCode.PROXY_REQUEST_FAILED, label: "authentication rejected", fatal: true };
    }
    if (status === 404) {
        return { code: XaiErrorCode.PROXY_REQUEST_FAILED, label: "endpoint unavailable", fatal: false };
    }
    if (status === 429) {
        return { code: XaiErrorCode.PROXY_REQUEST_FAILED, label: "rate limited", fatal: false };
    }
    if (status >= 500 && status < 600) {
        return { code: XaiErrorCode.PROXY_REQUEST_FAILED, label: "upstream error", fatal: false };
    }
    return { code: XaiErrorCode.PROXY_REQUEST_FAILED, label: `HTTP ${status}`, fatal: false };
}
export interface BoundedJsonOptions {
    maxDepth?: number;
    maxNodes?: number;
    maxArrayItems?: number;
    maxObjectKeys?: number;
}
const DEFAULT_BOUNDED_JSON_OPTIONS: Required<BoundedJsonOptions> = {
    maxDepth: 12,
    maxNodes: 2048,
    maxArrayItems: 64,
    maxObjectKeys: 64 };
export class BoundedJsonError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "BoundedJsonError";
    }
}
interface WalkState {
    depth: number;
    nodes: number;
}
export function assertBoundedJson(value: unknown, options: BoundedJsonOptions = {}): void {
    walkBoundedJson(value, { ...DEFAULT_BOUNDED_JSON_OPTIONS, ...options }, { depth: 0, nodes: 0 });
}
function walkBoundedJson(value: unknown, opts: Required<BoundedJsonOptions>, state: WalkState): void {
    state.nodes += 1;
    if (state.nodes > opts.maxNodes) {
        throw new BoundedJsonError("JSON response exceeded the maximum node count.");
    }
    if (Array.isArray(value)) {
        if (state.depth >= opts.maxDepth) {
            throw new BoundedJsonError("JSON response exceeded the maximum nesting depth.");
        }
        if (value.length > opts.maxArrayItems) {
            throw new BoundedJsonError("JSON response contained an array that exceeded the maximum length.");
        }
        state.depth += 1;
        for (const item of value)
            walkBoundedJson(item, opts, state);
        state.depth -= 1;
        return;
    }
    if (value !== null && typeof value === "object") {
        if (state.depth >= opts.maxDepth) {
            throw new BoundedJsonError("JSON response exceeded the maximum nesting depth.");
        }
        const keys = Object.keys(value as Record<string, unknown>);
        if (keys.length > opts.maxObjectKeys) {
            throw new BoundedJsonError("JSON response contained an object that exceeded the maximum key count.");
        }
        state.depth += 1;
        for (const k of keys) {
            walkBoundedJson((value as Record<string, unknown>)[k], opts, state);
        }
        state.depth -= 1;
    }
}
export function parseBoundedJson(text: string, options: BoundedJsonOptions = {}): unknown {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    }
    catch (cause) {
        throw new BoundedJsonError(`JSON response was not parseable: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
    assertBoundedJson(parsed, options);
    return parsed;
}
export class RedirectError extends Error {
    constructor(public readonly location: string) {
        super(`xAI request was redirected: ${location}`);
        this.name = "RedirectError";
    }
}
export class ResponseSizeError extends Error {
    constructor(public readonly maxBytes: number) {
        super(`xAI response exceeded the ${maxBytes}-byte limit.`);
        this.name = "ResponseSizeError";
    }
}
export async function safeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const response = await fetch(input, { ...init, redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
        throw new RedirectError(response.headers.get("location") ?? "(no location header)");
    }
    return response;
}
export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
    const stream = response.body;
    if (!stream) {
        const text = await response.text();
        if (Buffer.byteLength(text, "utf8") > maxBytes)
            throw new ResponseSizeError(maxBytes);
        return text;
    }
    const reader = stream.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let received = 0;
    let text = "";
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                break;
            received += value.byteLength;
            if (received > maxBytes) {
                try {
                    await reader.cancel().catch(() => undefined);
                }
                catch { }
                throw new ResponseSizeError(maxBytes);
            }
            text += decoder.decode(value, { stream: true });
        }
        return text + decoder.decode();
    }
    finally {
        try {
            reader.releaseLock();
        }
        catch { }
    }
}
export async function readBoundedJson(response: Response, maxBytes: number, options: BoundedJsonOptions = {}): Promise<unknown> {
    const text = await readBoundedText(response, maxBytes);
    return parseBoundedJson(text, options);
}
