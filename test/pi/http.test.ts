import { describe, expect, it, afterEach, beforeEach, vi } from "vitest";
import { XaiErrorCode, XaiOAuthError, classifyHttpStatus, BoundedJsonError, assertBoundedJson, parseBoundedJson, type BoundedJsonOptions, RedirectError, ResponseSizeError, readBoundedJson, readBoundedText, safeFetch } from "../../src/pi/http.js";

{
describe("classifyHttpStatus", () => {
    it("classifies 401 as authentication rejected (fatal)", () => {
        const cls = classifyHttpStatus(401);
        expect(cls.code).toBe(XaiErrorCode.PROXY_REQUEST_FAILED);
        expect(cls.label).toBe("authentication rejected");
        expect(cls.fatal).toBe(true);
    });
    it("classifies 403 as authentication rejected (fatal)", () => {
        const cls = classifyHttpStatus(403);
        expect(cls.label).toBe("authentication rejected");
        expect(cls.fatal).toBe(true);
    });
    it("classifies 404 as endpoint unavailable (retryable)", () => {
        const cls = classifyHttpStatus(404);
        expect(cls.label).toBe("endpoint unavailable");
        expect(cls.fatal).toBe(false);
    });
    it("classifies 429 as rate limited (retryable)", () => {
        const cls = classifyHttpStatus(429);
        expect(cls.label).toBe("rate limited");
        expect(cls.fatal).toBe(false);
    });
    it.each([500, 502, 503, 599])("classifies %i as upstream error (retryable)", (status) => {
        const cls = classifyHttpStatus(status);
        expect(cls.label).toBe("upstream error");
        expect(cls.fatal).toBe(false);
    });
    it.each([400, 405, 409, 422])("falls back to HTTP N for unhandled 4xx (%i)", (status) => {
        const cls = classifyHttpStatus(status);
        expect(cls.label).toBe(`HTTP ${status}`);
        expect(cls.fatal).toBe(false);
    });
    it("falls back to HTTP N for statuses outside known bands", () => {
        expect(classifyHttpStatus(399).label).toBe("HTTP 399");
        expect(classifyHttpStatus(600).label).toBe("HTTP 600");
    });
    it("always returns PROXY_REQUEST_FAILED as the code", () => {
        for (const status of [200, 301, 400, 401, 404, 429, 500, 599, 777]) {
            expect(classifyHttpStatus(status).code).toBe(XaiErrorCode.PROXY_REQUEST_FAILED);
        }
    });
});
describe("XaiOAuthError", () => {
    it("carries the code and defaults reloginRequired to false", () => {
        const err = new XaiOAuthError("boom", XaiErrorCode.DISCOVERY_FAILED);
        expect(err.message).toBe("boom");
        expect(err.code).toBe(XaiErrorCode.DISCOVERY_FAILED);
        expect(err.reloginRequired).toBe(false);
        expect(err.name).toBe("XaiOAuthError");
    });
    it("carries reloginRequired when set", () => {
        const err = new XaiOAuthError("revoked", XaiErrorCode.REFRESH_FAILED, true);
        expect(err.reloginRequired).toBe(true);
    });
    it("narrows code to the XaiErrorCode literal union", () => {
        const err = new XaiOAuthError("x", XaiErrorCode.AUTH_MISSING);
        const code: XaiErrorCode = err.code;
        expect(code).toBe(XaiErrorCode.AUTH_MISSING);
    });
});
}

