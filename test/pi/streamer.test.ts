import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadStreamOpenAIResponses, locatePiAi, streamerTarget, type SpecifierResolver, type StreamerImporter } from "../../src/pi/streamer.js";
const stream = vi.fn();
function importerFor(modules: Record<string, Record<string, unknown>>): StreamerImporter {
    return async (specifier: string) => {
        const mod = modules[specifier];
        if (!mod)
            throw new Error(`Cannot find module '${specifier}'`);
        return mod;
    };
}
function piAiInstall(version: string, entryName: string): {
    entry: string;
    cleanup: () => void;
} {
    const root = mkdtempSync(join(tmpdir(), "pi-grok-piai-"));
    mkdirSync(join(root, "dist"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
    writeFileSync(join(root, "dist", entryName), "");
    return {
        entry: pathToFileURL(join(root, "dist", entryName)).href,
        cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
function sdkAlias(entryName = "pi-ai-extension-view.js"): {
    entry: string;
    cleanup: () => void;
} {
    const root = mkdtempSync(join(tmpdir(), "pi-grok-sdk-"));
    const directory = join(root, "dist", "core", "extensions");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, entryName), "");
    return {
        entry: pathToFileURL(join(directory, entryName)).href,
        cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
describe("locatePiAi", () => {
    const cleanups: Array<() => void> = [];
    afterEach(() => {
        for (const cleanup of cleanups.splice(0))
            cleanup();
    });
    it("reads the version from the manifest beside the resolved entry", () => {
        const install = piAiInstall("0.79.10", "index.js");
        cleanups.push(install.cleanup);
        expect(locatePiAi(() => install.entry)).toEqual({ entry: expect.stringMatching(/index\.js$/), version: [0, 79] });
    });
    it("returns undefined when the package cannot be resolved", () => {
        expect(locatePiAi(() => {
            throw new Error("ERR_MODULE_NOT_FOUND");
        })).toBeUndefined();
    });
    it("treats a missing version segment as zero", () => {
        const install = piAiInstall("1", "index.js");
        cleanups.push(install.cleanup);
        expect(locatePiAi(() => install.entry)?.version).toEqual([1, 0]);
    });
    it.each(["compat.js", "pi-ai-extension-view.js"])("recognizes %s without reading an adjacent manifest", (name) => {
        const install = sdkAlias(name);
        cleanups.push(install.cleanup);
        expect(locatePiAi(() => install.entry)).toEqual({ entry: expect.any(String) });
    });
    it("does not disguise a missing real-package manifest as a compat alias", () => {
        const install = sdkAlias("index.js");
        cleanups.push(install.cleanup);
        expect(() => locatePiAi(() => install.entry)).toThrow(/ENOENT/);
    });
});
describe("streamerTarget", () => {
    const entry = (name: string) => `/opt/pi/node_modules/@earendil-works/pi-ai/dist/${name}`;
    it("uses the compat entry on pi 1.0, under the legacy name", () => {
        expect(streamerTarget({ entry: entry("compat.js"), version: [1, 0] })).toEqual({
            specifier: "@earendil-works/pi-ai",
            exportName: "streamSimpleOpenAIResponses" });
    });
    it("treats a Windows compat path as the pi 1.0 entry", () => {
        const entry = win32.join("C:\\pi", "node_modules", "@earendil-works", "pi-ai", "dist", "compat.js");
        expect(streamerTarget({ entry, version: [1, 2] })).toEqual({
            specifier: "@earendil-works/pi-ai",
            exportName: "streamSimpleOpenAIResponses" });
    });
    it("recognizes a deep Windows SDK alias without inventing a package version", () => {
        const entry = win32.join("C:\\pi", "dist", "core", "extensions", "pi-ai-extension-view.js");
        expect(streamerTarget({ entry })).toEqual({
            specifier: "@earendil-works/pi-ai",
            exportName: "streamSimpleOpenAIResponses" });
    });
    it("uses the legacy subpath below pi-ai 0.80", () => {
        expect(streamerTarget({ entry: entry("index.js"), version: [0, 74] })).toEqual({
            specifier: "@earendil-works/pi-ai/openai-responses",
            exportName: "streamSimpleOpenAIResponses" });
    });
    it("uses the api subpath from pi-ai 0.80 up", () => {
        expect(streamerTarget({ entry: entry("index.js"), version: [0, 80] })).toEqual({
            specifier: "@earendil-works/pi-ai/api/openai-responses",
            exportName: "streamSimple" });
        expect(streamerTarget({ entry: entry("index.js"), version: [0, 99] }).specifier).toBe("@earendil-works/pi-ai/api/openai-responses");
    });
});
describe("loadStreamOpenAIResponses", () => {
    it("imports the legacy subpath for a pi-ai below 0.80", async () => {
        const install = piAiInstall("0.74.0", "index.js");
        const seen: string[] = [];
        const importModule: StreamerImporter = async (specifier) => {
            seen.push(specifier);
            return { streamSimpleOpenAIResponses: stream };
        };
        await expect(loadStreamOpenAIResponses(importModule, () => install.entry)).resolves.toBe(stream);
        expect(seen).toEqual(["@earendil-works/pi-ai/openai-responses"]);
        install.cleanup();
    });
    it("imports the api subpath for a pi-ai at or above 0.80", async () => {
        const install = piAiInstall("0.99.2", "index.js");
        const seen: string[] = [];
        const importModule: StreamerImporter = async (specifier) => {
            seen.push(specifier);
            return { streamSimple: stream };
        };
        await expect(loadStreamOpenAIResponses(importModule, () => install.entry)).resolves.toBe(stream);
        expect(seen).toEqual(["@earendil-works/pi-ai/api/openai-responses"]);
        install.cleanup();
    });
    it("prefers the legacy name when the version-selected module exports both", async () => {
        const install = piAiInstall("0.79.0", "index.js");
        const wrapper = vi.fn();
        const importModule = importerFor({
            "@earendil-works/pi-ai/openai-responses": {
                streamSimple: wrapper,
                streamSimpleOpenAIResponses: stream } });
        await expect(loadStreamOpenAIResponses(importModule, () => install.entry)).resolves.toBe(stream);
        install.cleanup();
    });
    it("takes the compat entry directly on pi 1.0", async () => {
        const install = piAiInstall("1.0.0", "compat.js");
        const seen: string[] = [];
        const importModule: StreamerImporter = async (specifier) => {
            seen.push(specifier);
            return { streamSimpleOpenAIResponses: stream, streamSimple: vi.fn() };
        };
        await expect(loadStreamOpenAIResponses(importModule, () => install.entry)).resolves.toBe(stream);
        expect(seen).toEqual(["@earendil-works/pi-ai"]);
        install.cleanup();
    });
    it("loads the SDK host alias without a manifest or probing package subpaths", async () => {
        const install = sdkAlias();
        try {
            const resolve = vi.fn((specifier: string) => {
                if (specifier !== "@earendil-works/pi-ai")
                    throw new Error("unreachable subpath");
                return install.entry;
            });
            const importModule = vi.fn(importerFor({
                "@earendil-works/pi-ai": { streamSimpleOpenAIResponses: stream, streamSimple: vi.fn() } }));
            await expect(loadStreamOpenAIResponses(importModule, resolve)).resolves.toBe(stream);
            expect(resolve.mock.calls).toEqual([["@earendil-works/pi-ai"]]);
            expect(importModule.mock.calls).toEqual([["@earendil-works/pi-ai"]]);
        }
        finally {
            install.cleanup();
        }
    });
    it("fails closed when the SDK alias exports only the dispatching wrapper", async () => {
        const install = sdkAlias();
        try {
            const importModule = importerFor({ "@earendil-works/pi-ai": { streamSimple: stream } });
            await expect(loadStreamOpenAIResponses(importModule, () => install.entry)).rejects.toThrow(/host compat.*did not export streamSimpleOpenAIResponses/);
        }
        finally {
            install.cleanup();
        }
    });
    it("preserves an SDK alias import failure instead of trying a different layout", async () => {
        const install = sdkAlias();
        try {
            const cause = new Error("host module initialization failed");
            const importModule = vi.fn(async () => { throw cause; });
            await expect(loadStreamOpenAIResponses(importModule, () => install.entry)).rejects.toMatchObject({ cause });
            expect(importModule.mock.calls).toEqual([["@earendil-works/pi-ai"]]);
        }
        finally {
            install.cleanup();
        }
    });
    it("falls back to the package root when the subpath cannot resolve", async () => {
        const install = piAiInstall("0.74.0", "index.js");
        const seen: string[] = [];
        const resolve: SpecifierResolver = (specifier) => {
            if (specifier === "@earendil-works/pi-ai/openai-responses") {
                throw new Error(`Cannot find module '${specifier}'`);
            }
            return install.entry;
        };
        const importModule: StreamerImporter = async (specifier) => {
            seen.push(specifier);
            return { streamSimpleOpenAIResponses: stream };
        };
        await expect(loadStreamOpenAIResponses(importModule, resolve)).resolves.toBe(stream);
        expect(seen).toEqual(["@earendil-works/pi-ai"]);
        install.cleanup();
    });
    it("falls back under the legacy name when the api subpath cannot resolve", async () => {
        const install = piAiInstall("0.85.0", "index.js");
        const resolve: SpecifierResolver = (specifier) => {
            if (specifier === "@earendil-works/pi-ai/api/openai-responses") {
                throw new Error(`Cannot find module '${specifier}'`);
            }
            return install.entry;
        };
        const importModule = importerFor({
            "@earendil-works/pi-ai": { streamSimpleOpenAIResponses: stream, streamSimple: vi.fn() } });
        await expect(loadStreamOpenAIResponses(importModule, resolve)).resolves.toBe(stream);
        install.cleanup();
    });
    it("does not probe the root for a target that already uses it", async () => {
        const install = piAiInstall("1.0.0", "compat.js");
        const probed: string[] = [];
        const resolve: SpecifierResolver = (specifier) => {
            probed.push(specifier);
            return install.entry;
        };
        const importModule: StreamerImporter = async () => {
            throw new Error("Cannot find module");
        };
        await expect(loadStreamOpenAIResponses(importModule, resolve)).rejects.toThrow(/did not export/);
        expect(probed).toEqual(["@earendil-works/pi-ai"]);
        install.cleanup();
    });
    it("rejects the dispatching wrapper the compat entry also exports", async () => {
        const install = piAiInstall("1.0.0", "compat.js");
        const importModule = importerFor({
            "@earendil-works/pi-ai": { streamSimple: stream } });
        await expect(loadStreamOpenAIResponses(importModule, () => install.entry)).rejects.toThrow(/did not export streamSimpleOpenAIResponses/);
        install.cleanup();
    });
    it("ignores a non-function export of the right name", async () => {
        const install = piAiInstall("0.85.0", "index.js");
        const importModule = importerFor({
            "@earendil-works/pi-ai/api/openai-responses": { streamSimple: "not a function" } });
        await expect(loadStreamOpenAIResponses(importModule, () => install.entry)).rejects.toThrow(/did not export streamSimple/);
        install.cleanup();
    });
    it("loads from the virtual root of a bundled host when nothing resolves", async () => {
        const seen: string[] = [];
        const resolve: SpecifierResolver = () => {
            throw new Error("Cannot find module '@earendil-works/pi-ai'");
        };
        const importModule: StreamerImporter = async (specifier) => {
            seen.push(specifier);
            return { streamSimpleOpenAIResponses: stream };
        };
        await expect(loadStreamOpenAIResponses(importModule, resolve)).resolves.toBe(stream);
        expect(seen).toEqual(["@earendil-works/pi-ai"]);
    });
    it("rejects when nothing resolves and the root import fails too", async () => {
        const resolve: SpecifierResolver = () => {
            throw new Error("Cannot find module '@earendil-works/pi-ai'");
        };
        const importModule = importerFor({});
        await expect(loadStreamOpenAIResponses(importModule, resolve)).rejects.toThrow(/could not be resolved/);
    });
    it("names the version and the specifier when nothing resolves", async () => {
        const install = piAiInstall("0.74.0", "index.js");
        const importModule = importerFor({});
        await expect(loadStreamOpenAIResponses(importModule, () => install.entry)).rejects.toThrow(/pi-ai 0.74.*streamSimpleOpenAIResponses.*@earendil-works\/pi-ai\/openai-responses/);
        install.cleanup();
    });
});
