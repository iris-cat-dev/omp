import { z } from "zod";
import type { VisualFeedbackService } from "../../visual-feedback-service.js";
import type { BrowserRelayService } from "./browser-relay.js";
import type { PaseoToolCatalog, PaseoToolDefinition, PaseoToolResult } from "./types.js";

const TargetFields = {
  origin: z.string().min(1).describe("Exact HTTP(S) origin, without a trailing slash."),
  pathPrefix: z
    .string()
    .min(1)
    .describe("Pathname prefix starting with /. Matched at a path boundary."),
  title: z.string().optional().describe("Exact tab title, if needed to disambiguate."),
};

export function createAntigravityBrowserTools({
  agentId,
  browser,
  visualFeedback,
}: {
  agentId: string;
  browser: BrowserRelayService;
  visualFeedback: VisualFeedbackService;
}): PaseoToolCatalog {
  const tools = new Map<string, PaseoToolDefinition>();
  function register<T extends z.ZodType>(
    name: string,
    description: string,
    inputSchema: T,
    run: (input: z.output<T>, signal?: AbortSignal) => Promise<Record<string, unknown>>,
  ): void {
    tools.set(name, {
      name,
      description,
      inputSchema,
      async handler(input, { signal }): Promise<PaseoToolResult> {
        return {
          content: [],
          structuredContent: await run(inputSchema.parse(input ?? {}), signal),
        };
      },
    });
  }

  register(
    "browser_list_tabs",
    "List attachable HTTP(S) tabs in the existing Chrome profile connected to OMP Browser Relay. Returns origin and pathname, title, and active state. Never opens a tab.",
    z.object({}).strict(),
    async (_, signal) => ({ tabs: await browser.listTabs({ signal }) }),
  );
  register(
    "browser_read_tab",
    "Read bounded page text and metadata from one existing Chrome tab. Use browser_list_tabs first to choose the origin and pathname. Refuses ambiguous or changed tabs; does not run caller-supplied JavaScript.",
    z.object(TargetFields).strict(),
    (target, signal) => browser.readTab({ target, signal }),
  );
  register(
    "browser_run_script",
    "Ask the user to approve the exact JavaScript and target tab, then execute once in its isolated world. No approval is inherited from CLI Auto approval. Use browser_read_tab when page text suffices.",
    z
      .object({
        ...TargetFields,
        script: z
          .string()
          .min(1)
          .max(12_000)
          .describe("Async JavaScript function body; use return to produce a JSON value."),
      })
      .strict(),
    async ({ script, ...target }, signal) => ({
      result: await browser.runScript({
        target,
        script,
        signal,
        approve: async ({ tab, script: approvedSource }, approvalSignal) => {
          const response = await visualFeedback.request(
            {
              agentId,
              title: "Approve Chrome tab script",
              instructions: "Review the exact tab and JavaScript before allowing it to run once.",
              text: approvedSource,
              browserScript: { url: tab.url, tabTitle: tab.title },
            },
            { signal: approvalSignal },
          );
          return response.status === "approved";
        },
      }),
    }),
  );

  return {
    tools,
    getTool: (name) => tools.get(name),
    async executeTool(name, input, context = {}) {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Unknown Browser Relay tool: ${name}`);
      return tool.handler(input, context);
    },
  };
}
