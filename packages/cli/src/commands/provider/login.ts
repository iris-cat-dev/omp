import { stripVTControlCharacters } from "node:util";
import { isCancel, password } from "@clack/prompts";
import { DaemonRpcError, type DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { Command } from "commander";
import type { CommandError, CommandOptions, OutputSchema, SingleResult } from "../../output/index.js";
import { connectToDaemon } from "../../utils/client.js";

interface LoginResult {
  provider: string;
  status: "signed-in";
}

const loginSchema: OutputSchema<LoginResult> = {
  idField: "provider",
  columns: [
    { header: "PROVIDER", field: "provider" },
    { header: "STATUS", field: "status" },
  ],
};

const loginCancelled = { code: "LOGIN_CANCELLED", message: "Login cancelled" } satisfies CommandError;

async function finishLogin(client: DaemonClient, flowId: string, signal: AbortSignal): Promise<void> {
  try {
    await client.finishOmpProviderLogin(flowId);
    return;
  } catch (error) {
    if (!(error instanceof DaemonRpcError) || error.code !== "omp_provider_login_input_required") {
      throw error;
    }
  }
  if (signal.aborted) throw loginCancelled;
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw {
      code: "INTERACTIVE_INPUT_REQUIRED",
      message:
        "This login requires pasting an authorization code or redirect URL in a terminal. For Codex, try openai-codex-device instead.",
    } satisfies CommandError;
  }
  const value = await password({
    message: "If the browser doesn't complete login, paste the authorization code or redirect URL",
    output: process.stderr,
    signal,
    validate: (input) => (input?.trim() ? undefined : "Enter the authorization code or redirect URL"),
  });
  if (isCancel(value) || signal.aborted) throw loginCancelled;
  await client.finishOmpProviderLogin(flowId, value.trim());
}

export async function runProviderLoginCommand(
  provider: string,
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<LoginResult>> {
  const providerId = provider.trim().toLowerCase();
  if (!providerId) {
    throw {
      code: "PROVIDER_REQUIRED",
      message: "Specify a provider such as openai-codex",
    } satisfies CommandError;
  }
  const client = await connectToDaemon({ host: options.host });
  const abort = new AbortController();
  type LoginOutcome = "completed" | "cancelled" | "timed-out";
  let resolveOutcome!: (outcome: LoginOutcome) => void;
  const outcome = new Promise<LoginOutcome>((resolve) => {
    resolveOutcome = resolve;
  });
  const earlyCompletions = new Set<string>();
  let flowId: string | undefined;
  let loginTimeout: NodeJS.Timeout | undefined;
  let signedIn = false;
  const unsubscribe = client.on("omp.provider.login.completed", ({ payload }) => {
    if (flowId === payload.flowId) resolveOutcome("completed");
    else if (!flowId && payload.providerId === providerId) earlyCompletions.add(payload.flowId);
  });
  const interrupt = () => {
    resolveOutcome("cancelled");
    abort.abort();
  };
  process.on("SIGINT", interrupt);
  try {
    const flow = await client.startOmpProviderLogin(providerId);
    flowId = flow.flowId;
    if (!earlyCompletions.has(flowId)) {
      if (abort.signal.aborted) throw loginCancelled;
      const url = URL.parse(flow.url);
      if (url?.protocol !== "http:" && url?.protocol !== "https:") {
        throw {
          code: "INVALID_AUTH_URL",
          message: "The daemon returned an invalid authorization URL",
        } satisfies CommandError;
      }
      process.stderr.write(`Open this URL to sign in:\n${url.href}\n`);
      if (flow.instructions) process.stderr.write(`${stripVTControlCharacters(flow.instructions)}\n`);
      // Once the daemon requests manual input, no pending RPC enforces its flow deadline.
      loginTimeout = setTimeout(resolveOutcome, 600_000, "timed-out");
      const result = await Promise.race([outcome, finishLogin(client, flowId, abort.signal)]);
      if (result === "cancelled") throw loginCancelled;
      if (result === "timed-out") {
        throw {
          code: "LOGIN_TIMEOUT",
          message: "Login timed out. Run the command again to start a new authorization.",
        } satisfies CommandError;
      }
    }
    signedIn = true;
    return {
      type: "single",
      data: { provider: flow.providerId, status: "signed-in" },
      schema: loginSchema,
    };
  } catch (error) {
    if (error instanceof DaemonRpcError) {
      throw {
        code: error.code ?? "LOGIN_FAILED",
        message: error.message,
      } satisfies CommandError;
    }
    throw error;
  } finally {
    clearTimeout(loginTimeout);
    abort.abort();
    unsubscribe();
    if (!signedIn && flowId) await client.cancelOmpProviderLogin(flowId).catch(() => undefined);
    process.off("SIGINT", interrupt);
    await client.close().catch(() => undefined);
  }
}
