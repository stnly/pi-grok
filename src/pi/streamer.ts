import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { AssistantMessageEventStream, Context, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
export type StreamOpenAIResponses = (model: Model<"openai-responses">, context: Context, options?: SimpleStreamOptions) => AssistantMessageEventStream;
export interface StreamerModule {
    streamSimpleOpenAIResponses?: unknown;
    streamSimple?: unknown;
}
export type StreamerImporter = (specifier: string) => Promise<StreamerModule>;
const importModule: StreamerImporter = (specifier) => import(specifier);
export type SpecifierResolver = (specifier: string) => string;
const defaultResolve: SpecifierResolver = (specifier) => import.meta.resolve(specifier, pathToFileURL(import.meta.filename).href);
const ROOT_SPECIFIER = "@earendil-works/pi-ai";
function resolvable(resolve: SpecifierResolver, specifier: string): boolean {
    try {
        resolve(specifier);
        return true;
    }
    catch {
        return false;
    }
}
export interface StreamerTarget {
    specifier: string;
    exportName: keyof StreamerModule;
}
export interface PiAiLocation {
    entry: string;
    version?: [
        number,
        number
    ];
}
function isCompatEntry(entry: string): boolean {
    return /(^|[\/\\])(?:compat|pi-ai-extension-view)\.js$/.test(entry);
}
export function locatePiAi(resolve: SpecifierResolver = defaultResolve): PiAiLocation | undefined {
    let entry: string;
    try {
        entry = fileURLToPath(resolve(ROOT_SPECIFIER));
    }
    catch {
        return undefined;
    }
    if (isCompatEntry(entry))
        return { entry };
    const { version } = JSON.parse(readFileSync(join(dirname(entry), "..", "package.json"), "utf8")) as {
        version: string;
    };
    const [major = 0, minor = 0] = version.split(".").map(Number);
    return { entry, version: [major, minor] };
}
export function streamerTarget(located: PiAiLocation): StreamerTarget {
    if (isCompatEntry(located.entry)) {
        return { specifier: ROOT_SPECIFIER, exportName: "streamSimpleOpenAIResponses" };
    }
    if (!located.version)
        throw new Error("pi-grok: a non-compat pi-ai entry requires a package version.");
    const [major, minor] = located.version;
    return major > 0 || minor >= 80
        ? { specifier: "@earendil-works/pi-ai/api/openai-responses", exportName: "streamSimple" }
        : { specifier: "@earendil-works/pi-ai/openai-responses", exportName: "streamSimpleOpenAIResponses" };
}
export async function loadStreamOpenAIResponses(importModuleFn: StreamerImporter = importModule, resolve: SpecifierResolver = defaultResolve): Promise<StreamOpenAIResponses> {
    const located = locatePiAi(resolve);
    if (!located) {
        const mod = await importModuleFn(ROOT_SPECIFIER).then((root) => root, () => undefined);
        const stream = mod?.streamSimpleOpenAIResponses;
        if (typeof stream === "function")
            return stream as StreamOpenAIResponses;
        throw new Error("pi-grok: the installed pi-ai could not be resolved.");
    }
    let target = streamerTarget(located);
    if (target.specifier !== ROOT_SPECIFIER && !resolvable(resolve, target.specifier)) {
        target = { specifier: ROOT_SPECIFIER, exportName: "streamSimpleOpenAIResponses" };
    }
    const missing = () => new Error(`pi-grok: pi-ai ${located.version?.join(".") ?? "host compat"} did not export ${target.exportName} from ${target.specifier}.`);
    let mod: StreamerModule;
    try {
        mod = await importModuleFn(target.specifier);
    }
    catch (cause) {
        throw new Error(missing().message, { cause });
    }
    const stream = mod[target.exportName];
    if (typeof stream !== "function")
        throw missing();
    return stream as StreamOpenAIResponses;
}