{
const DEFAULTS: Required<BoundedJsonOptions> = {
    maxDepth: 12,
    maxNodes: 2048,
    maxArrayItems: 64,
    maxObjectKeys: 64 };
describe("parseBoundedJson", () => {
    it("parses a small well-formed JSON value", () => {
        expect(parseBoundedJson('{"a":1,"b":[1,2,3]}')).toEqual({ a: 1, b: [1, 2, 3] });
    });
    it("parses primitives, not just objects", () => {
        expect(parseBoundedJson("42")).toBe(42);
        expect(parseBoundedJson('"hi"')).toBe("hi");
        expect(parseBoundedJson("null")).toBeNull();
    });
    it("throws BoundedJsonError on invalid JSON", () => {
        expect(() => parseBoundedJson("{not json")).toThrow(BoundedJsonError);
        expect(() => parseBoundedJson("")).toThrow(BoundedJsonError);
    });
    it("throws BoundedJsonError on a depth overflow", () => {
        let json = "1";
        for (let i = 0; i < 13; i++)
            json = `[${json}]`;
        expect(() => parseBoundedJson(json)).toThrow(BoundedJsonError);
    });
    it("accepts a structure exactly at maxDepth", () => {
        let json = "1";
        for (let i = 0; i < 12; i++)
            json = `[${json}]`;
        expect(() => parseBoundedJson(json)).not.toThrow();
    });
    it("throws BoundedJsonError on an array-items overflow", () => {
        const arr = Array.from({ length: DEFAULTS.maxArrayItems + 1 }, (_, i) => i);
        expect(() => parseBoundedJson(JSON.stringify(arr))).toThrow(BoundedJsonError);
    });
    it("accepts an array at exactly maxArrayItems", () => {
        const arr = Array.from({ length: DEFAULTS.maxArrayItems }, (_, i) => i);
        expect(() => parseBoundedJson(JSON.stringify(arr))).not.toThrow();
    });
    it("throws BoundedJsonError on an object-keys overflow", () => {
        const obj: Record<string, number> = {};
        for (let i = 0; i < DEFAULTS.maxObjectKeys + 1; i++)
            obj[`k${i}`] = i;
        expect(() => parseBoundedJson(JSON.stringify(obj))).toThrow(BoundedJsonError);
    });
    it("accepts an object at exactly maxObjectKeys", () => {
        const obj: Record<string, number> = {};
        for (let i = 0; i < DEFAULTS.maxObjectKeys; i++)
            obj[`k${i}`] = i;
        expect(() => parseBoundedJson(JSON.stringify(obj))).not.toThrow();
    });
    it("throws BoundedJsonError on a total-node overflow", () => {
        const opts = { maxArrayItems: 10000, maxObjectKeys: 10000, maxNodes: 50 };
        const arr = Array.from({ length: 51 }, (_, i) => i);
        expect(() => parseBoundedJson(JSON.stringify(arr), opts)).toThrow(BoundedJsonError);
    });
    it("respects caller-supplied options", () => {
        expect(() => parseBoundedJson("[1,2,3]", { maxArrayItems: 2 })).toThrow(BoundedJsonError);
        expect(() => parseBoundedJson('{"a":1,"b":2,"c":3}', { maxObjectKeys: 2 })).toThrow(BoundedJsonError);
    });
    it("does not mutate the caller's options object", () => {
        const opts: BoundedJsonOptions = { maxArrayItems: 5 };
        parseBoundedJson("[1,2]", opts);
        expect(opts).toEqual({ maxArrayItems: 5 });
    });
});
describe("assertBoundedJson", () => {
    it("passes silently for a value within bounds", () => {
        expect(() => assertBoundedJson({ a: [1, 2, 3] })).not.toThrow();
    });
    it("throws BoundedJsonError on a depth overflow", () => {
        let v: unknown = 1;
        for (let i = 0; i < DEFAULTS.maxDepth + 1; i++)
            v = { x: v };
        expect(() => assertBoundedJson(v)).toThrow(BoundedJsonError);
    });
    it("throws BoundedJsonError on a node-count overflow", () => {
        const opts = { maxArrayItems: 10000, maxObjectKeys: 10000 };
        const arr = Array.from({ length: DEFAULTS.maxNodes + 1 }, (_, i) => i);
        expect(() => assertBoundedJson(arr, opts)).toThrow(BoundedJsonError);
    });
    it("treats a primitive as in-bounds", () => {
        expect(() => assertBoundedJson("just a string")).not.toThrow();
        expect(() => assertBoundedJson(123)).not.toThrow();
        expect(() => assertBoundedJson(null)).not.toThrow();
    });
    it("rejects cycles by throwing (JSON.stringify-style)", () => {
        const cyclic: unknown[] = [];
        cyclic.push(cyclic);
        expect(() => assertBoundedJson(cyclic)).toThrow(BoundedJsonError);
    });
});
}

