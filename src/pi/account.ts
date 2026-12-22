import { CLI_PROXY_BASE_URL, buildProxyHeaders } from "./models.js";
import { XaiErrorCode, XaiOAuthError, classifyHttpStatus, readBoundedJson, readBoundedText, safeFetch } from "./http.js";
const PROXY_TIMEOUT_MS = 10000;
const PROXY_MAX_RESPONSE_BYTES = 64 * 1024;
export interface XaiUser {
    userId: string;
    email: string | null;
    firstName: string | null;
    lastName: string | null;
    profileImageAssetId: string | null;
    userBlockedReason: string | null;
    principalType: string | null;
    principalId: string | null;
    teamId: string | null;
    teamName: string | null;
    teamRole: string | null;
    teamBlockedReasons: string[] | null;
    organizationId: string | null;
    organizationName: string | null;
    organizationRole: string | null;
    codingDataRetentionOptOut: boolean;
    hasGrokCodeAccess: boolean;
    isZdr?: boolean;
}
function proxyHeaders(token: string, json: boolean): Record<string, string> {
    return {
        Authorization: `Bearer ${token}`,
        ...(json ? { "Content-Type": "application/json" } : {}),
        ...buildProxyHeaders() };
}
async function proxyError(prefix: string, res: Response): Promise<never> {
    await readBoundedText(res, PROXY_MAX_RESPONSE_BYTES).catch(() => undefined);
    const cls = classifyHttpStatus(res.status);
    throw new XaiOAuthError(`${prefix}: ${cls.label}`, cls.code, cls.fatal);
}
export async function fetchUser(token: string): Promise<XaiUser> {
    let res: Response;
    try {
        res = await safeFetch(`${CLI_PROXY_BASE_URL}/user`, {
            headers: proxyHeaders(token, false),
            signal: AbortSignal.timeout(PROXY_TIMEOUT_MS) });
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI account lookup failed: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.PROXY_REQUEST_FAILED);
    }
    if (res.status === 401) {
        throw new XaiOAuthError("xAI authentication failed. Re-login required.", XaiErrorCode.PROXY_REQUEST_FAILED, true);
    }
    if (!res.ok)
        return proxyError("xAI account lookup failed", res);
    try {
        return (await readBoundedJson(res, PROXY_MAX_RESPONSE_BYTES)) as XaiUser;
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI account lookup returned an unparseable body: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.PROXY_REQUEST_FAILED);
    }
}
export async function setCodingDataRetention(token: string, optOut: boolean): Promise<boolean> {
    let res: Response;
    try {
        res = await safeFetch(`${CLI_PROXY_BASE_URL}/privacy/coding-data-retention`, {
            method: "PUT",
            headers: proxyHeaders(token, true),
            body: JSON.stringify({ codingDataRetentionOptOut: optOut }),
            signal: AbortSignal.timeout(PROXY_TIMEOUT_MS) });
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI privacy update failed: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.PROXY_REQUEST_FAILED);
    }
    if (res.status === 401) {
        throw new XaiOAuthError("xAI authentication failed. Re-login required.", XaiErrorCode.PROXY_REQUEST_FAILED, true);
    }
    if (!res.ok)
        return proxyError("xAI privacy update failed", res);
    let body: {
        codingDataRetentionOptOut?: boolean;
    };
    try {
        body = (await readBoundedJson(res, PROXY_MAX_RESPONSE_BYTES)) as {
            codingDataRetentionOptOut?: boolean;
        };
    }
    catch (cause) {
        throw new XaiOAuthError(`xAI privacy update returned an unparseable body: ${cause instanceof Error ? cause.message : String(cause)}`, XaiErrorCode.PROXY_REQUEST_FAILED);
    }
    return body.codingDataRetentionOptOut ?? optOut;
}
type PrivacyArg = {
    kind: "select";
} | {
    kind: "set";
    optOut: boolean;
} | {
    kind: "invalid";
    arg: string;
};
export const PRIVACY_ALIASES: Record<string, boolean> = {
    "opt-in": false,
    in: false,
    share: false,
    "opt-out": true,
    out: true,
    private: true };
