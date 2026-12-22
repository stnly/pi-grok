import { existsSync, readFileSync } from "fs";
import { extname, isAbsolute, resolve } from "path";
import { fileURLToPath } from "url";
import { supportsReasoningEffort } from "./models.js";
function textFromContent(content: unknown): string {
    if (typeof content === "string")
        return content;
    if (!Array.isArray(content))
        return "";
    return content
        .map((part) => {
        if (typeof part === "string")
            return part;
        if (!part || typeof part !== "object")
            return "";
        const item = part as Record<string, unknown>;
        const type = typeof item.type === "string" ? item.type : "";
        return ["text", "input_text", "output_text"].includes(type) && typeof item.text === "string" ? item.text : "";
    })
        .filter(Boolean)
        .join("\n");
}
function stripShellQuotes(value: string): string {
    const trimmed = value.trim();
    if (trimmed.length >= 2 &&
        ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
            (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
        return trimmed.slice(1, -1);
    }
    return trimmed;
}
function unescapeShellPath(value: string): string {
    return stripShellQuotes(value).replace(/\\([\\\s'"()&;@])/g, "$1");
}
function imageMimeTypeForPath(path: string): string {
    switch (extname(path).toLowerCase()) {
        case ".jpg":
        case ".jpeg":
            return "image/jpeg";
        case ".png":
            return "image/png";
        default:
            throw new Error("xAI image understanding supports local .jpg, .jpeg, and .png files only");
    }
}
function resolveLocalImagePath(value: string): string | undefined {
    const cleaned = unescapeShellPath(value);
    if (!cleaned)
        return undefined;
    if (cleaned.startsWith("file://")) {
        try {
            return fileURLToPath(cleaned);
        }
        catch {
            return undefined;
        }
    }
    const candidates = [cleaned];
    if (!isAbsolute(cleaned))
        candidates.push(resolve(process.cwd(), cleaned));
    return candidates.find((candidate) => existsSync(candidate));
}
function normalizeImageInput(value: unknown): string | undefined {
    if (typeof value !== "string" || !value.trim())
        return undefined;
    const cleaned = stripShellQuotes(value);
    if (/^https?:\/\//i.test(cleaned) || /^data:image\//i.test(cleaned)) {
        return cleaned;
    }
    const localPath = resolveLocalImagePath(cleaned);
    if (!localPath) {
        throw new Error(`Image file does not exist or is not a valid URL: ${cleaned}`);
    }
    const mimeType = imageMimeTypeForPath(localPath);
    let data: string;
    try {
        data = readFileSync(localPath).toString("base64");
    }
    catch (cause) {
        throw new Error(`Image file could not be read: ${localPath} (${cause instanceof Error ? cause.message : String(cause)})`);
    }
    return `data:${mimeType};base64,${data}`;
}
function isInputImagePart(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && (value as Record<string, unknown>).type === "input_image";
}
function normalizeImageParts(value: unknown): unknown {
    if (Array.isArray(value))
        return value.map(normalizeImageParts);
    if (!value || typeof value !== "object")
        return value;
    const obj = { ...(value as Record<string, unknown>) };
    if (obj.type === "image" && typeof obj.data === "string" && typeof obj.mimeType === "string") {
        return {
            type: "input_image",
            image_url: `data:${obj.mimeType};base64,${obj.data}`,
            detail: typeof obj.detail === "string" && obj.detail ? obj.detail : "auto" };
    }
    if (obj.type === "image_url") {
        const imageUrl = typeof obj.image_url === "object" && obj.image_url
            ? (obj.image_url as Record<string, unknown>).url
            : obj.image_url;
        const detail = typeof obj.image_url === "object" && obj.image_url
            ? (obj.image_url as Record<string, unknown>).detail
            : obj.detail;
        obj.type = "input_image";
        obj.image_url = imageUrl;
        if (typeof detail === "string" && detail)
            obj.detail = detail;
    }
    if (obj.type === "input_image") {
        const imageUrl = typeof obj.image_url === "object" && obj.image_url
            ? (obj.image_url as Record<string, unknown>).url
            : obj.image_url;
        const detail = typeof obj.image_url === "object" && obj.image_url
            ? (obj.image_url as Record<string, unknown>).detail
            : obj.detail;
        const normalized = normalizeImageInput(imageUrl);
        if (normalized)
            obj.image_url = normalized;
        if (typeof detail === "string" && detail)
            obj.detail = detail;
        if (typeof obj.detail !== "string" || !obj.detail)
            obj.detail = "auto";
    }
    if (Array.isArray(obj.content))
        obj.content = normalizeImageParts(obj.content);
    if (Array.isArray(obj.output))
        obj.output = normalizeImageParts(obj.output);
    return obj;
}
function rewriteFunctionCallOutput(input: Record<string, unknown>[]): Record<string, unknown>[] {
    const rewritten: Record<string, unknown>[] = [];
    for (const item of input) {
        if (!item ||
            typeof item !== "object" ||
            item.type !== "function_call_output" ||
            !Array.isArray(item.output)) {
            rewritten.push(item);
            continue;
        }
        const outputParts = item.output as unknown[];
        const imageParts = outputParts.filter(isInputImagePart);
        const textParts = outputParts.filter((p) => !isInputImagePart(p));
        const textChunks: string[] = [];
        for (const part of textParts) {
            if (typeof part === "string") {
                textChunks.push(part);
            }
            else if (part && typeof part === "object") {
                const p = part as Record<string, unknown>;
                if (typeof p.text === "string")
                    textChunks.push(p.text);
            }
        }
        const imageCount = imageParts.length;
        const outputText = textChunks.join("\n") || "(tool returned no text output)";
        rewritten.push({ ...item, output: outputText });
        if (imageCount > 0) {
            const callId = item.call_id ? ` (${String(item.call_id)})` : "";
            const label = `The previous tool result${callId} included ${imageCount} image${imageCount === 1 ? "" : "s"}. Use the attached image${imageCount === 1 ? "" : "s"} as the visual output from that tool.`;
            rewritten.push({
                role: "user",
                content: [{ type: "input_text", text: label }, ...imageParts] });
        }
    }
    return rewritten;
}
function stripSlashEnumsFromTools(tools: unknown[]): void {
    const walk = (node: unknown): void => {
        if (!node || typeof node !== "object")
            return;
        if (Array.isArray(node)) {
            for (const item of node)
                walk(item);
            return;
        }
        const rec = node as Record<string, unknown>;
        const en = rec.enum;
        if (Array.isArray(en) && en.some((v) => typeof v === "string" && v.includes("/"))) {
            delete rec.enum;
        }
        for (const v of Object.values(rec))
            walk(v);
    };
    for (const tool of tools)
        walk(tool);
}
function sanitizedTools(tools: unknown[]): unknown[] | undefined {
    if (tools.length === 0)
        return undefined;
    let copy: unknown[];
    try {
        copy = structuredClone(tools) as unknown[];
    }
    catch {
        return tools;
    }
    stripSlashEnumsFromTools(copy);
    return copy;
}
export function sanitizePayload(params: Record<string, unknown>, modelId: string, sessionId?: string, reasoning = false): Record<string, unknown> {
    const next: Record<string, unknown> = { ...params };
    if (Array.isArray(next.input)) {
        let input = (next.input as unknown[])
            .map((item: unknown) => {
            if (!item || typeof item !== "object")
                return item;
            const obj = item as Record<string, unknown>;
            if (obj.type === "reasoning")
                return null;
            if (typeof obj.content === "string" && obj.content.length === 0)
                return null;
            return obj;
        })
            .filter(Boolean) as Record<string, unknown>[];
        const instructionParts: string[] = [];
        let leadingInstructions = 0;
        while (leadingInstructions < input.length) {
            const first = input[leadingInstructions];
            if (!first || typeof first !== "object")
                break;
            const role = (first as Record<string, unknown>).role;
            if (role !== "developer" && role !== "system")
                break;
            const text = textFromContent((first as Record<string, unknown>).content).trim();
            if (text)
                instructionParts.push(text);
            leadingInstructions += 1;
        }
        if (leadingInstructions > 0)
            input = input.slice(leadingInstructions);
        if (instructionParts.length > 0) {
            const existing = typeof next.instructions === "string" && next.instructions ? next.instructions : "";
            const merged = [existing, ...instructionParts].filter((part) => part.length > 0).join("\n\n");
            next.instructions = merged;
        }
        input = normalizeImageParts(input) as Record<string, unknown>[];
        input = rewriteFunctionCallOutput(input);
        next.input = input;
    }
    if (next.response_format && !next.text) {
        next.text = { format: next.response_format };
        delete next.response_format;
    }
    if (supportsReasoningEffort(modelId)) {
        const reasoning = next.reasoning as Record<string, unknown> | undefined;
        if (reasoning && reasoning.summary !== undefined) {
            const { summary: _stripped, ...rest } = reasoning;
            next.reasoning = rest;
        }
    }
    else {
        delete next.reasoning;
    }
    if (reasoning) {
        const want = "reasoning.encrypted_content";
        const inc = next.include;
        if (!Array.isArray(inc)) {
            next.include = [want];
        }
        else if (!inc.includes(want)) {
            next.include = [...inc, want];
        }
    }
    delete next.prompt_cache_retention;
    delete next.seed;
    delete next.parallel_tool_calls;
    delete next.service_tier;
    if (Array.isArray(next.tools)) {
        const tools = sanitizedTools(next.tools);
        if (tools)
            next.tools = tools;
        else
            delete next.tools;
    }
    if (typeof next.temperature === "number") {
        next.temperature = Math.max(0, Math.min(2, next.temperature));
    }
    if (typeof next.top_p === "number") {
        next.top_p = Math.max(0, Math.min(1, next.top_p));
    }
    if (sessionId && !next.prompt_cache_key) {
        next.prompt_cache_key = sessionId;
    }
    return next;
}
