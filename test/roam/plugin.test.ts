import { expect, test } from "vitest";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";
import { applyDiscoveredModels, resolveModels } from "../../src/pi/models.js";
import { GROK_BASE_URL, GROK_PROVIDER, GrokKind, grokModel, grokModelInfo } from "../../src/contract.ts";
import { piGrokPlugin } from "../../src/plugin.ts";
import server from "../../src/server.ts";
import { grokProvider } from "../../src/worker.ts";
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
test("seeds the xAI provider thing and lists the fallback models before sign-in", async () => {
    const k = await kindServer({ name: piGrokPlugin.name, root: ROOT, server }, GrokKind, context);
    try {
        const id = await k.host.root(async (ctx) => {
            const one = await ctx.get(OneThing, { kind: GrokKind.name });
            return until(one.thing, (value) => value !== "", ctx);
        }, context);
        expect(id).not.toBe("");
        const ann = await k.person("Ann");
        await k.role(k.pi, id, { kind: "person", person: ann.person }, "viewer");
        await k.holding(ann, k.pi, id, async (ref) => {
            expect(ref.info.value).toMatchObject({
                providerType: GROK_PROVIDER,
                providerName: "xAI (SuperGrok Subscription)",
                method: "oauth",
                status: "signInAgain",
                catalog: { kind: "listed" } });
            expect(ref.modelsRefreshedAt.value).toEqual({ kind: "none" });
            const models = await ref.models.watch(context);
            expect(models.value.rows.map((row) => row.model)).toContain("grok-4.7");
            await models.stop();
        });
    }
    finally {
        await k.close();
    }
}, 30000);
test("model definitions keep proxy routing and cost tiers while model rows keep the summary cost", () => {
    const spec = applyDiscoveredModels(resolveModels()).find((entry) => entry.id === "grok-4.6");
    expect(spec).toBeDefined();
    if (spec === undefined)
        return;
    const info = grokModelInfo(spec);
    expect(info.cost).toEqual({ input: 2, output: 6, cacheRead: 0.5, cacheWrite: 0 });
    expect(info.cost).not.toHaveProperty("tiers");
    const model = grokModel("provider-id", spec);
    expect(model.provider).toBe("provider-id");
    expect(model.api).toBe("openai-responses");
    expect(model.baseUrl).toBe(GROK_BASE_URL);
    expect(model.cost.tiers?.length).toBe(1);
});
test("worker provider exposes the proxy models under the xai-oauth id", () => {
    const provider = grokProvider();
    expect(provider.id).toBe(GROK_PROVIDER);
    const models = provider.getModels();
    expect(models.map((model) => model.id)).toContain("grok-4.7");
    expect(models.every((model) => model.baseUrl === GROK_BASE_URL)).toBe(true);
});