export function parsePrivacyArg(arg: string): PrivacyArg {
    const key = arg.trim().toLowerCase();
    if (key === "")
        return { kind: "select" };
    if (key in PRIVACY_ALIASES)
        return { kind: "set", optOut: PRIVACY_ALIASES[key] };
    return { kind: "invalid", arg };
}
const PRIVACY_DESC_OPT_OUT = "your coding data is not used to train or improve xAI's models";
const PRIVACY_DESC_SHARE = "your coding data may be used to train and improve xAI's models";
export interface PrivacyChoice {
    label: string;
    optOut: boolean;
    current: boolean;
}
export function privacyChoices(currentOptOut: boolean): PrivacyChoice[] {
    return [
        {
            label: `Privacy mode (${PRIVACY_DESC_OPT_OUT})`,
            optOut: true,
            current: currentOptOut === true },
        {
            label: `Share data (${PRIVACY_DESC_SHARE})`,
            optOut: false,
            current: currentOptOut === false },
    ];
}
export function privacyUsage(): string {
    const ins = Object.entries(PRIVACY_ALIASES)
        .filter(([, v]) => v === false)
        .map(([k]) => k)
        .join(", ");
    const outs = Object.entries(PRIVACY_ALIASES)
        .filter(([, v]) => v === true)
        .map(([k]) => k)
        .join(", ");
    return `Valid: opt-in (${ins}) | opt-out (${outs})`;
}
export function privacyLine(user: Pick<XaiUser, "codingDataRetentionOptOut" | "isZdr">): string {
    if (user.isZdr)
        return "Zero Data Retention enabled (locked by your organization)";
    return user.codingDataRetentionOptOut
        ? `privacy mode (${PRIVACY_DESC_OPT_OUT})`
        : `share data (${PRIVACY_DESC_SHARE})`;
}
export function formatStatusBlock(parts: {
    user: XaiUser | null;
    modelCount: number;
    tokenSource: "oauth" | "env" | "none";
    discovery?: {
        state: "cold" | "in-flight" | "warm";
        modelCount: number;
        fetchedAt: number;
        lastError: string | null;
    };
}): string {
    const { user, modelCount, tokenSource, discovery } = parts;
    const lines: string[] = [];
    if (tokenSource === "env") {
        lines.push("xAI: XAI_OAUTH_TOKEN env bypass (no auto-refresh)");
    }
    else if (tokenSource === "none") {
        lines.push("xAI: not logged in. Run /login, choose xAI (SuperGrok Subscription).");
        return lines.join("\n");
    }
    lines.push(`Models: ${modelCount} available`);
    if (user) {
        lines.push(`Account: ${formatAccountLabel(user)}`);
        if (user.teamName)
            lines.push(`Team: ${user.teamName}`);
        if (user.organizationName)
            lines.push(`Org: ${user.organizationName}`);
        lines.push(`Code access: ${user.hasGrokCodeAccess ? "yes" : "no"}`);
        lines.push(`Privacy: ${privacyLine(user)}`);
    }
    if (discovery) {
        const age = discovery.fetchedAt ? formatAge(Date.now() - discovery.fetchedAt) : null;
        const warmLabel = `warm (${discovery.modelCount} models)` + (age ? `, ${age} ago` : "");
        const label = discovery.state === "warm"
            ? warmLabel
            : discovery.state === "in-flight"
                ? "fetching"
                : "cold (using built-in list)";
        lines.push(`Catalog: ${label}${discovery.lastError ? ` - last error: ${discovery.lastError}` : ""}`);
    }
    return lines.join("\n");
}
function formatAge(ms: number): string {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60)
        return `${s}s`;
    const m = Math.round(s / 60);
    if (m < 60)
        return `${m}m`;
    const h = Math.round(m / 60);
    if (h < 24)
        return `${h}h`;
    return `${Math.round(h / 24)}d`;
}
function formatAccountLabel(user: XaiUser): string {
    const name = [user.firstName, user.lastName].filter((s): s is string => !!s).join(" ").trim();
    const email = user.email ?? "";
    if (name && email)
        return `${name} <${email}>`;
    return name || email || user.userId;
}
const USAGE_TIMEOUT_MS = 15000;
const USAGE_MAX_RESPONSE_BYTES = 64 * 1024;
const USAGE_MAX_HISTORY_PERIODS = 24;
const USAGE_MAX_LABEL_LENGTH = 80;
const USAGE_MAX_TIMESTAMP_LENGTH = 64;
const MAX_USER_ID_LENGTH = 256;
const MIN_BILLING_YEAR = 2000;
const MAX_BILLING_YEAR = 2200;
const MAX_CENTS = 1000000000000;
const USER_ID_PATTERN = /^[\x21-\x7e]+$/;
const RFC3339_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
export interface XaiProductUsage {
    product: string;
    usagePercent: number;
}
export interface XaiUsagePeriod {
    type?: string;
    start?: string;
    end?: string;
}
export interface XaiUsageBillingCycle {
    year: number;
    month: number;
}
export interface XaiUsageHistoryPeriod {
    period?: XaiUsagePeriod;
    billingCycle?: XaiUsageBillingCycle;
    includedUsedCents?: number;
    onDemandUsedCents?: number;
    totalUsedCents?: number;
}
export interface XaiUsageSnapshot {
    creditUsagePercent?: number;
    currentPeriod?: XaiUsagePeriod;
    usedCents?: number;
    monthlyLimitCents?: number;
    prepaidBalanceCents?: number;
    onDemandCapCents?: number;
    onDemandUsedCents?: number;
    isUnifiedBillingUser?: boolean;
    onDemandEnabled?: boolean;
    subscriptionTier?: string;
    productUsage?: XaiProductUsage[];
    history: XaiUsageHistoryPeriod[];
}
export class XaiUsageError extends Error {
    constructor(message: string, public readonly code: "auth" | "http" | "transport" | "invalid", public readonly reloginRequired = false) {
        super(message);
        this.name = "XaiUsageError";
    }
}
function asObject(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}
function asLabel(value: unknown): string | undefined {
    if (typeof value !== "string")
        return undefined;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > USAGE_MAX_LABEL_LENGTH)
        return undefined;
    if (/[\u0000-\u001f\u007f]/.test(trimmed))
        return undefined;
    return trimmed;
}
function asTimestamp(value: unknown): string | undefined {
    if (typeof value !== "string" || value.length > USAGE_MAX_TIMESTAMP_LENGTH)
        return undefined;
    const match = value.match(RFC3339_PATTERN);
    if (!match)
        return undefined;
    const [, ys, mos, ds, hs, mis, ss, sign, ohs, omis] = match;
    const year = Number(ys);
    const month = Number(mos);
    const day = Number(ds);
    const hour = Number(hs);
    const minute = Number(mis);
    const second = Number(ss);
    const offsetHour = ohs === undefined ? 0 : Number(ohs);
    const offsetMinute = omis === undefined ? 0 : Number(omis);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (month < 1 || month > 12
        || day < 1 || day > daysInMonth[month - 1]
        || hour > 23 || minute > 59 || second > 59
        || offsetHour > 23 || offsetMinute > 59
        || (sign !== undefined && sign !== "+" && sign !== "-")
        || !Number.isFinite(Date.parse(value)))
        return undefined;
    return value;
}
function asPercent(value: unknown): number | undefined {
    if (typeof value !== "number" || !Number.isFinite(value))
        return undefined;
    return Math.max(0, Math.min(100, value));
}
function asCents(value: unknown): number | undefined {
    const wrapper = asObject(value);
    if (!wrapper)
        return undefined;
    const cents = wrapper.val;
    return typeof cents === "number"
        && Number.isSafeInteger(cents)
        && cents >= 0
        && cents <= MAX_CENTS
        ? cents
        : undefined;
}
function parsePeriod(value: unknown): XaiUsagePeriod | undefined {
    const obj = asObject(value);
    if (!obj)
        return undefined;
    const result: XaiUsagePeriod = {};
    const type = asLabel(obj.type);
    const start = asTimestamp(obj.start);
    const end = asTimestamp(obj.end);
    if (type)
        result.type = type;
    if (start)
        result.start = start;
    if (end)
        result.end = end;
    return Object.keys(result).length > 0 ? result : undefined;
}
function parseBillingCycle(value: unknown): XaiUsageBillingCycle | undefined {
    const obj = asObject(value);
    if (!obj)
        return undefined;
    const { year, month } = obj;
    return Number.isSafeInteger(year)
        && Number.isSafeInteger(month)
        && (year as number) >= MIN_BILLING_YEAR
        && (year as number) <= MAX_BILLING_YEAR
        && (month as number) >= 1
        && (month as number) <= 12
        ? { year: year as number, month: month as number }
        : undefined;
}
function parseHistoryPeriod(value: unknown): XaiUsageHistoryPeriod | undefined {
    const obj = asObject(value);
    if (!obj)
        return undefined;
    const result: XaiUsageHistoryPeriod = {};
    const period = parsePeriod(obj.period);
    const cycle = parseBillingCycle(obj.billingCycle);
    const included = asCents(obj.includedUsed);
    const onDemand = asCents(obj.onDemandUsed);
    const total = asCents(obj.totalUsed);
    if (period)
        result.period = period;
    if (cycle)
        result.billingCycle = cycle;
    if (included !== undefined)
        result.includedUsedCents = included;
    if (onDemand !== undefined)
        result.onDemandUsedCents = onDemand;
    if (total !== undefined)
        result.totalUsedCents = total;
    return Object.keys(result).length > 0 ? result : undefined;
}
function parseProductUsage(value: unknown): XaiProductUsage | undefined {
    const obj = asObject(value);
    if (!obj)
        return undefined;
    const product = asLabel(obj.product);
    const usagePercent = asPercent(obj.usagePercent);
    if (product === undefined || usagePercent === undefined)
        return undefined;
    return { product, usagePercent };
}
export function parseUserId(value: unknown): string {
    const obj = asObject(value);
    const userId = obj?.userId;
    if (typeof userId !== "string"
        || !userId
        || userId.length > MAX_USER_ID_LENGTH
        || !USER_ID_PATTERN.test(userId)) {
        throw new XaiUsageError("xAI account identity could not be verified; billing was not requested.", "invalid");
    }
    return userId;
}
export function parseUsageBody(body: unknown): XaiUsageSnapshot {
    const root = asObject(body);
    if (!root) {
        throw new XaiUsageError("xAI usage returned an invalid response.", "invalid");
    }
    if (root.config !== undefined && root.config !== null && !asObject(root.config)) {
        throw new XaiUsageError("xAI usage returned an invalid response.", "invalid");
    }
    const snapshot: XaiUsageSnapshot = { history: [] };
    const tier = asLabel(root.subscriptionTier);
    if (tier)
        snapshot.subscriptionTier = tier;
    if (typeof root.onDemandEnabled === "boolean")
        snapshot.onDemandEnabled = root.onDemandEnabled;
    const config = asObject(root.config);
    if (!config)
        return snapshot;
    const history = config.history;
    if (history !== undefined && !Array.isArray(history)) {
        throw new XaiUsageError("xAI usage returned invalid billing history.", "invalid");
    }
    if (Array.isArray(history) && history.length > USAGE_MAX_HISTORY_PERIODS) {
        throw new XaiUsageError("xAI usage returned too many billing periods.", "invalid");
    }
    const percent = asPercent(config.creditUsagePercent);
    const monthlyLimit = asCents(config.monthlyLimit);
    const used = asCents(config.used);
    const onDemandCap = asCents(config.onDemandCap);
    const onDemandUsed = asCents(config.onDemandUsed);
    const prepaid = asCents(config.prepaidBalance);
    const currentPeriod = parsePeriod(config.currentPeriod);
    if (percent !== undefined)
        snapshot.creditUsagePercent = percent;
    if (monthlyLimit !== undefined)
        snapshot.monthlyLimitCents = monthlyLimit;
    if (used !== undefined)
        snapshot.usedCents = used;
    if (onDemandCap !== undefined)
        snapshot.onDemandCapCents = onDemandCap;
    if (onDemandUsed !== undefined)
        snapshot.onDemandUsedCents = onDemandUsed;
    if (prepaid !== undefined)
        snapshot.prepaidBalanceCents = prepaid;
    if (currentPeriod)
        snapshot.currentPeriod = currentPeriod;
    if (typeof config.isUnifiedBillingUser === "boolean")
        snapshot.isUnifiedBillingUser = config.isUnifiedBillingUser;
    if (!snapshot.currentPeriod) {
        const start = asTimestamp(config.billingPeriodStart);
        const end = asTimestamp(config.billingPeriodEnd);
        if (start || end) {
            snapshot.currentPeriod = {
                ...(start ? { start } : {}),
                ...(end ? { end } : {}) };
        }
    }
    if (Array.isArray(history)) {
        snapshot.history = (history as unknown[])
            .map(parseHistoryPeriod)
            .filter((entry): entry is XaiUsageHistoryPeriod => entry !== undefined);
    }
    if (Array.isArray(config.productUsage)) {
        const productUsage = (config.productUsage as unknown[])
            .map(parseProductUsage)
            .filter((entry): entry is XaiProductUsage => entry !== undefined);
        if (productUsage.length > 0)
            snapshot.productUsage = productUsage;
    }
    return snapshot;
}
function billingHeaders(token: string, userId: string): Record<string, string> {
    return {
        Authorization: `Bearer ${token}`,
        "x-userid": userId,
        ...buildProxyHeaders() };
}
export async function fetchUsage(token: string): Promise<XaiUsageSnapshot> {
    let userResponse: unknown;
    try {
        userResponse = await fetchUser(token);
    }
    catch (cause) {
        if (cause instanceof XaiOAuthError && cause.reloginRequired) {
            throw new XaiUsageError("xAI authentication failed. Re-login required.", "auth", true);
        }
        throw new XaiUsageError(`xAI usage lookup failed: ${cause instanceof Error ? cause.message : String(cause)}`, "transport");
    }
    const userId = parseUserId(userResponse as Record<string, unknown>);
    let response: Response;
    try {
        response = await safeFetch(`${CLI_PROXY_BASE_URL}/billing?format=credits`, {
            headers: billingHeaders(token, userId),
            signal: AbortSignal.timeout(USAGE_TIMEOUT_MS) });
    }
    catch (cause) {
        throw new XaiUsageError(`xAI billing lookup failed: ${cause instanceof Error ? cause.message : String(cause)}`, "transport");
    }
    if (response.status === 401 || response.status === 403) {
        throw new XaiUsageError("xAI authentication failed. Re-login required.", "auth", true);
    }
    if (!response.ok) {
        throw new XaiUsageError(`xAI billing lookup returned HTTP ${response.status}.`, "http");
    }
    let parsed: unknown;
    try {
        parsed = await readBoundedJson(response, USAGE_MAX_RESPONSE_BYTES);
    }
    catch (cause) {
        throw new XaiUsageError(`xAI usage response was unreadable or unparseable: ${cause instanceof Error ? cause.message : String(cause)}`, "invalid");
    }
    return parseUsageBody(parsed);
}
function formatCents(cents: number): string {
    return `$${(cents / 100).toFixed(2)}`;
}
function formatPercent(value: number): string {
    return `${Number(value.toFixed(1))}%`;
}
function capitalize(s: string): string {
    return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}
