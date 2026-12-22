import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import type { LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
describe("extension load without a local pi-ai", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-grok-load-"));
    const installed = process.env.PI_GROK_LOAD_TEST_PI
        ?? dirname(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))));
    const { loadExtensions } = createRequire(import.meta.url)(join(installed, "dist/core/extensions/loader.js")) as {
        loadExtensions: (paths: string[], cwd: string) => Promise<LoadExtensionsResult>;
    };
    afterAll(() => {
        rmSync(dir, { recursive: true, force: true });
    });
    it("loads through the host loader when no pi-ai sits beside the source", { timeout: 120000 }, async () => {
        cpSync(new URL("../../", import.meta.url), dir, {
            recursive: true,
            filter: (path) => !path.includes("node_modules") });
        const { extensions, errors } = await loadExtensions([join(dir, "src/pi/index.ts")], dir);
        expect(errors).toEqual([]);
        expect(extensions).toHaveLength(1);
    });
});
