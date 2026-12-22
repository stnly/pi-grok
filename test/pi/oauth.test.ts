import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type XaiOAuthCredentials, decodeIdToken, decodeJwtExp, discover, getBaseUrl, isXaiOrigin, outcomeToError, parseCallbackPort, parseRedirectUrl, refresh, validateEndpoint, validateIdToken, loginDeviceCode, resetJwksCacheForTests, login, fetchJwks, getCachedJwks, verifyIdTokenSignature } from "../../src/pi/oauth.js";
import { XaiErrorCode, XaiOAuthError } from "../../src/pi/http.js";
import { type OAuthLoginCallbacks } from "@earendil-works/pi-ai";

{
const CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
function jwt(payload: Record<string, unknown>): string {
    const b64url = (obj: unknown) => {
        const json = JSON.stringify(obj);
        return btoa(json).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    };
    return `${b64url({ alg: "none" })}.${b64url(payload)}.sig`;
}
function fakeResponse(body: unknown, init: {
    status?: number;
    ok?: boolean;
} = {}): Response {
    return new Response(JSON.stringify(body), {
        status: init.status ?? 200,
        headers: { "Content-Type": "application/json" } });
}
describe("parseCallbackPort", () => {
    it("returns the default when undefined", () => {
        expect(parseCallbackPort(undefined)).toBe(56121);
    });
    it("parses a valid port", () => {
        expect(parseCallbackPort("8080")).toBe(8080);
    });
    it("rejects zero", () => {
        expect(parseCallbackPort("0")).toBe(56121);
    });
    it("rejects out-of-range high", () => {
        expect(parseCallbackPort("70000")).toBe(56121);
    });
    it("rejects non-numeric input", () => {
        expect(parseCallbackPort("not-a-port")).toBe(56121);
    });
    it("rejects negative numbers", () => {
        expect(parseCallbackPort("-1")).toBe(56121);
    });
});
describe("parseRedirectUrl", () => {
    it("parses a full callback URL with code and state", () => {
        const r = parseRedirectUrl("http://127.0.0.1:56121/callback?code=AC&state=ST");
        expect(r).toEqual({ code: "AC", state: "ST" });
    });
    it("parses a bare querystring", () => {
        const r = parseRedirectUrl("code=AC&state=ST");
        expect(r).toEqual({ code: "AC", state: "ST" });
    });
    it("treats a bare code as the code with no state", () => {
        const r = parseRedirectUrl("AC123");
        expect(r).toEqual({ code: "AC123" });
    });
    it("returns empty for blank input", () => {
        expect(parseRedirectUrl("   ")).toEqual({});
    });
    it("returns undefined fields when params are absent", () => {
        const r = parseRedirectUrl("http://127.0.0.1:56121/callback");
        expect(r).toEqual({ code: undefined, state: undefined });
    });
});
describe("isXaiOrigin", () => {
    it("accepts https://x.ai", () => {
        expect(isXaiOrigin(new URL("https://x.ai"))).toBe(true);
    });
    it("accepts https subdomains of x.ai", () => {
        expect(isXaiOrigin(new URL("https://auth.x.ai"))).toBe(true);
        expect(isXaiOrigin(new URL("https://accounts.x.ai"))).toBe(true);
    });
    it("rejects http (non-https)", () => {
        expect(isXaiOrigin(new URL("http://x.ai"))).toBe(false);
    });
    it("rejects non-xAI hosts", () => {
        expect(isXaiOrigin(new URL("https://evil.com"))).toBe(false);
        expect(isXaiOrigin(new URL("https://x.ai.evil.com"))).toBe(false);
    });
});
describe("validateEndpoint", () => {
    it("returns the URL string for a valid xAI https endpoint", () => {
        expect(validateEndpoint("https://auth.x.ai/oauth/token", "token_endpoint"))
            .toBe("https://auth.x.ai/oauth/token");
    });
    it("throws DISCOVERY_INVALID_ORIGIN for a non-xAI host", () => {
        expect(() => validateEndpoint("https://evil.com/token", "token_endpoint")).toThrow(XaiOAuthError);
        try {
            validateEndpoint("https://evil.com/token", "token_endpoint");
        }
        catch (e) {
            expect((e as XaiOAuthError).code).toBe(XaiErrorCode.DISCOVERY_INVALID_ORIGIN);
        }
    });
    it("throws for an unparseable value", () => {
        expect(() => validateEndpoint("not a url", "token_endpoint")).toThrow(XaiOAuthError);
    });
    it("throws for http", () => {
        expect(() => validateEndpoint("http://x.ai/token", "token_endpoint")).toThrow(XaiOAuthError);
    });
});
describe("decodeIdToken", () => {
    it("decodes a well-formed JWT payload", () => {
        const claims = decodeIdToken(jwt({ iss: "https://auth.x.ai", aud: CLIENT_ID, sub: "u1" }));
        expect(claims?.iss).toBe("https://auth.x.ai");
        expect(claims?.aud).toBe(CLIENT_ID);
    });
    it("returns null for a two-part string", () => {
        expect(decodeIdToken("a.b")).toBeNull();
    });
    it("returns null for garbage", () => {
        expect(decodeIdToken("garbage")).toBeNull();
    });
});
describe("validateIdToken", () => {
    it("accepts a valid token with matching nonce", () => {
        expect(() => validateIdToken(jwt({ iss: "https://auth.x.ai", aud: CLIENT_ID, nonce: "N1" }), "N1")).not.toThrow();
    });
    it("accepts an array audience containing our client_id", () => {
        expect(() => validateIdToken(jwt({ iss: "https://auth.x.ai", aud: ["other", CLIENT_ID], nonce: "N1" }), "N1")).not.toThrow();
    });
    it("throws on a non-xAI issuer", () => {
        expect(() => validateIdToken(jwt({ iss: "https://evil.com", aud: CLIENT_ID, nonce: "N1" }), "N1")).toThrow(XaiOAuthError);
    });
    it("throws on audience mismatch", () => {
        try {
            validateIdToken(jwt({ iss: "https://auth.x.ai", aud: "someone-else", nonce: "N1" }), "N1");
            throw new Error("should have thrown");
        }
        catch (e) {
            expect((e as XaiOAuthError).code).toBe(XaiErrorCode.ID_TOKEN_INVALID);
        }
    });
    it("throws on nonce mismatch", () => {
        expect(() => validateIdToken(jwt({ iss: "https://auth.x.ai", aud: CLIENT_ID, nonce: "wrong" }), "N1")).toThrow(XaiOAuthError);
    });
    it("rejects an absent nonce when one was expected (browser path)", () => {
        try {
            validateIdToken(jwt({ iss: "https://auth.x.ai", aud: CLIENT_ID }), "N1");
            throw new Error("should have thrown");
        }
        catch (e) {
            expect((e as XaiOAuthError).code).toBe(XaiErrorCode.ID_TOKEN_INVALID);
        }
    });
    it("skips the nonce check when no expected nonce was sent (device/refresh path)", () => {
        expect(() => validateIdToken(jwt({ iss: "https://auth.x.ai", aud: CLIENT_ID, nonce: "anything" }), "")).not.toThrow();
    });
    it("throws on an expired exp (outside clock skew)", () => {
        const expired = Math.floor(Date.now() / 1000) - 100;
        expect(() => validateIdToken(jwt({ iss: "https://auth.x.ai", aud: CLIENT_ID, exp: expired, nonce: "N1" }), "N1")).toThrow(XaiOAuthError);
    });
    it("accepts an exp within clock skew", () => {
        const almost = Math.floor(Date.now() / 1000) - 5;
        expect(() => validateIdToken(jwt({ iss: "https://auth.x.ai", aud: CLIENT_ID, exp: almost, nonce: "N1" }), "N1")).not.toThrow();
    });
});
describe("outcomeToError", () => {
    it("converts cancelled to the sentinel Error pi's dialog swallows", () => {
        const err = outcomeToError({ kind: "cancelled" });
        expect(err).toBeInstanceOf(Error);
        expect(err.message).toBe("Login cancelled");
    });
    it("converts error to a typed XaiOAuthError", () => {
        const err = outcomeToError({ kind: "error", message: "boom" });
        expect(err).toBeInstanceOf(XaiOAuthError);
        expect((err as XaiOAuthError).code).toBe(XaiErrorCode.AUTHORIZATION_FAILED);
        expect(err.message).toBe("boom");
    });
});
describe("getBaseUrl", () => {
    const orig = { a: process.env.PI_XAI_BASE_URL, b: process.env.XAI_BASE_URL };
    afterEach(() => {
        if (orig.a === undefined)
            delete process.env.PI_XAI_BASE_URL;
        else
            process.env.PI_XAI_BASE_URL = orig.a;
        if (orig.b === undefined)
            delete process.env.XAI_BASE_URL;
        else
            process.env.XAI_BASE_URL = orig.b;
    });
    it("defaults to the public xAI API", () => {
        expect(getBaseUrl()).toBe("https://api.x.ai/v1");
    });
    it("prefers PI_XAI_BASE_URL", () => {
        process.env.PI_XAI_BASE_URL = "https://custom.example/v1/";
        expect(getBaseUrl()).toBe("https://custom.example/v1");
    });
    it("trims trailing slashes", () => {
        process.env.PI_XAI_BASE_URL = "https://custom.example/v1///";
        expect(getBaseUrl()).toBe("https://custom.example/v1");
    });
    it("falls back to XAI_BASE_URL", () => {
        process.env.XAI_BASE_URL = "https://fb.example/v1";
        expect(getBaseUrl()).toBe("https://fb.example/v1");
    });
});
describe("discover", () => {
    const originalFetch = globalThis.fetch;
    beforeEach(() => {
        vi.restoreAllMocks();
    });
    afterEach(() => {
        globalThis.fetch = originalFetch;
    });
    it("returns validated endpoints from the OIDC config", async () => {
        globalThis.fetch = vi.fn(async () => fakeResponse({
            authorization_endpoint: "https://auth.x.ai/oauth/authorize",
            token_endpoint: "https://auth.x.ai/oauth/token",
            jwks_uri: "https://auth.x.ai/.well-known/jwks.json",
            id_token_signing_alg_values_supported: ["ES256"] })) as typeof fetch;
        const d = await discover();
        expect(d.authorization_endpoint).toBe("https://auth.x.ai/oauth/authorize");
        expect(d.token_endpoint).toBe("https://auth.x.ai/oauth/token");
        expect(d.jwks_uri).toBe("https://auth.x.ai/.well-known/jwks.json");
        expect(d.id_token_signing_alg_values_supported).toEqual(["ES256"]);
    });
    it("throws DISCOVERY_FAILED when the server omits jwks_uri", async () => {
        globalThis.fetch = vi.fn(async () => fakeResponse({
            authorization_endpoint: "https://auth.x.ai/oauth/authorize",
            token_endpoint: "https://auth.x.ai/oauth/token" })) as typeof fetch;
        await expect(discover()).rejects.toMatchObject({
            code: XaiErrorCode.DISCOVERY_FAILED });
    });
    it("throws DISCOVERY_INVALID_ORIGIN when jwks_uri points off-origin", async () => {
        globalThis.fetch = vi.fn(async () => fakeResponse({
            authorization_endpoint: "https://auth.x.ai/oauth/authorize",
            token_endpoint: "https://auth.x.ai/oauth/token",
            jwks_uri: "https://evil.example/jwks.json" })) as typeof fetch;
        await expect(discover()).rejects.toMatchObject({
            code: XaiErrorCode.DISCOVERY_INVALID_ORIGIN });
    });
    it("throws DISCOVERY_FAILED when the alg list omits ES256", async () => {
        globalThis.fetch = vi.fn(async () => fakeResponse({
            authorization_endpoint: "https://auth.x.ai/oauth/authorize",
            token_endpoint: "https://auth.x.ai/oauth/token",
            jwks_uri: "https://auth.x.ai/.well-known/jwks.json",
            id_token_signing_alg_values_supported: ["RS256"] })) as typeof fetch;
        await expect(discover()).rejects.toMatchObject({
            code: XaiErrorCode.DISCOVERY_FAILED });
    });
    it("throws DISCOVERY_FAILED on a non-ok response", async () => {
        globalThis.fetch = vi.fn(async () => new Response("nope", { status: 503 })) as typeof fetch;
        await expect(discover()).rejects.toMatchObject({ code: XaiErrorCode.DISCOVERY_FAILED });
    });
    it("throws DISCOVERY_INVALID_ORIGIN when an endpoint is off-origin", async () => {
        globalThis.fetch = vi.fn(async () => fakeResponse({
            authorization_endpoint: "https://evil.com/auth",
            token_endpoint: "https://auth.x.ai/oauth/token" })) as typeof fetch;
        await expect(discover()).rejects.toMatchObject({
            code: XaiErrorCode.DISCOVERY_INVALID_ORIGIN });
    });
    it("throws DISCOVERY_FAILED on a network error", async () => {
        globalThis.fetch = vi.fn(async () => {
            throw new Error("network down");
        }) as typeof fetch;
        await expect(discover()).rejects.toMatchObject({ code: XaiErrorCode.DISCOVERY_FAILED });
    });
    it("rejects a 3xx response as DISCOVERY_FAILED (no redirect following)", async () => {
        globalThis.fetch = vi.fn(async () => new Response("", { status: 302, headers: { Location: "https://evil.example/leak" } })) as typeof fetch;
        await expect(discover()).rejects.toMatchObject({ code: XaiErrorCode.DISCOVERY_FAILED });
    });
});
describe("refresh", () => {
    const originalFetch = globalThis.fetch;
    beforeEach(() => {
        vi.restoreAllMocks();
    });
    afterEach(() => {
        globalThis.fetch = originalFetch;
    });
    function creds(over: Partial<XaiOAuthCredentials> = {}): XaiOAuthCredentials {
        return {
            access: "old-access",
            refresh: "old-refresh",
            expires: Date.now() + 1000,
            tokenEndpoint: "https://auth.x.ai/oauth/token",
            ...over } as XaiOAuthCredentials;
    }
    it("exchanges a refresh_token for a new access token", async () => {
        globalThis.fetch = vi.fn(async () => fakeResponse({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 })) as typeof fetch;
        const out = (await refresh(creds())) as XaiOAuthCredentials;
        expect(out.access).toBe("new-access");
        expect(out.refresh).toBe("new-refresh");
        expect(out.tokenEndpoint).toBe("https://auth.x.ai/oauth/token");
        expect(out.expires).toBeGreaterThan(Date.now());
        const call = (globalThis.fetch as any).mock.calls.find((c: unknown[]) => String(c[0]).endsWith("/oauth/token"));
        expect(call).toBeDefined();
        expect(call[1].method).toBe("POST");
        const body = String(call[1].body);
        expect(body).toContain("grant_type=refresh_token");
        expect(body).toContain("refresh_token=old-refresh");
    });
    it("reuses the old refresh_token when the response omits one", async () => {
        globalThis.fetch = vi.fn(async () => fakeResponse({ access_token: "new-access", expires_in: 3600 })) as typeof fetch;
        const out = (await refresh(creds({ refresh: "keep-me" }))) as XaiOAuthCredentials;
        expect(out.refresh).toBe("keep-me");
    });
    it("marks invalid_grant and invalid_client as fatal (reloginRequired)", async () => {
        for (const error of ["invalid_grant", "invalid_client"]) {
            globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error, error_description: "revoked" }), {
                status: 400, headers: { "Content-Type": "application/json" } })) as typeof fetch;
            try {
                await refresh(creds());
                throw new Error(`${error} should have thrown`);
            }
            catch (e) {
                expect((e as XaiOAuthError).code).toBe(XaiErrorCode.REFRESH_FAILED);
                expect((e as XaiOAuthError).reloginRequired).toBe(true);
                expect((e as XaiOAuthError).message).toContain(error);
                expect((e as XaiOAuthError).message).not.toContain("revoked");
            }
        }
    });
    it("treats a bare status (no OAuth error body) as retryable", async () => {
        for (const status of [400, 401, 403, 500, 429]) {
            globalThis.fetch = vi.fn(async () => new Response("bad", { status })) as typeof fetch;
            try {
                await refresh(creds());
                throw new Error(`status ${status} should have thrown`);
            }
            catch (e) {
                expect((e as XaiOAuthError).reloginRequired).toBe(false);
            }
        }
    });
    it("throws REFRESH_FAILED when the response has no access_token", async () => {
        globalThis.fetch = vi.fn(async () => fakeResponse({})) as typeof fetch;
        try {
            await refresh(creds());
            throw new Error("should have thrown");
        }
        catch (e) {
            expect((e as XaiOAuthError).code).toBe(XaiErrorCode.REFRESH_FAILED);
            expect((e as XaiOAuthError).reloginRequired).toBe(true);
        }
    });
    it("throws REFRESH_MISSING when there is no refresh_token", async () => {
        globalThis.fetch = vi.fn(async () => fakeResponse({ access_token: "x" })) as typeof fetch;
        await expect(refresh(creds({ refresh: "" }))).rejects.toMatchObject({
            code: XaiErrorCode.REFRESH_MISSING });
    });
    it("discovers the token endpoint when neither credentials nor discovery carry it", async () => {
        let discoverCalled = false;
        globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
            const u = String(url);
            if (u.endsWith("/.well-known/openid-configuration")) {
                discoverCalled = true;
                return fakeResponse({
                    authorization_endpoint: "https://auth.x.ai/oauth/authorize",
                    token_endpoint: "https://auth.x.ai/oauth/token",
                    jwks_uri: "https://auth.x.ai/.well-known/jwks.json" });
            }
            return fakeResponse({ access_token: "new", expires_in: 3600 });
        }) as typeof fetch;
        await refresh(creds({ tokenEndpoint: undefined, discovery: undefined }));
        expect(discoverCalled).toBe(true);
    });
    it("coalesces concurrent refreshes for the same token into one network call", async () => {
        let calls = 0;
        let resolveFetch: (v: Response) => void = () => { };
        const pending = new Promise<Response>((r) => { resolveFetch = r; });
        globalThis.fetch = vi.fn(async () => {
            calls++;
            return pending;
        }) as typeof fetch;
        const c = creds();
        const a = refresh(c);
        const b = refresh(c);
        resolveFetch(fakeResponse({ access_token: "new", refresh_token: "r2", expires_in: 3600 }));
        const [outA, outB] = await Promise.all([a, b]);
        expect(calls).toBe(1);
        expect((outA as XaiOAuthCredentials).access).toBe("new");
        expect((outB as XaiOAuthCredentials).access).toBe("new");
    });
});
describe("decodeJwtExp", () => {
    function jwtWithExp(exp: number): string {
        const b64 = (obj: unknown) => btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        return `${b64({ alg: "none" })}.${b64({ exp })}.sig`;
    }
    it("decodes the exp claim from an access-token JWT", () => {
        const exp = Math.floor(Date.now() / 1000) + 3600;
        expect(decodeJwtExp(jwtWithExp(exp))).toBe(exp);
    });
    it("returns null for a non-JWT or unparseable token", () => {
        expect(decodeJwtExp("not-a-jwt")).toBeNull();
        expect(decodeJwtExp("a.b")).toBeNull();
        expect(decodeJwtExp("only.two.parts")).toBeNull();
    });
});
}