function effectivePercent(snapshot: XaiUsageSnapshot): number | undefined {
    if (snapshot.creditUsagePercent !== undefined)
        return snapshot.creditUsagePercent;
    if (snapshot.usedCents !== undefined
        && snapshot.monthlyLimitCents !== undefined
        && snapshot.monthlyLimitCents > 0) {
        return Math.min(100, (snapshot.usedCents / snapshot.monthlyLimitCents) * 100);
    }
    return undefined;
}
function periodLabel(type: string | undefined): string | undefined {
    if (!type)
        return undefined;
    const match = /^USAGE_PERIOD_TYPE_(.+)$/.exec(type);
    const stem = match ? match[1] : type;
    return stem.toLowerCase();
}
export function formatUsageBlock(snapshot: XaiUsageSnapshot): string {
    const lines = ["xAI usage (unofficial, revision-pinned):"];
    const percent = effectivePercent(snapshot);
    const period = periodLabel(snapshot.currentPeriod?.type);
    if (snapshot.subscriptionTier)
        lines.push(`Subscription: ${snapshot.subscriptionTier}`);
    const percentText = formatPercent(percent ?? 0);
    lines.push(period ? `${capitalize(period)} usage: ${percentText}` : `Included usage: ${percentText}`);
    if (snapshot.productUsage && snapshot.productUsage.length > 0) {
        for (const entry of snapshot.productUsage) {
            lines.push(`  ${entry.product}: ${formatPercent(entry.usagePercent)}`);
        }
    }
    if (snapshot.usedCents !== undefined || snapshot.monthlyLimitCents !== undefined) {
        const used = snapshot.usedCents !== undefined ? `${formatCents(snapshot.usedCents)} used` : "usage unavailable";
        const limit = snapshot.monthlyLimitCents !== undefined ? ` of ${formatCents(snapshot.monthlyLimitCents)}` : "";
        lines.push(`Included credits: ${used}${limit}`);
    }
    if (snapshot.currentPeriod?.start)
        lines.push(`Period start: ${snapshot.currentPeriod.start}`);
    if (snapshot.currentPeriod?.end)
        lines.push(`Reset: ${snapshot.currentPeriod.end}`);
    if (snapshot.onDemandUsedCents !== undefined || snapshot.onDemandCapCents !== undefined) {
        const used = snapshot.onDemandUsedCents !== undefined ? `${formatCents(snapshot.onDemandUsedCents)} used` : "usage unavailable";
        const cap = snapshot.onDemandCapCents !== undefined ? ` of ${formatCents(snapshot.onDemandCapCents)}` : "";
        lines.push(`On-demand credits: ${used}${cap}`);
    }
    if (snapshot.prepaidBalanceCents !== undefined) {
        lines.push(`Prepaid balance: ${formatCents(snapshot.prepaidBalanceCents)}`);
    }
    if (snapshot.onDemandEnabled !== undefined) {
        lines.push(`On-demand billing: ${snapshot.onDemandEnabled ? "enabled" : "disabled"}`);
    }
    if (snapshot.isUnifiedBillingUser !== undefined) {
        lines.push(`Usage pool: ${snapshot.isUnifiedBillingUser ? "unified" : "standard"}`);
    }
    if (snapshot.history.length > 0)
        lines.push(`Validated history periods: ${snapshot.history.length}`);
    return lines.join("\n");
}