{
describe("safeFetch", () => {
    const originalFetch = globalThis.fetch;
    beforeEach(() => {
        vi.restoreAllMocks();
    });
    afterEach(() => {
        globalThis.fetch = originalFetch;
    });
    it("returns the response for a normal 2xx request", async () => {
        globalThis.fetch = vi.fn(async () => new Response("ok", { status: 200 })) as typeof fetch;
        const res = await safeFetch("https://auth.x.ai/oauth/token");
        expect(res.status).toBe(200);
    });
    it("returns the response for a 4xx error (the caller decides how to surface it)", async () => {
        globalThis.fetch = vi.fn(async () => new Response("bad", { status: 400 })) as typeof fetch;
        const res = await safeFetch("https://auth.x.ai/oauth/token");
        expect(res.status).toBe(400);
    });
    for (const status of [301, 302, 303, 307, 308]) {
        it(`throws RedirectError on a ${status} response`, async () => {
            globalThis.fetch = vi.fn(async () => new Response("", { status, headers: { Location: "https://evil.example/leak" } })) as typeof fetch;
            await expect(safeFetch("https://auth.x.ai/oauth/token")).rejects.toBeInstanceOf(RedirectError);
        });
    }
    it("includes the redirect target in the error message", async () => {
        globalThis.fetch = vi.fn(async () => new Response("", { status: 302, headers: { Location: "https://evil.example/leak" } })) as typeof fetch;
        try {
            await safeFetch("https://auth.x.ai/oauth/token");
            throw new Error("should have thrown");
        }
        catch (e) {
            expect(e).toBeInstanceOf(RedirectError);
            expect((e as RedirectError).message).toContain("https://evil.example/leak");
        }
    });
    it("still rejects when the response carries no Location header", async () => {
        globalThis.fetch = vi.fn(async () => new Response("", { status: 302 })) as typeof fetch;
        await expect(safeFetch("https://auth.x.ai/oauth/token")).rejects.toBeInstanceOf(RedirectError);
    });
    it("passes through fetch options (method, headers, body, signal)", async () => {
        const calls: unknown[] = [];
        globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
            calls.push({ input, init });
            return new Response("ok", { status: 200 });
        }) as typeof fetch;
        const controller = new AbortController();
        await safeFetch("https://auth.x.ai/oauth/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "code=AC&verifier=V",
            signal: controller.signal });
        expect(calls).toHaveLength(1);
        const init = (calls[0] as {
            init: RequestInit;
        }).init;
        expect(init.method).toBe("POST");
        expect(init.headers).toEqual({ "Content-Type": "application/x-www-form-urlencoded" });
        expect(init.body).toBe("code=AC&verifier=V");
        expect(init.redirect).toBe("manual");
    });
    it("forces redirect: manual even when the caller asks for follow", async () => {
        const calls: unknown[] = [];
        globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
            calls.push({ input, init });
            return new Response("ok", { status: 200 });
        }) as typeof fetch;
        await safeFetch("https://auth.x.ai/oauth/token", { redirect: "follow" });
        const init = (calls[0] as {
            init: RequestInit;
        }).init;
        expect(init.redirect).toBe("manual");
    });
    it("propagates a network failure (wraps nothing)", async () => {
        globalThis.fetch = vi.fn(async () => {
            throw new Error("network down");
        }) as typeof fetch;
        await expect(safeFetch("https://auth.x.ai/oauth/token")).rejects.toThrow("network down");
    });
});
describe("RedirectError", () => {
    it("carries the location string", () => {
        const err = new RedirectError("https://evil.example/leak");
        expect(err.location).toBe("https://evil.example/leak");
        expect(err.message).toContain("https://evil.example/leak");
    });
    it("is named RedirectError", () => {
        expect(new RedirectError("x").name).toBe("RedirectError");
    });
});
describe("readBoundedText", () => {
    it("returns the full body when it fits under the cap", async () => {
        const res = new Response("hello world", { status: 200 });
        await expect(readBoundedText(res, 1024)).resolves.toBe("hello world");
    });
    it("returns the body when its length equals the cap", async () => {
        const res = new Response("abc", { status: 200 });
        await expect(readBoundedText(res, 3)).resolves.toBe("abc");
    });
    it("throws ResponseSizeError when the body exceeds the cap", async () => {
        const res = new Response("hello world", { status: 200 });
        await expect(readBoundedText(res, 5)).rejects.toBeInstanceOf(ResponseSizeError);
    });
    it("exposes the configured maxBytes on the error", async () => {
        const res = new Response("x".repeat(100), { status: 200 });
        try {
            await readBoundedText(res, 16);
            throw new Error("should have thrown");
        }
        catch (e) {
            expect(e).toBeInstanceOf(ResponseSizeError);
            expect((e as ResponseSizeError).maxBytes).toBe(16);
        }
    });
    it("rejects a body that is not valid UTF-8", async () => {
        const res = new Response(new Uint8Array([0xff, 0xfe]), { status: 200 });
        await expect(readBoundedText(res, 1024)).rejects.toThrow();
    });
    it("streams a chunked body and caps as soon as the cap is crossed", async () => {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(encoder.encode("four"));
                controller.enqueue(encoder.encode("more"));
                controller.close();
            } });
        const res = new Response(stream, { status: 200 });
        await expect(readBoundedText(res, 6)).rejects.toBeInstanceOf(ResponseSizeError);
    });
    it("counts bytes, not characters, on the no-stream fallback path (multibyte)", async () => {
        const text = "\u00e9".repeat(10);
        const res = { text: async () => text } as unknown as Response;
        await expect(readBoundedText(res, 15)).rejects.toBeInstanceOf(ResponseSizeError);
        await expect(readBoundedText({ text: async () => text } as unknown as Response, 20)).resolves.toBe(text);
    });
});
describe("readBoundedJson", () => {
    const opts: BoundedJsonOptions = { maxDepth: 4, maxNodes: 64, maxArrayItems: 8, maxObjectKeys: 8 };
    it("parses a small JSON body that fits the byte and shape caps", async () => {
        const res = new Response(JSON.stringify({ a: 1, b: [2, 3] }), { status: 200 });
        await expect(readBoundedJson(res, 1024, opts)).resolves.toEqual({ a: 1, b: [2, 3] });
    });
    it("throws ResponseSizeError before parsing when the body is too large", async () => {
        const res = new Response("x".repeat(100), { status: 200 });
        await expect(readBoundedJson(res, 16, opts)).rejects.toBeInstanceOf(ResponseSizeError);
    });
    it("throws BoundedJsonError when the body parses but exceeds the shape caps", async () => {
        let deep: unknown = { v: 1 };
        for (let i = 0; i < 10; i++)
            deep = { nested: deep };
        const res = new Response(JSON.stringify(deep), { status: 200 });
        await expect(readBoundedJson(res, 1024, opts)).rejects.toBeInstanceOf(BoundedJsonError);
    });
    it("throws BoundedJsonError on invalid JSON", async () => {
        const res = new Response("{not json", { status: 200 });
        await expect(readBoundedJson(res, 1024, opts)).rejects.toBeInstanceOf(BoundedJsonError);
    });
});
}
