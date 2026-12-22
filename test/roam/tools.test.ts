import { afterEach, describe, expect, it, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import type { DirectTool, InterfaceHeld } from "@earendil-works/pi-roam/v1/worker/harness";
import { grokSearchTools } from "../../src/tools.ts";

const X_OK = {
  output: [{ type: "message", content: [{ type: "output_text", text: "post about cats" }] }],
  citations: [{ url: "https://x.com/1", title: "Cats" }],
};

const WEB_OK = {
  output: [
    { type: "web_search_call", status: "completed", action: { type: "search", query: "latest Node.js", sources: [{ type: "url", url: "https://nodejs.org/en/about" }] } },
    {
      type: "message",
      role: "assistant",
      status: "completed",
      content: [
        {
          type: "output_text",
          text: "The latest stable Node.js is v26.",
          annotations: [{ type: "url_citation", url: "https://nodejs.org/en/download", start_index: 0, end_index: 1, title: "Node.js" }],
        },
      ],
    },
  ],
};

function held(overrides: { authorize?: unknown; granted?: string[] } = {}): InterfaceHeld<typeof ModelProvider> {
  const authorize = "authorize" in overrides
    ? overrides.authorize
    : async () => ({ auth: { apiKey: "tok", baseUrl: "https://p/v1" } });
  return {
    thing: "provider-1",
    workspace: "workspace-1",
    depth: 0,
    kind: "pi-grok.provider",
    implements: "pi.providers.model-provider",
    granted: new Set(overrides.granted ?? ["use"]),
    ref: { authorize },
  } as unknown as InterfaceHeld<typeof ModelProvider>;
}

function toolNamed(tools: DirectTool[], name: string): DirectTool {
  const tool = tools.find((item) => item.name === name);
  expect(tool).toBeDefined();
  return tool as DirectTool;
}

async function execute(tool: DirectTool, args: object) {
  return tool.execute(args, {} as never, context);
}

function outputText(result: { output?: Array<{ type: string; text?: string }> }): string {
  const block = result.output?.[0];
  expect(block).toBeDefined();
  expect(block?.type).toBe("text");
  return block?.text ?? "";
}

function mockFetchOk(body: unknown) {
  return vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  })));
}

function mockFetchStatus(status: number, body = "") {
  return vi.fn().mockResolvedValue(new Response(body, { status }) as unknown as Response);
}

describe("grokSearchTools", () => {
  const realFetch = globalThis.fetch;
  const originalXSearch = process.env.PI_XAI_X_SEARCH;
  const originalWebSearch = process.env.PI_XAI_X_WEB_SEARCH;
  afterEach(() => {
    globalThis.fetch = realFetch;
    process.env.PI_XAI_X_SEARCH = originalXSearch;
    process.env.PI_XAI_X_WEB_SEARCH = originalWebSearch;
    vi.restoreAllMocks();
  });

  it("offers x_search and x_web_search by default", () => {
    const tools = grokSearchTools(held());
    expect(tools.map((tool) => tool.name)).toEqual(["x_search", "x_web_search"]);
    expect(tools.every((tool) => tool.direct === true)).toBe(true);
  });

  it("honors the disable flags", () => {
    process.env.PI_XAI_X_SEARCH = "false";
    process.env.PI_XAI_X_WEB_SEARCH = "false";
    expect(grokSearchTools(held())).toEqual([]);
  });

  it("authorizes x_search through the held provider and formats citations", async () => {
    const authorize = vi.fn().mockResolvedValue({ auth: { apiKey: "tok", baseUrl: "https://p/v1" } });
    const fetchMock = mockFetchOk(X_OK);
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const tool = toolNamed(grokSearchTools(held({ authorize })), "x_search");
    const result = await execute(tool, { query: "cats" });
    expect(authorize).toHaveBeenCalledWith({}, context);
    expect(result.isError).toBeUndefined();
    expect(outputText(result)).toBe("post about cats\n\nSources:\n- Cats https://x.com/1\n");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://p/v1/responses");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("returns an error result when the provider no longer gives authorize", async () => {
    const fetchMock = mockFetchOk(X_OK);
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const tool = toolNamed(grokSearchTools(held({ authorize: undefined, granted: [] })), "x_search");
    const result = await execute(tool, { query: "cats" });
    expect(result.isError).toBe(true);
    expect(outputText(result)).toContain("not given with Use");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("runs x_web_search with domain filters and location", async () => {
    const fetchMock = mockFetchOk(WEB_OK);
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    const tool = toolNamed(grokSearchTools(held()), "x_web_search");
    const result = await execute(tool, {
      query: "latest Node.js",
      allowed_domains: ["https://nodejs.org/docs"],
      country: "US",
    });
    expect(result.isError).toBeUndefined();
    expect(outputText(result)).toContain("The latest stable Node.js is v26.");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { tools: unknown[] };
    expect(body.tools).toEqual([
      {
        type: "web_search",
        filters: { allowed_domains: ["nodejs.org"] },
        user_location: { type: "approximate", country: "US" },
      },
    ]);
  });

  it("maps a 401 to a Pi Roam sign-in hint", async () => {
    globalThis.fetch = mockFetchStatus(401, "unauthorized") as unknown as typeof globalThis.fetch;
    const tool = toolNamed(grokSearchTools(held()), "x_web_search");
    const result = await execute(tool, { query: "q" });
    expect(result.isError).toBe(true);
    expect(outputText(result)).toBe("xAI authentication failed. Sign in to xAI again in the provider settings.");
  });
});
