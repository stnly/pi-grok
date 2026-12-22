import { createServer } from "node:http";
import { XaiErrorCode, XaiOAuthError, classifyHttpStatus, parseBoundedJson, readBoundedJson, readBoundedText, safeFetch } from "./http.js";
import { resolveClientVersion } from "./models.js";
const DEFAULT_BASE_URL = "https://api.x.ai/v1";
const ISSUER = "https://auth.x.ai";
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;
const DEVICE_CODE_URL = `${ISSUER}/oauth2/device/code`;
const DEVICE_TOKEN_URL = `${ISSUER}/oauth2/token`;
const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const CLIENT_ID = process.env.PI_XAI_OAUTH_CLIENT_ID || "b1a00492-073a-47ea-816f-4c329264a828";
const SCOPE = process.env.PI_XAI_OAUTH_SCOPE || "openid profile email offline_access grok-cli:access api:access conversations:read conversations:write";
const CALLBACK_HOST = process.env.PI_XAI_OAUTH_CALLBACK_HOST || "127.0.0.1";
const DEFAULT_CALLBACK_PORT = 56121;
const CALLBACK_PORT = parseCallbackPort(process.env.PI_XAI_OAUTH_CALLBACK_PORT);
const CALLBACK_PATH = "/callback";
const REFRESH_SKEW_MS = 5 * 60 * 1000;
const ID_TOKEN_CLOCK_SKEW_MS = 30000;
const AUTH_MAX_RESPONSE_BYTES = 64 * 1024;
export function parseCallbackPort(raw: string | undefined): number {
    if (!raw)
        return DEFAULT_CALLBACK_PORT;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 && parsed < 65536 ? parsed : DEFAULT_CALLBACK_PORT;
}
export interface XaiDiscovery {
    authorization_endpoint: string;
    token_endpoint: string;
    jwks_uri: string;
    id_token_signing_alg_values_supported?: string[];
}
export interface XaiOAuthCredentials {
    [key: string]: unknown;
    refresh: string;
    access: string;
    expires: number;
    tokenEndpoint?: string;
    discovery?: XaiDiscovery;
    idToken?: string;
    tokenType?: string;
    baseUrl?: string;
}
type CallbackOutcome = {
    kind: "ok";
    code: string;
    state: string;
} | {
    kind: "cancelled";
} | {
    kind: "error";
    message: string;
};
const LOGIN_CANCELLED = "Login cancelled";
export function outcomeToError(outcome: Extract<CallbackOutcome, {
    kind: "cancelled" | "error";
}>): Error {
    if (outcome.kind === "cancelled")
        return new Error(LOGIN_CANCELLED);
    return new XaiOAuthError(outcome.message, XaiErrorCode.AUTHORIZATION_FAILED);
}
export function getBaseUrl(): string {
    return (process.env.PI_XAI_BASE_URL ||
        process.env.XAI_BASE_URL ||
        DEFAULT_BASE_URL).replace(/\/+$/, "");
}
function base64Url(buffer: ArrayBuffer | Uint8Array): string {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    let binary = "";
    for (const b of bytes)
        binary += String.fromCharCode(b);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function generatePKCE(): Promise<{
    verifier: string;
    challenge: string;
}> {
    const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return { verifier, challenge: base64Url(hash) };
}
export function parseRedirectUrl(input: string): {
    code?: string;
    state?: string;
} {
    const value = input.trim();
    if (!value)
        return {};
    try {
        const url = new URL(value);
        return {
            code: url.searchParams.get("code") ?? undefined,
            state: url.searchParams.get("state") ?? undefined };
    }
    catch {
    }
    if (value.includes("code=")) {
        const params = new URLSearchParams(value);
        return {
            code: params.get("code") ?? undefined,
            state: params.get("state") ?? undefined };
    }
    return { code: value };
}
export function isXaiOrigin(url: URL): boolean {
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && (host === "x.ai" || host.endsWith(".x.ai"));
}
export function validateEndpoint(value: string, field: string): string {
    let url: URL;
    try {
        url = new URL(value);
    }
    catch {
        throw new XaiOAuthError(`xAI OAuth discovery returned invalid ${field}: ${value}`, XaiErrorCode.DISCOVERY_INVALID_ORIGIN);
    }
    if (!isXaiOrigin(url)) {
        throw new XaiOAuthError(`Refusing non-xAI OAuth ${field}: ${value}`, XaiErrorCode.DISCOVERY_INVALID_ORIGIN);
    }
    return url.toString();
}
export async function discover(): Promise<XaiDiscovery> {
    let response: Response;
    try {
        response = await safeFetch(DISCOVERY_URL, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(15000) });
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI OIDC discovery failed: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.DISCOVERY_FAILED);
    }
    if (!response.ok) {
        throw new XaiOAuthError(`xAI OIDC discovery returned ${response.status}`, XaiErrorCode.DISCOVERY_FAILED);
    }
    let payload: Record<string, unknown>;
    try {
        payload = (await readBoundedJson(response, AUTH_MAX_RESPONSE_BYTES)) as Record<string, unknown>;
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI OIDC discovery returned an unparseable body: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.DISCOVERY_FAILED);
    }
    const authorizationEndpoint = validateEndpoint(String(payload.authorization_endpoint ?? ""), "authorization_endpoint");
    const tokenEndpoint = validateEndpoint(String(payload.token_endpoint ?? ""), "token_endpoint");
    const jwksUriRaw = payload.jwks_uri;
    if (typeof jwksUriRaw !== "string" || !jwksUriRaw) {
        throw new XaiOAuthError("xAI OIDC discovery omitted jwks_uri; id_token signature verification requires it.", XaiErrorCode.DISCOVERY_FAILED);
    }
    const jwksUri = validateEndpoint(jwksUriRaw, "jwks_uri");
    const algs = Array.isArray(payload.id_token_signing_alg_values_supported)
        ? payload.id_token_signing_alg_values_supported.filter((a): a is string => typeof a === "string")
        : undefined;
    if (algs && !algs.includes("ES256")) {
        throw new XaiOAuthError("xAI OIDC discovery does not advertise ES256 for id_token signing.", XaiErrorCode.DISCOVERY_FAILED);
    }
    return {
        authorization_endpoint: authorizationEndpoint,
        token_endpoint: tokenEndpoint,
        jwks_uri: jwksUri,
        id_token_signing_alg_values_supported: algs };
}
function raceCallback(callbackPromise: Promise<CallbackResult>, timeoutMs: number, signal?: AbortSignal): Promise<CallbackOutcome> {
    return new Promise((resolve) => {
        let done = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onAbort = () => finish({ kind: "cancelled" });
        const finish = (o: CallbackOutcome) => {
            if (done)
                return;
            done = true;
            if (timer)
                clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            resolve(o);
        };
        if (signal?.aborted) {
            finish({ kind: "cancelled" });
            return;
        }
        timer = setTimeout(() => finish({ kind: "error", message: "Timed out waiting for xAI OAuth callback." }), timeoutMs);
        if (signal)
            signal.addEventListener("abort", onAbort, { once: true });
        callbackPromise.then((r) => finish(r.error
            ? { kind: "error", message: r.errorDescription ?? r.error ?? "xAI authorization failed." }
            : { kind: "ok", code: r.code ?? "", state: r.state ?? "" }), (err) => finish({
            kind: "error",
            message: err instanceof Error ? err.message : String(err) }));
    });
}
interface CallbackResult {
    code?: string;
    state?: string;
    error?: string;
    errorDescription?: string;
}
function startCallbackServer(): Promise<{
    server: import("node:http").Server;
    redirectUri: string;
    waitForCallback: (timeoutMs: number, signal?: AbortSignal) => Promise<CallbackOutcome>;
}> {
    let settle: ((value: CallbackResult) => void) | undefined;
    let served = false;
    const callbackPromise = new Promise<CallbackResult>((resolve) => { settle = resolve; });
    const server = createServer((req, res) => {
        try {
            const origin = req.headers.origin;
            if (origin === "https://accounts.x.ai" || origin === "https://auth.x.ai") {
                res.setHeader("Access-Control-Allow-Origin", origin);
                res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
                res.setHeader("Access-Control-Allow-Headers", "Content-Type");
                res.setHeader("Access-Control-Allow-Private-Network", "true");
                res.setHeader("Vary", "Origin");
            }
            if (req.method === "OPTIONS") {
                res.statusCode = 204;
                res.end();
                return;
            }
            const url = new URL(req.url ?? "/", `http://${CALLBACK_HOST}`);
            if (url.pathname !== CALLBACK_PATH) {
                res.statusCode = 404;
                res.end("Not found");
                return;
            }
            const result: CallbackResult = {
                code: url.searchParams.get("code") ?? undefined,
                state: url.searchParams.get("state") ?? undefined,
                error: url.searchParams.get("error") ?? undefined,
                errorDescription: url.searchParams.get("error_description") ?? undefined };
            if (served) {
                res.statusCode = 200;
                res.setHeader("Content-Type", "text/html; charset=utf-8");
                res.end("<html><body><h1>xAI login already handled.</h1>You can close this tab.</body></html>");
                return;
            }
            served = true;
            res.statusCode = result.error ? 400 : 200;
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            const html = result.error
                ? "<html><body><h1>xAI authorization failed.</h1>You can close this tab.</body></html>"
                : "<html><body><h1>xAI authorization received.</h1>You can close this tab.</body></html>";
            res.end(html);
            settle?.(result);
        }
        catch {
            res.statusCode = 500;
            res.end("Internal error");
        }
    });
    const listen = (port: number) => new Promise<number>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => reject(err);
        server.once("error", onError);
        server.listen(port, CALLBACK_HOST, () => {
            server.removeListener("error", onError);
            const addr = server.address();
            resolve(typeof addr === "object" && addr ? addr.port : port);
        });
    });
    return (async () => {
        let actualPort: number;
        try {
            actualPort = await listen(CALLBACK_PORT);
        }
        catch {
            actualPort = await listen(0);
        }
        server.on("error", (err) => {
            settle?.({
                error: "server_error",
                errorDescription: err instanceof Error ? err.message : String(err) });
        });
        server.unref();
        server.requestTimeout = 10000;
        server.headersTimeout = 12000;
        const redirectUri = `http://${CALLBACK_HOST}:${actualPort}${CALLBACK_PATH}`;
        return {
            server,
            redirectUri,
            waitForCallback: (timeoutMs: number, signal?: AbortSignal) => raceCallback(callbackPromise, timeoutMs, signal) };
    })();
}
interface IdTokenClaims {
    iss?: string;
    aud?: string | string[];
    sub?: string;
    nonce?: string;
    exp?: number;
}
function decodeJwtPayload(token: string): Record<string, unknown> | null {
    const parts = token.split(".");
    if (parts.length !== 3)
        return null;
    try {
        const b64 = parts[1]!.replace(/-/g, "+").replace(/_/g, "/");
        const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
        return JSON.parse(atob(padded)) as Record<string, unknown>;
    }
    catch {
        return null;
    }
}
export function decodeIdToken(token: string): IdTokenClaims | null {
    return decodeJwtPayload(token) as IdTokenClaims | null;
}
export function decodeJwtExp(token: string): number | null {
    const claims = decodeJwtPayload(token);
    if (!claims)
        return null;
    return typeof claims.exp === "number" ? claims.exp : null;
}
function computeExpires(accessToken: string, expiresInSec: number): number {
    const fromExpiresIn = Date.now() + expiresInSec * 1000 - REFRESH_SKEW_MS;
    const exp = decodeJwtExp(accessToken);
    if (exp === null)
        return fromExpiresIn;
    return Math.min(fromExpiresIn, exp * 1000 - REFRESH_SKEW_MS);
}
export function validateIdToken(idToken: string, expectedNonce: string): void {
    const claims = decodeIdToken(idToken);
    if (!claims) {
        throw new XaiOAuthError("xAI token exchange returned an unparseable id_token.", XaiErrorCode.ID_TOKEN_INVALID);
    }
    const iss = typeof claims.iss === "string" ? claims.iss : "";
    let issUrl: URL | undefined;
    try {
        issUrl = new URL(iss);
    }
    catch {
    }
    if (!issUrl || !isXaiOrigin(issUrl)) {
        throw new XaiOAuthError(`xAI id_token has unexpected issuer: ${iss}`, XaiErrorCode.ID_TOKEN_INVALID);
    }
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.some((a) => a === CLIENT_ID)) {
        throw new XaiOAuthError("xAI id_token audience does not include our client_id.", XaiErrorCode.ID_TOKEN_INVALID);
    }
    if (expectedNonce !== "") {
        if (typeof claims.nonce !== "string") {
            throw new XaiOAuthError("xAI id_token omitted the nonce claim; expected one matching the authorize request.", XaiErrorCode.ID_TOKEN_INVALID);
        }
        if (claims.nonce !== expectedNonce) {
            throw new XaiOAuthError("xAI id_token nonce mismatch: possible token injection.", XaiErrorCode.ID_TOKEN_INVALID);
        }
    }
    if (typeof claims.exp === "number" && claims.exp * 1000 < Date.now() - ID_TOKEN_CLOCK_SKEW_MS) {
        throw new XaiOAuthError("xAI id_token has expired.", XaiErrorCode.ID_TOKEN_INVALID);
    }
}
const ID_TOKEN_EXPECTED_ALG = "ES256";
const ID_TOKEN_FORBIDDEN_HEADER_PARAMS = ["crit", "jku", "jwk", "x5u", "x5c", "x5t", "b64"] as const;
interface XaiJwk extends JsonWebKey {
    kid?: string;
}
const JWKS_TTL_MS = 60 * 60 * 1000;
let jwksCache: {
    uri: string;
    keys: XaiJwk[];
    fetchedAt: number;
} | null = null;
export function getCachedJwks(): XaiJwk[] | null {
    return jwksCache && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS ? jwksCache.keys : null;
}
export function resetJwksCacheForTests(): void {
    jwksCache = null;
}
const JWKS_CONTENT_TYPES = new Set(["application/json", "application/jwk-set+json"]);
const JWKS_MAX_RESPONSE_BYTES = 64 * 1024;
export async function fetchJwks(jwksUri: string, opts: {
    force?: boolean;
} = {}): Promise<XaiJwk[]> {
    validateEndpoint(jwksUri, "jwks_uri");
    if (!opts.force
        && jwksCache
        && jwksCache.uri === jwksUri
        && Date.now() - jwksCache.fetchedAt < JWKS_TTL_MS) {
        return jwksCache.keys;
    }
    let response: Response;
    try {
        response = await safeFetch(jwksUri, {
            headers: { Accept: "application/json, application/jwk-set+json" },
            signal: AbortSignal.timeout(10000) });
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI JWKS fetch failed: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.ID_TOKEN_INVALID);
    }
    if (!response.ok) {
        throw new XaiOAuthError(`xAI JWKS fetch returned ${response.status}`, XaiErrorCode.ID_TOKEN_INVALID);
    }
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (!contentType || !JWKS_CONTENT_TYPES.has(contentType)) {
        throw new XaiOAuthError("xAI JWKS response was not application/json or application/jwk-set+json.", XaiErrorCode.ID_TOKEN_INVALID);
    }
    let text: string;
    try {
        text = await readBoundedText(response, JWKS_MAX_RESPONSE_BYTES);
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI JWKS response exceeded the size limit or was unreadable: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.ID_TOKEN_INVALID);
    }
    let parsed: unknown;
    try {
        parsed = parseBoundedJson(text);
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI JWKS response was not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.ID_TOKEN_INVALID);
    }
    const obj = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    const keysRaw = obj?.keys;
    if (!Array.isArray(keysRaw)) {
        throw new XaiOAuthError("xAI JWKS response did not contain a keys array.", XaiErrorCode.ID_TOKEN_INVALID);
    }
    const keys = keysRaw.filter((k): k is XaiJwk => !!k && typeof k === "object" && !Array.isArray(k) && !("d" in k)).map((k) => k as XaiJwk);
    jwksCache = { uri: jwksUri, keys, fetchedAt: Date.now() };
    return keys;
}
function decodeJwtHeader(token: string): Record<string, unknown> | null {
    const parts = token.split(".");
    if (parts.length !== 3)
        return null;
    try {
        const b64 = parts[0]!.replace(/-/g, "+").replace(/_/g, "/");
        const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
        return JSON.parse(atob(padded)) as Record<string, unknown>;
    }
    catch {
        return null;
    }
}
function base64urlToBytes(b64url: string): Uint8Array<ArrayBuffer> {
    const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const binary = atob(padded);
    const buffer = new ArrayBuffer(binary.length);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i++)
        bytes[i] = binary.charCodeAt(i);
    return bytes;
}
export async function verifyIdTokenSignature(idToken: string, jwksUri: string): Promise<void> {
    const parts = idToken.split(".");
    if (parts.length !== 3) {
        throw new XaiOAuthError("xAI id_token is not a signed JWT.", XaiErrorCode.ID_TOKEN_INVALID);
    }
    const [headerB64, payloadB64, sigB64] = parts as [
        string,
        string,
        string
    ];
    const header = decodeJwtHeader(idToken);
    if (!header) {
        throw new XaiOAuthError("xAI id_token header was unparseable.", XaiErrorCode.ID_TOKEN_INVALID);
    }
    if (header.alg !== ID_TOKEN_EXPECTED_ALG) {
        throw new XaiOAuthError(`xAI id_token header declared alg \`${header.alg ?? "(missing)"}\`, expected ${ID_TOKEN_EXPECTED_ALG}.`, XaiErrorCode.ID_TOKEN_INVALID);
    }
    for (const param of ID_TOKEN_FORBIDDEN_HEADER_PARAMS) {
        if (param in header) {
            throw new XaiOAuthError(`xAI id_token header carries unsupported parameter \`${param}\`.`, XaiErrorCode.ID_TOKEN_INVALID);
        }
    }
    const kid = typeof header.kid === "string" ? header.kid : undefined;
    let keys = await fetchJwks(jwksUri);
    let candidates = kid ? keys.filter((k) => k.kid === kid) : keys;
    if (candidates.length === 0 && kid) {
        keys = await fetchJwks(jwksUri, { force: true });
        candidates = keys.filter((k) => k.kid === kid);
    }
    if (candidates.length === 0) {
        throw new XaiOAuthError(kid ? `xAI id_token kid \`${kid}\` is not present in the JWKS.` : "xAI JWKS has no keys to match against.", XaiErrorCode.ID_TOKEN_SIGNATURE_INVALID);
    }
    if (!kid && candidates.length > 1) {
        throw new XaiOAuthError("xAI id_token header omitted kid but the JWKS contains multiple keys.", XaiErrorCode.ID_TOKEN_SIGNATURE_INVALID);
    }
    const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const signature = base64urlToBytes(sigB64);
    let verified = false;
    for (const candidate of candidates) {
        try {
            const key = await crypto.subtle.importKey("jwk", candidate, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
            if (await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, signingInput)) {
                verified = true;
                break;
            }
        }
        catch {
        }
    }
    if (!verified) {
        throw new XaiOAuthError("xAI id_token signature did not verify against the pinned JWKS.", XaiErrorCode.ID_TOKEN_SIGNATURE_INVALID);
    }
}
async function exchangeCode(tokenEndpoint: string, code: string, redirectUri: string, verifier: string, expectedNonce: string, jwksUri: string): Promise<XaiOAuthCredentials> {
    const response = await safeFetch(tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: CLIENT_ID,
            code,
            redirect_uri: redirectUri,
            code_verifier: verifier }),
        signal: AbortSignal.timeout(15000) });
    if (!response.ok) {
        const errText = await readBoundedText(response, AUTH_MAX_RESPONSE_BYTES).catch(() => "");
        let oauthError = "";
        try {
            oauthError = String((JSON.parse(errText) as {
                error?: unknown;
            }).error ?? "");
        }
        catch { }
        const cls = classifyHttpStatus(response.status);
        throw new XaiOAuthError(`xAI token exchange failed: ${oauthError || cls.label}`, XaiErrorCode.TOKEN_EXCHANGE_FAILED, cls.fatal);
    }
    let payload: Record<string, unknown>;
    try {
        payload = (await readBoundedJson(response, AUTH_MAX_RESPONSE_BYTES)) as Record<string, unknown>;
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI token exchange returned an unparseable body: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.TOKEN_EXCHANGE_INVALID);
    }
    const access = String(payload.access_token ?? "");
    const refresh = String(payload.refresh_token ?? "");
    if (!access) {
        throw new XaiOAuthError("xAI token exchange did not return access_token.", XaiErrorCode.TOKEN_EXCHANGE_INVALID);
    }
    if (!refresh) {
        throw new XaiOAuthError("xAI token exchange did not return refresh_token.", XaiErrorCode.TOKEN_EXCHANGE_INVALID);
    }
    const expiresIn = typeof payload.expires_in === "number" ? payload.expires_in : Number(payload.expires_in ?? 3600);
    const idToken = String(payload.id_token ?? "");
    if (idToken) {
        validateIdToken(idToken, expectedNonce);
        await verifyIdTokenSignature(idToken, jwksUri);
    }
    return {
        access,
        refresh,
        expires: computeExpires(access, expiresIn),
        tokenEndpoint,
        idToken,
        tokenType: String(payload.token_type ?? "Bearer"),
        baseUrl: getBaseUrl() };
}
interface DeviceCodeResponse {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete?: string;
    expires_in: number;
    interval?: number;
}
async function requestDeviceCode(signal?: AbortSignal): Promise<DeviceCodeResponse> {
    const body = new URLSearchParams({
        client_id: CLIENT_ID,
        scope: SCOPE,
        referrer: "grok-build" });
    const response = await safeFetch(DEVICE_CODE_URL, {
        method: "POST",
        headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "x-grok-client-version": resolveClientVersion(),
            "x-grok-client-surface": "cli" },
        body,
        signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]) });
    if (!response.ok) {
        const errText = await readBoundedText(response, AUTH_MAX_RESPONSE_BYTES).catch(() => "");
        let oauthError = "";
        try {
            oauthError = String((JSON.parse(errText) as {
                error?: unknown;
            }).error ?? "");
        }
        catch { }
        const cls = classifyHttpStatus(response.status);
        throw new XaiOAuthError(`xAI device-code request failed: ${oauthError || cls.label}`, XaiErrorCode.DEVICE_CODE_FAILED, cls.fatal);
    }
    try {
        return (await readBoundedJson(response, AUTH_MAX_RESPONSE_BYTES)) as DeviceCodeResponse;
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI device-code response was not parseable: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.DEVICE_CODE_FAILED);
    }
}
export async function loginDeviceCode(callbacks: import("@earendil-works/pi-ai").OAuthLoginCallbacks): Promise<import("@earendil-works/pi-ai").OAuthCredentials> {
    const { signal } = callbacks;
    if (signal?.aborted)
        throw outcomeToError({ kind: "cancelled" });
    const discovery = await discover();
    const device = await requestDeviceCode(signal);
    const display = device.verification_uri_complete ?? device.verification_uri;
    type DeviceCodeInfo = {
        userCode: string;
        verificationUri: string;
        intervalSeconds?: number;
        expiresInSeconds?: number;
    };
    type CallbacksWithDeviceCode = import("@earendil-works/pi-ai").OAuthLoginCallbacks & {
        onDeviceCode?: (info: DeviceCodeInfo) => void;
    };
    const cb = callbacks as CallbacksWithDeviceCode;
    if (typeof cb.onDeviceCode === "function") {
        cb.onDeviceCode({
            userCode: device.user_code,
            verificationUri: display,
            intervalSeconds: device.interval,
            expiresInSeconds: device.expires_in });
    }
    else {
        callbacks.onAuth({
            url: display,
            instructions: `Open ${display} and enter code ${device.user_code}. Or approve at ${device.verification_uri}.` });
        if (typeof callbacks.onManualCodeInput === "function") {
            callbacks.onManualCodeInput().catch(() => { });
        }
    }
    let interval = Math.max(1, device.interval ?? 5);
    const deadline = Date.now() + Math.max(device.expires_in, 60) * 1000;
    const sleep = (ms: number): Promise<void> => {
        if (signal?.aborted)
            return Promise.reject(outcomeToError({ kind: "cancelled" }));
        return new Promise<void>((resolve, reject) => {
            const onAbort = () => { clearTimeout(t); reject(outcomeToError({ kind: "cancelled" })); };
            const t = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
            signal?.addEventListener("abort", onAbort, { once: true });
        });
    };
    for (;;) {
        await sleep(interval * 1000);
        if (Date.now() > deadline) {
            throw new XaiOAuthError("xAI device code expired. Restart /login.", XaiErrorCode.DEVICE_CODE_FAILED, true);
        }
        const response = await safeFetch(DEVICE_TOKEN_URL, {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "x-grok-client-version": resolveClientVersion(),
                "x-grok-client-surface": "cli" },
            body: new URLSearchParams({
                grant_type: DEVICE_GRANT_TYPE,
                device_code: device.device_code,
                client_id: CLIENT_ID }),
            signal: AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]) });
        if (response.ok) {
            let payload: Record<string, unknown>;
            try {
                payload = (await readBoundedJson(response, AUTH_MAX_RESPONSE_BYTES)) as Record<string, unknown>;
            }
            catch (cause) {
                throw new XaiOAuthError(`xAI device token response was not parseable: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.DEVICE_CODE_FAILED, true);
            }
            return await shapeDeviceToken(payload, DEVICE_TOKEN_URL, discovery.jwks_uri);
        }
        let errBody: {
            error?: string;
            error_description?: string;
        } = {};
        const errText = await readBoundedText(response, AUTH_MAX_RESPONSE_BYTES).catch(() => "");
        try {
            errBody = JSON.parse(errText);
        }
        catch { }
        switch (errBody.error) {
            case "authorization_pending":
                continue;
            case "slow_down":
                interval += 5;
                continue;
            case "access_denied":
                throw new XaiOAuthError("xAI device login denied.", XaiErrorCode.DEVICE_CODE_FAILED, true);
            case "expired_token":
                throw new XaiOAuthError("xAI device code expired. Restart /login.", XaiErrorCode.DEVICE_CODE_FAILED, true);
            default:
                throw new XaiOAuthError(`xAI device token exchange failed: ${errBody.error ?? response.status}`, XaiErrorCode.DEVICE_CODE_FAILED);
        }
    }
}
async function shapeDeviceToken(payload: Record<string, unknown>, tokenEndpoint: string, jwksUri: string): Promise<import("@earendil-works/pi-ai").OAuthCredentials> {
    const access = String(payload.access_token ?? "");
    if (!access) {
        throw new XaiOAuthError("xAI device login did not return access_token.", XaiErrorCode.DEVICE_CODE_FAILED, true);
    }
    const refresh = String(payload.refresh_token ?? "");
    if (!refresh) {
        throw new XaiOAuthError("xAI device login did not return refresh_token.", XaiErrorCode.DEVICE_CODE_FAILED, true);
    }
    const expiresIn = typeof payload.expires_in === "number" ? payload.expires_in : Number(payload.expires_in ?? 3600);
    const idToken = String(payload.id_token ?? "");
    if (idToken) {
        validateIdToken(idToken, "");
        await verifyIdTokenSignature(idToken, jwksUri);
    }
    return {
        access,
        refresh,
        expires: computeExpires(access, expiresIn),
        tokenEndpoint,
        idToken,
        tokenType: String(payload.token_type ?? "Bearer"),
        baseUrl: getBaseUrl() };
}
export async function login(callbacks: import("@earendil-works/pi-ai").OAuthLoginCallbacks): Promise<import("@earendil-works/pi-ai").OAuthCredentials> {
    const { signal } = callbacks;
    if (signal?.aborted)
        throw outcomeToError({ kind: "cancelled" });
    const method = (process.env.PI_XAI_LOGIN_METHOD || "device").toLowerCase();
    if (method !== "browser" && method !== "callback") {
        return loginDeviceCode(callbacks);
    }
    const discovery = await discover();
    const { verifier, challenge } = await generatePKCE();
    const state = base64Url(crypto.getRandomValues(new Uint8Array(16)));
    const nonce = base64Url(crypto.getRandomValues(new Uint8Array(16)));
    const callback = await startCallbackServer();
    try {
        const authUrl = new URL(discovery.authorization_endpoint);
        authUrl.searchParams.set("response_type", "code");
        authUrl.searchParams.set("client_id", CLIENT_ID);
        authUrl.searchParams.set("redirect_uri", callback.redirectUri);
        authUrl.searchParams.set("scope", SCOPE);
        authUrl.searchParams.set("code_challenge", challenge);
        authUrl.searchParams.set("code_challenge_method", "S256");
        authUrl.searchParams.set("state", state);
        authUrl.searchParams.set("nonce", nonce);
        authUrl.searchParams.set("plan", "generic");
        authUrl.searchParams.set("referrer", "pi-grok");
        callbacks.onAuth({
            url: authUrl.toString(),
            instructions: `Authorize xAI, then return to pi. Callback listener: ${callback.redirectUri}` });
        let manualCode: string | undefined;
        let manualError: Error | undefined;
        const manualPromise = callbacks.onManualCodeInput
            ? callbacks.onManualCodeInput()
                .then((input) => {
                manualCode = input;
            })
                .catch((err) => {
                manualError = err instanceof Error ? err : new Error(String(err));
            })
            : undefined;
        let outcome: CallbackOutcome | undefined;
        if (manualPromise) {
            const callbackAbort = new AbortController();
            const onLoginAbort = () => callbackAbort.abort();
            if (signal) {
                if (signal.aborted)
                    callbackAbort.abort();
                signal.addEventListener("abort", onLoginAbort, { once: true });
            }
            await Promise.race([
                callback.waitForCallback(180000, callbackAbort.signal).then((o) => { outcome = o; }),
                manualPromise,
            ]);
            callbackAbort.abort();
            signal?.removeEventListener("abort", onLoginAbort);
        }
        else {
            outcome = await callback.waitForCallback(180000, signal);
        }
        if (manualError) {
            throw manualError;
        }
        if (!outcome && manualCode) {
            const parsed = parseRedirectUrl(manualCode);
            if (parsed.state && parsed.state !== state) {
                throw new XaiOAuthError("xAI OAuth state mismatch: possible CSRF.", XaiErrorCode.STATE_MISMATCH);
            }
            if (!parsed.code) {
                throw new XaiOAuthError("xAI OAuth paste did not include an authorization code.", XaiErrorCode.CODE_MISSING);
            }
            outcome = { kind: "ok", code: parsed.code, state: parsed.state ?? state };
        }
        const resolved = outcome;
        if (!resolved || resolved.kind === "cancelled" || resolved.kind === "error") {
            throw outcomeToError(resolved ?? { kind: "error", message: "xAI OAuth callback produced no outcome." });
        }
        if (resolved.state !== state) {
            throw new XaiOAuthError("xAI OAuth state mismatch: possible CSRF.", XaiErrorCode.STATE_MISMATCH);
        }
        if (!resolved.code) {
            throw new XaiOAuthError("xAI OAuth callback did not include an authorization code.", XaiErrorCode.CODE_MISSING);
        }
        callbacks.onProgress?.("Exchanging authorization code for tokens...");
        const credentials = await exchangeCode(discovery.token_endpoint, resolved.code, callback.redirectUri, verifier, nonce, discovery.jwks_uri);
        credentials.discovery = discovery;
        return credentials;
    }
    finally {
        if (callback.server.listening)
            callback.server.close();
    }
}
const refreshLocks = new Map<string, Promise<import("@earendil-works/pi-ai").OAuthCredentials>>();
async function withRefreshLock(key: string, fn: () => Promise<import("@earendil-works/pi-ai").OAuthCredentials>): Promise<import("@earendil-works/pi-ai").OAuthCredentials> {
    const existing = refreshLocks.get(key);
    if (existing)
        return existing;
    const p = (async () => {
        try {
            return await fn();
        }
        finally {
            refreshLocks.delete(key);
        }
    })();
    refreshLocks.set(key, p);
    return p;
}
export async function refresh(credentials: import("@earendil-works/pi-ai").OAuthCredentials): Promise<import("@earendil-works/pi-ai").OAuthCredentials> {
    if (!credentials.refresh) {
        throw new XaiOAuthError("Missing refresh_token. Re-login required.", XaiErrorCode.REFRESH_MISSING, true);
    }
    return withRefreshLock(credentials.refresh, () => refreshOnce(credentials));
}
async function refreshOnce(credentials: import("@earendil-works/pi-ai").OAuthCredentials): Promise<import("@earendil-works/pi-ai").OAuthCredentials> {
    const xai = credentials as XaiOAuthCredentials;
    const tokenEndpoint = xai.tokenEndpoint || xai.discovery?.token_endpoint || (await discover()).token_endpoint;
    validateEndpoint(tokenEndpoint, "token_endpoint");
    const response = await safeFetch(tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: CLIENT_ID,
            refresh_token: credentials.refresh }),
        signal: AbortSignal.timeout(15000) });
    if (!response.ok) {
        let errBody: {
            error?: string;
        } = {};
        const text = await readBoundedText(response, AUTH_MAX_RESPONSE_BYTES).catch(() => "");
        try {
            errBody = JSON.parse(text);
        }
        catch { }
        const code = typeof errBody.error === "string" ? errBody.error : "";
        const isFatal = code === "invalid_grant" || code === "invalid_client";
        const cls = classifyHttpStatus(response.status);
        const detail = code || cls.label;
        throw new XaiOAuthError(`xAI token refresh failed: ${detail}`, XaiErrorCode.REFRESH_FAILED, isFatal);
    }
    let payload: Record<string, unknown>;
    try {
        payload = (await readBoundedJson(response, AUTH_MAX_RESPONSE_BYTES)) as Record<string, unknown>;
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI token refresh returned an unparseable body: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.REFRESH_FAILED, true);
    }
    const access = String(payload.access_token ?? "");
    if (!access) {
        throw new XaiOAuthError("xAI token refresh did not return access_token.", XaiErrorCode.REFRESH_FAILED, true);
    }
    const refresh_new = String(payload.refresh_token ?? credentials.refresh);
    const expiresIn = typeof payload.expires_in === "number" ? payload.expires_in : Number(payload.expires_in ?? 3600);
    const previousIdToken = typeof xai.idToken === "string" ? xai.idToken : "";
    const idToken = String(payload.id_token ?? previousIdToken);
    if (payload.id_token) {
        const jwksUri = xai.discovery?.jwks_uri || (await discover()).jwks_uri;
        validateIdToken(idToken, "");
        await verifyIdTokenSignature(idToken, jwksUri);
    }
    return {
        ...xai,
        access,
        refresh: refresh_new,
        expires: computeExpires(access, expiresIn),
        tokenEndpoint,
        idToken,
        tokenType: String(payload.token_type ?? xai.tokenType ?? "Bearer"),
        baseUrl: getBaseUrl() };
}