{
const DEVICE_CODE_URL = "https://auth.x.ai/oauth2/device/code";
const DEVICE_TOKEN_URL = "https://auth.x.ai/oauth2/token";
const DISCOVERY_URL = "https://auth.x.ai/.well-known/openid-configuration";
const JWKS_URI = "https://auth.x.ai/.well-known/jwks.json";
const CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
function b64url(obj: unknown): string {
    return btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function bufferToB64url(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (const b of bytes)
        binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function makeSignedIdToken(): Promise<{
    token: string;
    jwk: JsonWebKey;
}> {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const header = b64url({ alg: "ES256", kid: "k1" });
    const payload = b64url({
        iss: "https://auth.x.ai",
        aud: CLIENT_ID,
        exp: Math.floor(Date.now() / 1000) + 3600 });
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(`${header}.${payload}`));
    return { token: `${header}.${payload}.${bufferToB64url(sig)}`, jwk };
}
interface DeviceState {
    pendingCount: number;
    tokenResponses: {
        status: number;
        body: unknown;
    }[];
    jwk?: JsonWebKey;
}
function deviceFetch(state: DeviceState, codeResponse: unknown) {
    return vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url === DISCOVERY_URL) {
            return new Response(JSON.stringify({
                authorization_endpoint: "https://auth.x.ai/oauth2/authorize",
                token_endpoint: "https://auth.x.ai/oauth2/token",
                jwks_uri: JWKS_URI }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (url === JWKS_URI) {
            const keys = state.jwk ? [{ ...state.jwk, kid: "k1", alg: "ES256" }] : [];
            return new Response(JSON.stringify({ keys }), {
                status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (url === DEVICE_CODE_URL) {
            return new Response(JSON.stringify(codeResponse), {
                status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (url === DEVICE_TOKEN_URL) {
            const next = state.tokenResponses[state.pendingCount++];
            if (!next)
                throw new Error("no more token responses queued");
            return new Response(JSON.stringify(next.body), { status: next.status });
        }
        return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
}
function callbacks(signal?: AbortSignal): {
    cbs: OAuthLoginCallbacks;
    auth: {
        url: string | undefined;
        instructions: string | undefined;
    };
} {
    const auth = { url: undefined as string | undefined, instructions: undefined as string | undefined };
    const cbs: OAuthLoginCallbacks = {
        onAuth: (info) => { auth.url = info.url; auth.instructions = info.instructions; },
        onDeviceCode: (info) => {
            auth.url = info.verificationUri;
            auth.instructions = info.userCode;
        },
        onPrompt: async () => "",
        onSelect: async () => undefined,
        ...(signal ? { signal } : {}) };
    return { cbs, auth };
}
describe("loginDeviceCode", () => {
    const realFetch = globalThis.fetch;
    beforeEach(() => {
        vi.restoreAllMocks();
        resetJwksCacheForTests();
    });
    afterEach(() => {
        globalThis.fetch = realFetch;
        resetJwksCacheForTests();
    });
    it("surfaces the verification URI + user code, then exchanges after approval", async () => {
        const { token, jwk } = await makeSignedIdToken();
        const { cbs, auth } = callbacks();
        const state: DeviceState = {
            pendingCount: 0,
            jwk,
            tokenResponses: [
                { status: 400, body: { error: "authorization_pending" } },
                { status: 200, body: { access_token: "acc", refresh_token: "ref", id_token: token, expires_in: 3600 } },
            ] };
        globalThis.fetch = deviceFetch(state, {
            device_code: "dc", user_code: "ABCD-EFGH",
            verification_uri: "https://accounts.x.ai/device",
            verification_uri_complete: "https://accounts.x.ai/device?user_code=ABCD-EFGH",
            expires_in: 300, interval: 0 });
        const creds = await loginDeviceCode(cbs);
        expect(auth.url).toBe("https://accounts.x.ai/device?user_code=ABCD-EFGH");
        expect(auth.instructions).toContain("ABCD-EFGH");
        expect(creds.access).toBe("acc");
        expect(creds.refresh).toBe("ref");
    }, 15000);
    it("prefers onDeviceCode over onAuth when the host provides it", async () => {
        const { token, jwk } = await makeSignedIdToken();
        const captured: {
            info?: {
                userCode: string;
                verificationUri: string;
                intervalSeconds?: number;
                expiresInSeconds?: number;
            };
        } = {};
        let onAuthCalled = false;
        const cbs = {
            onAuth: () => { onAuthCalled = true; },
            onDeviceCode: (info: {
                userCode: string;
                verificationUri: string;
                intervalSeconds?: number;
                expiresInSeconds?: number;
            }) => {
                captured.info = info;
            },
            onPrompt: async () => "" } as unknown as import("@earendil-works/pi-ai").OAuthLoginCallbacks;
        const state: DeviceState = {
            pendingCount: 0,
            jwk,
            tokenResponses: [
                { status: 200, body: { access_token: "acc", refresh_token: "ref", id_token: token, expires_in: 3600 } },
            ] };
        globalThis.fetch = deviceFetch(state, {
            device_code: "dc", user_code: "ABCD-EFGH",
            verification_uri: "https://accounts.x.ai/device",
            verification_uri_complete: "https://accounts.x.ai/device?user_code=ABCD-EFGH",
            expires_in: 300, interval: 5 });
        await loginDeviceCode(cbs);
        expect(onAuthCalled).toBe(false);
        expect(captured.info).toEqual({
            userCode: "ABCD-EFGH",
            verificationUri: "https://accounts.x.ai/device?user_code=ABCD-EFGH",
            intervalSeconds: 5,
            expiresInSeconds: 300 });
    }, 15000);
    it("honors slow_down by continuing to poll", async () => {
        const { cbs } = callbacks();
        const state: DeviceState = { pendingCount: 0, tokenResponses: [
                { status: 400, body: { error: "slow_down" } },
                { status: 200, body: { access_token: "acc", refresh_token: "ref", expires_in: 3600 } },
            ] };
        globalThis.fetch = deviceFetch(state, {
            device_code: "dc", user_code: "X",
            verification_uri: "https://accounts.x.ai/device", expires_in: 300, interval: 0 });
        const creds = await loginDeviceCode(cbs);
        expect(creds.access).toBe("acc");
    }, 15000);
    it("throws a fatal DEVICE_CODE_FAILED on access_denied", async () => {
        const { cbs } = callbacks();
        const state: DeviceState = { pendingCount: 0, tokenResponses: [
                { status: 400, body: { error: "access_denied" } },
            ] };
        globalThis.fetch = deviceFetch(state, {
            device_code: "dc", user_code: "X",
            verification_uri: "https://accounts.x.ai/device", expires_in: 300, interval: 0 });
        await expect(loginDeviceCode(cbs)).rejects.toMatchObject({
            code: XaiErrorCode.DEVICE_CODE_FAILED, reloginRequired: true });
    });
    it("throws a fatal DEVICE_CODE_FAILED on expired_token", async () => {
        const { cbs } = callbacks();
        const state: DeviceState = { pendingCount: 0, tokenResponses: [
                { status: 400, body: { error: "expired_token" } },
            ] };
        globalThis.fetch = deviceFetch(state, {
            device_code: "dc", user_code: "X",
            verification_uri: "https://accounts.x.ai/device", expires_in: 300, interval: 0 });
        await expect(loginDeviceCode(cbs)).rejects.toMatchObject({
            code: XaiErrorCode.DEVICE_CODE_FAILED, reloginRequired: true });
    });
    it("rejects a token body that omits refresh_token", async () => {
        const { cbs } = callbacks();
        const state: DeviceState = { pendingCount: 0, tokenResponses: [
                { status: 200, body: { access_token: "acc", expires_in: 3600 } },
            ] };
        globalThis.fetch = deviceFetch(state, {
            device_code: "dc", user_code: "X",
            verification_uri: "https://accounts.x.ai/device", expires_in: 300, interval: 0 });
        await expect(loginDeviceCode(cbs)).rejects.toMatchObject({
            code: XaiErrorCode.DEVICE_CODE_FAILED, reloginRequired: true });
    });
    it("rejects with cancel when the login is aborted mid-poll sleep", async () => {
        const ac = new AbortController();
        const { cbs, auth } = callbacks(ac.signal);
        const state: DeviceState = { pendingCount: 0, tokenResponses: [
                { status: 400, body: { error: "authorization_pending" } },
            ] };
        globalThis.fetch = deviceFetch(state, {
            device_code: "dc", user_code: "X",
            verification_uri: "https://accounts.x.ai/device", expires_in: 300, interval: 1 });
        const promise = loginDeviceCode(cbs);
        const deadline = Date.now() + 2000;
        while (!auth.url && Date.now() < deadline)
            await new Promise((r) => setTimeout(r, 10));
        ac.abort();
        await expect(promise).rejects.toThrow(/cancelled/i);
    });
    it("swallows an onManualCodeInput rejection on the onAuth fallback path (no crash)", async () => {
        const ac = new AbortController();
        let manualReject: ((err: Error) => void) | undefined;
        let onManualCodeCalled = false;
        const cbs = {
            onAuth: () => { },
            onPrompt: async () => "",
            onManualCodeInput: () => new Promise<string>((_resolve, reject) => {
                onManualCodeCalled = true;
                manualReject = reject;
            }),
            signal: ac.signal } as unknown as import("@earendil-works/pi-ai").OAuthLoginCallbacks;
        const state: DeviceState = { pendingCount: 0, tokenResponses: [
                { status: 400, body: { error: "authorization_pending" } },
            ] };
        globalThis.fetch = deviceFetch(state, {
            device_code: "dc", user_code: "X",
            verification_uri: "https://accounts.x.ai/device", expires_in: 300, interval: 1 });
        const promise = loginDeviceCode(cbs);
        const deadline = Date.now() + 2000;
        while (!onManualCodeCalled && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 10));
        }
        expect(onManualCodeCalled).toBe(true);
        manualReject?.(new Error("Login cancelled"));
        await new Promise((r) => setTimeout(r, 20));
        ac.abort();
        await expect(promise).rejects.toThrow(/cancelled/i);
    });
});
}

{
const ISSUER = "https://auth.x.ai";
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;
const TOKEN_ENDPOINT = `${ISSUER}/oauth/token`;
const JWKS_URI = `${ISSUER}/.well-known/jwks.json`;
const CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
function b64url(obj: unknown): string {
    return btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function bufferToB64url(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (const b of bytes)
        binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function makeSigner(): Promise<{
    jwk: JsonWebKey;
    sign: (nonce: string) => Promise<string>;
}> {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const sign = async (nonce: string): Promise<string> => {
        const header = b64url({ alg: "ES256", kid: "k1" });
        const payload = b64url({
            iss: ISSUER,
            aud: CLIENT_ID,
            exp: Math.floor(Date.now() / 1000) + 3600,
            nonce });
        const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(`${header}.${payload}`));
        return `${header}.${payload}.${bufferToB64url(sig)}`;
    };
    return { jwk, sign };
}
function mockFetch(jwk: JsonWebKey, sign: (nonce: string) => Promise<string>, getNonce: () => string | undefined) {
    return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url === DISCOVERY_URL) {
            return new Response(JSON.stringify({
                issuer: ISSUER,
                authorization_endpoint: `${ISSUER}/oauth/authorize`,
                token_endpoint: TOKEN_ENDPOINT,
                jwks_uri: JWKS_URI }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (url === JWKS_URI) {
            return new Response(JSON.stringify({ keys: [{ ...jwk, kid: "k1", alg: "ES256" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (url === TOKEN_ENDPOINT && init?.method === "POST") {
            const nonce = getNonce();
            const idToken = nonce ? await sign(nonce) : "";
            return new Response(JSON.stringify({
                access_token: "access-xyz",
                refresh_token: "refresh-xyz",
                id_token: idToken,
                expires_in: 3600,
                token_type: "Bearer" }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
}
describe("login flow dispatch", () => {
    const realFetch = globalThis.fetch;
    afterEach(() => {
        globalThis.fetch = realFetch;
        delete process.env.PI_XAI_LOGIN_METHOD;
    });
    it("dispatches to device code by default (no env var)", async () => {
        delete process.env.PI_XAI_LOGIN_METHOD;
        let hitDeviceEndpoint = false;
        globalThis.fetch = (async (input: string | URL | Request) => {
            const url = String(input);
            if (url.includes("/.well-known/openid-configuration")) {
                return new Response(JSON.stringify({
                    authorization_endpoint: "https://auth.x.ai/oauth/authorize",
                    token_endpoint: "https://auth.x.ai/oauth/token",
                    jwks_uri: "https://auth.x.ai/.well-known/jwks.json",
                    id_token_signing_alg_values_supported: ["ES256"] }), { status: 200, headers: { "Content-Type": "application/json" } });
            }
            if (url.includes("/oauth2/device/code")) {
                hitDeviceEndpoint = true;
                return new Response(JSON.stringify({
                    device_code: "dc", user_code: "ABCD-EFGH",
                    verification_uri: "https://accounts.x.ai/device",
                    expires_in: 300, interval: 0 }), { status: 200, headers: { "Content-Type": "application/json" } });
            }
            return new Response(JSON.stringify({ error: "authorization_pending" }), { status: 400 });
        }) as typeof fetch;
        const promise = login({
            onAuth: () => { },
            onDeviceCode: () => { },
            onPrompt: async () => "",
            signal: AbortSignal.timeout(200) } as unknown as import("@earendil-works/pi-ai").OAuthLoginCallbacks);
        try {
            await promise;
        }
        catch { }
        expect(hitDeviceEndpoint).toBe(true);
    });
    it("dispatches to browser flow when PI_XAI_LOGIN_METHOD=callback", async () => {
        process.env.PI_XAI_LOGIN_METHOD = "callback";
        let hitAuthorize = false;
        globalThis.fetch = (async (input: string | URL | Request) => {
            const url = String(input);
            if (url.startsWith("http://127.0.0.1:")) {
                return realFetch(input);
            }
            if (url.includes("/oauth2/device/code")) {
                return new Response(JSON.stringify({ error: "authorization_pending" }), { status: 400 });
            }
            hitAuthorize = true;
            return new Response(JSON.stringify({
                authorization_endpoint: "https://auth.x.ai/oauth/authorize",
                token_endpoint: "https://auth.x.ai/oauth/token",
                jwks_uri: "https://auth.x.ai/.well-known/jwks.json" }), { status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch;
        const promise = login({
            onAuth: () => { },
            onDeviceCode: () => { },
            onPrompt: async () => "",
            onSelect: async () => undefined,
            signal: AbortSignal.timeout(200) });
        try {
            await promise;
        }
        catch { }
        expect(hitAuthorize).toBe(true);
    });
});
describe("login (callback server integration)", () => {
    const realFetch = globalThis.fetch;
    let signer: {
        jwk: JsonWebKey;
        sign: (nonce: string) => Promise<string>;
    };
    let authUrl: string;
    beforeEach(async () => {
        resetJwksCacheForTests();
        process.env.PI_XAI_LOGIN_METHOD = "callback";
        signer = await makeSigner();
        authUrl = "";
        const mocked = mockFetch(signer.jwk, signer.sign, () => {
            try {
                return new URL(authUrl).searchParams.get("nonce") ?? undefined;
            }
            catch {
                return undefined;
            }
        });
        globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
            const url = String(input);
            if (url.startsWith("http://127.0.0.1:"))
                return realFetch(input, init);
            return mocked(input, init);
        }) as typeof fetch;
    });
    afterEach(() => {
        globalThis.fetch = realFetch;
        resetJwksCacheForTests();
        vi.restoreAllMocks();
        delete process.env.PI_XAI_LOGIN_METHOD;
    });
    it("drives the loopback callback, exchanges the code, and returns credentials", async () => {
        const promise = login({
            onAuth: (info) => {
                authUrl = info.url;
            },
            onDeviceCode: () => { },
            onPrompt: async () => "",
            onSelect: async () => undefined,
            signal: undefined });
        const deadline = Date.now() + 2000;
        while (!authUrl && Date.now() < deadline)
            await new Promise((r) => setTimeout(r, 10));
        expect(authUrl).toBeTruthy();
        const url = new URL(authUrl);
        expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
        expect(url.searchParams.get("code_challenge_method")).toBe("S256");
        expect(url.searchParams.get("nonce")).toBeTruthy();
        const state = url.searchParams.get("state")!;
        const redirectUri = url.searchParams.get("redirect_uri")!;
        const callbackUrl = new URL(redirectUri);
        callbackUrl.searchParams.set("code", "auth-code-123");
        callbackUrl.searchParams.set("state", state);
        const cbRes = await fetch(callbackUrl.toString());
        expect(cbRes.status).toBe(200);
        const creds = await promise;
        expect(creds.access).toBe("access-xyz");
        expect(creds.refresh).toBe("refresh-xyz");
        expect(creds.idToken).toBeTruthy();
    });
    it("rejects on a state mismatch from the callback", async () => {
        const promise = login({
            onAuth: (info) => {
                authUrl = info.url;
            },
            onDeviceCode: () => { },
            onPrompt: async () => "",
            onSelect: async () => undefined,
            signal: undefined });
        const rejection = expect(promise).rejects.toThrow();
        const deadline = Date.now() + 2000;
        while (!authUrl && Date.now() < deadline)
            await new Promise((r) => setTimeout(r, 10));
        expect(authUrl).toBeTruthy();
        const url = new URL(authUrl);
        const redirectUri = url.searchParams.get("redirect_uri")!;
        const callbackUrl = new URL(redirectUri);
        callbackUrl.searchParams.set("code", "auth-code-123");
        callbackUrl.searchParams.set("state", "wrong-state");
        await fetch(callbackUrl.toString());
        await rejection;
    });
});
}

{
async function makeKey(): Promise<{
    jwk: JsonWebKey;
    sign: (headerB64: string, payloadB64: string) => Promise<string>;
}> {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const sign = async (headerB64: string, payloadB64: string) => {
        const data = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
        const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, data);
        return bufferToB64url(sig);
    };
    return { jwk, sign };
}
function bufferToB64url(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (const b of bytes)
        binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64url(obj: unknown): string {
    return btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function signedJwt(sign: (h: string, p: string) => Promise<string>, header: Record<string, unknown>, payload: Record<string, unknown>): Promise<string> {
    const h = b64url(header);
    const p = b64url(payload);
    const s = await sign(h, p);
    return `${h}.${p}.${s}`;
}
const JWKS_URI = "https://auth.x.ai/.well-known/jwks.json";
describe("fetchJwks / getCachedJwks", () => {
    const originalFetch = globalThis.fetch;
    beforeEach(() => {
        vi.restoreAllMocks();
        resetJwksCacheForTests();
    });
    afterEach(() => {
        globalThis.fetch = originalFetch;
        resetJwksCacheForTests();
    });
    it("fetches the JWKS once and caches the result", async () => {
        let calls = 0;
        globalThis.fetch = vi.fn(async () => {
            calls++;
            return new Response(JSON.stringify({ keys: [{ kty: "EC", crv: "P-256", x: "a", y: "b", kid: "k1", alg: "ES256" }] }), {
                status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch;
        const a = await fetchJwks(JWKS_URI);
        const b = await fetchJwks(JWKS_URI);
        expect(calls).toBe(1);
        expect(a).toBe(b);
        expect(a[0]?.kid).toBe("k1");
    });
    it("rejects a non-xAI JWKS URI", async () => {
        await expect(fetchJwks("https://evil.example/jwks.json")).rejects.toMatchObject({
            code: XaiErrorCode.DISCOVERY_INVALID_ORIGIN });
    });
    it("rejects a JWKS response that is not application/json", async () => {
        globalThis.fetch = vi.fn(async () => new Response("<html/>", { status: 200, headers: { "Content-Type": "text/html" } })) as typeof fetch;
        await expect(fetchJwks(JWKS_URI)).rejects.toMatchObject({
            code: XaiErrorCode.ID_TOKEN_INVALID });
    });
    it("accepts application/jwk-set+json as a JWKS content type", async () => {
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ keys: [{ kty: "EC", crv: "P-256", x: "a", y: "b", kid: "k1" }] }), {
            status: 200, headers: { "Content-Type": "application/jwk-set+json" } })) as typeof fetch;
        const keys = await fetchJwks(JWKS_URI);
        expect(keys[0]?.kid).toBe("k1");
    });
    it("rejects a JWKS response without a keys array", async () => {
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ not_keys: [] }), {
            status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
        await expect(fetchJwks(JWKS_URI)).rejects.toMatchObject({
            code: XaiErrorCode.ID_TOKEN_INVALID });
    });
    it("drops JWKs that look like private keys (carry a d field)", async () => {
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ keys: [
                { kty: "EC", crv: "P-256", x: "a", y: "b", d: "secret", kid: "k1" },
                { kty: "EC", crv: "P-256", x: "c", y: "d", kid: "k2" },
            ] }), {
            status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
        const keys = await fetchJwks(JWKS_URI);
        expect(keys.map((k) => k.kid)).toEqual(["k2"]);
    });
    it("does not cache a failed fetch", async () => {
        let calls = 0;
        globalThis.fetch = vi.fn(async () => {
            calls++;
            return new Response("nope", { status: 503 });
        }) as typeof fetch;
        await expect(fetchJwks(JWKS_URI)).rejects.toBeTruthy();
        await expect(fetchJwks(JWKS_URI)).rejects.toBeTruthy();
        expect(calls).toBe(2);
    });
    it("getCachedJwks returns null when no fetch has run", async () => {
        expect(getCachedJwks()).toBeNull();
    });
});
describe("verifyIdTokenSignature", () => {
    const originalFetch = globalThis.fetch;
    beforeEach(() => {
        vi.restoreAllMocks();
        resetJwksCacheForTests();
    });
    afterEach(() => {
        globalThis.fetch = originalFetch;
        resetJwksCacheForTests();
    });
    it("accepts a token signed by a key in the JWKS", async () => {
        const { jwk, sign } = await makeKey();
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ keys: [{ ...jwk, kid: "k1", alg: "ES256" }] }), {
            status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
        const token = await signedJwt(sign, { alg: "ES256", kid: "k1" }, { sub: "u1" });
        await expect(verifyIdTokenSignature(token, JWKS_URI)).resolves.toBeUndefined();
    });
    it("accepts a token with no kid when the JWKS has a single matching key", async () => {
        const { jwk, sign } = await makeKey();
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ keys: [{ ...jwk, alg: "ES256" }] }), {
            status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
        const token = await signedJwt(sign, { alg: "ES256" }, { sub: "u1" });
        await expect(verifyIdTokenSignature(token, JWKS_URI)).resolves.toBeUndefined();
    });
    it("rejects a token signed by a different key than the JWKS carries", async () => {
        const good = await makeKey();
        const bad = await makeKey();
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ keys: [{ ...good.jwk, kid: "k1", alg: "ES256" }] }), {
            status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
        const token = await signedJwt(bad.sign, { alg: "ES256", kid: "k1" }, { sub: "u1" });
        await expect(verifyIdTokenSignature(token, JWKS_URI)).rejects.toMatchObject({
            code: XaiErrorCode.ID_TOKEN_SIGNATURE_INVALID });
    });
    it("rejects an alg other than ES256", async () => {
        const { jwk, sign } = await makeKey();
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ keys: [{ ...jwk, kid: "k1", alg: "ES256" }] }), {
            status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
        const token = await signedJwt(sign, { alg: "RS256", kid: "k1" }, { sub: "u1" });
        await expect(verifyIdTokenSignature(token, JWKS_URI)).rejects.toMatchObject({
            code: XaiErrorCode.ID_TOKEN_INVALID });
    });
    it("rejects a header carrying crit/jku/jwk/x5u extensions", async () => {
        const { jwk, sign } = await makeKey();
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ keys: [{ ...jwk, kid: "k1", alg: "ES256" }] }), {
            status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
        for (const extra of [{ crit: ["exp"] }, { jku: "https://x/jwks" }, { jwk: {} }, { x5u: "https://x/cert" }, { b64: false }]) {
            const token = await signedJwt(sign, { alg: "ES256", kid: "k1", ...extra }, { sub: "u1" });
            await expect(verifyIdTokenSignature(token, JWKS_URI)).rejects.toMatchObject({
                code: XaiErrorCode.ID_TOKEN_INVALID });
        }
    });
    it("rejects a non-JWT input", async () => {
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ keys: [] }), {
            status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
        await expect(verifyIdTokenSignature("not-a-jwt", JWKS_URI)).rejects.toMatchObject({
            code: XaiErrorCode.ID_TOKEN_INVALID });
    });
    it("rejects a kid that does not match any key in the JWKS after a forced re-fetch", async () => {
        const { jwk, sign } = await makeKey();
        let calls = 0;
        globalThis.fetch = vi.fn(async () => {
            calls++;
            return new Response(JSON.stringify({ keys: [{ ...jwk, kid: "k1", alg: "ES256" }] }), {
                status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch;
        const token = await signedJwt(sign, { alg: "ES256", kid: "unknown" }, { sub: "u1" });
        await expect(verifyIdTokenSignature(token, JWKS_URI)).rejects.toMatchObject({
            code: XaiErrorCode.ID_TOKEN_SIGNATURE_INVALID });
        expect(calls).toBe(2);
    });
    it("re-fetches the JWKS once when the cached set misses the token kid", async () => {
        const oldKey = await makeKey();
        const newKey = await makeKey();
        let calls = 0;
        globalThis.fetch = vi.fn(async () => {
            calls++;
            const keys = calls === 1
                ? [{ ...oldKey.jwk, kid: "old", alg: "ES256" }]
                : [{ ...oldKey.jwk, kid: "old", alg: "ES256" }, { ...newKey.jwk, kid: "new", alg: "ES256" }];
            return new Response(JSON.stringify({ keys }), {
                status: 200, headers: { "Content-Type": "application/json" } });
        }) as typeof fetch;
        await fetchJwks(JWKS_URI);
        expect(calls).toBe(1);
        const token = await signedJwt(newKey.sign, { alg: "ES256", kid: "new" }, { sub: "u1" });
        await expect(verifyIdTokenSignature(token, JWKS_URI)).resolves.toBeUndefined();
        expect(calls).toBe(2);
    });
    it("rejects a tampered payload (signature no longer matches)", async () => {
        const { jwk, sign } = await makeKey();
        globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ keys: [{ ...jwk, kid: "k1", alg: "ES256" }] }), {
            status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
        const token = await signedJwt(sign, { alg: "ES256", kid: "k1" }, { sub: "u1" });
        const [h, _p, s] = token.split(".");
        const tampered = `${h}.${b64url({ sub: "attacker" })}.${s}`;
        await expect(verifyIdTokenSignature(tampered, JWKS_URI)).rejects.toMatchObject({
            code: XaiErrorCode.ID_TOKEN_SIGNATURE_INVALID });
    });
});
}
