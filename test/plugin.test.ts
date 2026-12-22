import { expect, test } from "vitest";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";
import { GROK_PROVIDER, GrokKind } from "../src/contract.ts";
import { piGrokPlugin } from "../src/plugin.ts";
import server from "../src/server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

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
				catalog: { kind: "listed" },
			});
			const models = await ref.models.watch(context);
			expect(models.value.rows.map((row) => row.model)).toContain("grok-4.7");
			await models.stop();
		});
	} finally {
		await k.close();
	}
}, 30000);
