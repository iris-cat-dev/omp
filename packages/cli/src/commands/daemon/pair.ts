import { confirm, log } from "@clack/prompts";
import { Command } from "commander";
import chalk from "chalk";
import { parseRelayAddress } from "@omp-desktop/protocol/connection-offer";
import {
  generateLocalPairingOffer,
  getOrCreateServerId,
  loadConfig,
  resolvePaseoHome,
} from "@omp-desktop/server";
import { tryConnectToDaemon } from "../../utils/client.js";
import { resolveLocalDaemonState } from "./local-daemon.js";
import { verifyRelayDaemon, withRunningRelayDaemon } from "./relay.js";
import { addJsonOption } from "../../utils/command-options.js";
import { formatPairingInstructions } from "../../output/pairing.js";

interface PairOptions {
  home?: string;
  json?: boolean;
  format?: string;
  rotate?: boolean;
  yes?: boolean;
  relay?: boolean;
  relayAddress?: string;
}

export interface PairCommandDependencies {
  resolveOffer: typeof resolveLocalPairingOffer;
  confirmRelay: typeof confirmRelayPairing;
  confirmRotation: typeof confirmRelayRotation;
  printDirectGuidance: typeof printDirectConnectionGuidance;
  isInteractive: () => boolean;
  output: PairCommandOutput;
}

export interface PairCommandOutput {
  columns: number | undefined;
  writeStdout(message: string): void;
  writeStderr(message: string): void;
  setExitCode(code: number): void;
  success(message: string): void;
}

export interface PairingOffer {
  relayEnabled: boolean;
  url: string | null;
  qr: string | null;
}

const PAIRING_DAEMON_RPC_TIMEOUT_MS = 1500;
const RELAY_DOCS_URL = "https://paseo.sh/docs/security";
const ROTATION_WARNING =
  "Resetting relay pairing revokes all previous links and disconnects all relay devices. Each device must pair again. Direct connections are unaffected.";

function createProcessOutput(): PairCommandOutput {
  return {
    columns: process.stdout.columns,
    writeStdout(message) {
      process.stdout.write(message);
    },
    writeStderr(message) {
      process.stderr.write(message);
    },
    setExitCode(code) {
      process.exitCode = code;
    },
    success(message) {
      log.success(message);
    },
  };
}

export function pairCommand(): Command {
  return addJsonOption(new Command("pair").description("Print the daemon pairing QR code and link"))
    .allowExcessArguments(false)
    .option("--home <path>", "OMP Desktop home directory (default: ~/.omp-desktop)")
    .option("--relay", "Enable relay without prompting")
    .option("--relay-address <address>", "Persist the relay WebSocket address before pairing")
    .option(
      "--rotate",
      "Revoke previous relay links and devices without changing the relay setting",
    )
    .option(
      "--yes",
      "Confirm --rotate without prompting (required for JSON or non-interactive use)",
    )
    .action(async (_options: PairOptions, command: Command) => {
      await runPairCommand(command.optsWithGlobals());
    });
}

export async function resolveLocalPairingOffer(options: {
  paseoHome: string;
  enableRelay?: boolean;
  relayAddress?: string;
}): Promise<PairingOffer> {
  const state = resolveLocalDaemonState({ home: options.paseoHome });
  const serverId = getOrCreateServerId(state.home);
  const daemonOffer = await resolveDaemonPairingOffer(
    state.listen,
    serverId,
    options.enableRelay,
    options.relayAddress,
  );
  if (daemonOffer) return daemonOffer;

  if (state.running) {
    throw new Error(
      "The running daemon did not provide a pairing offer. Check daemon connectivity or update the daemon.",
    );
  }

  const config = loadConfig(options.paseoHome);
  if (options.relayAddress) {
    throw new Error("Start the daemon before configuring its relay address for pairing.");
  }
  if (options.enableRelay && !config.relayEnabled) {
    throw new Error("Start the daemon before enabling relay for pairing.");
  }

  return generateLocalPairingOffer({
    paseoHome: options.paseoHome,
    relayEnabled: config.relayEnabled,
    relayEndpoint: config.relayEndpoint,
    relayPublicEndpoint: config.relayPublicEndpoint,
    relayUseTls: config.relayUseTls,
    relayPublicUseTls: config.relayPublicUseTls,
    appBaseUrl: config.appBaseUrl,
    includeQr: true,
  });
}

async function resolveDaemonPairingOffer(
  listen: string,
  expectedServerId: string,
  enableRelay: boolean | undefined,
  relayAddress: string | undefined,
): Promise<PairingOffer | null> {
  const client = await tryConnectToDaemon({
    host: listen,
    timeout: PAIRING_DAEMON_RPC_TIMEOUT_MS,
  });
  if (!client) return null;

  try {
    const serverInfo = verifyRelayDaemon(client, expectedServerId);
    if (serverInfo?.features?.daemonStatusRpc !== true) {
      throw new Error("Update the OMP Desktop daemon before pairing from this command.");
    }

    let offer = await client.getDaemonPairingOffer({
      timeout: PAIRING_DAEMON_RPC_TIMEOUT_MS,
    });
    if (relayAddress) {
      if (serverInfo.features.relayConfig !== true) {
        throw new Error(
          "Update the OMP Desktop daemon before configuring relay from this command.",
        );
      }
      const relay = parseRelayAddress(relayAddress, true);
      await client.patchDaemonConfig({
        relay: {
          enabled: true,
          endpoint: relay.endpoint,
          useTls: relay.useTls,
          publicEndpoint: relay.endpoint,
          publicUseTls: relay.useTls,
        },
      });
      offer = await client.getDaemonPairingOffer({
        timeout: PAIRING_DAEMON_RPC_TIMEOUT_MS,
      });
    } else if (!offer.relayEnabled && enableRelay) {
      if (serverInfo.features.relayConfig !== true) {
        throw new Error("Update the OMP Desktop daemon before enabling relay from this command.");
      }
      await client.patchDaemonConfig({ relay: { enabled: true } });
      offer = await client.getDaemonPairingOffer({
        timeout: PAIRING_DAEMON_RPC_TIMEOUT_MS,
      });
    }
    return {
      relayEnabled: offer.relayEnabled,
      url: offer.url || null,
      qr: offer.qr ?? null,
    };
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function confirmRelayRotation(): Promise<boolean> {
  log.warn(ROTATION_WARNING);
  return (await confirm({ message: "Reset relay pairing?", initialValue: false })) === true;
}

export async function confirmRelayPairing(): Promise<boolean> {
  log.message(
    "Your connection is end-to-end encrypted. The relay cannot read your code or messages.",
  );
  log.message(`Learn how it works: ${RELAY_DOCS_URL}`);
  const answer = await confirm({
    message: "Enable relay to pair a device?",
    initialValue: false,
  });
  return answer === true;
}

export function printDirectConnectionGuidance(): void {
  console.log("Daemon is running with relay off.");
  console.log(
    "To connect another device directly, use the daemon's TCP address over your LAN, Tailscale, or another VPN.",
  );
  console.log(`Learn more: ${RELAY_DOCS_URL}#direct-connections`);
}

export async function runPairCommand(
  options: PairOptions,
  dependencyOverrides: Partial<PairCommandDependencies> = {},
): Promise<void> {
  if (options.format?.trim().toLowerCase() === "json") options = { ...options, json: true };
  const dependencies: PairCommandDependencies = {
    resolveOffer: resolveLocalPairingOffer,
    confirmRelay: confirmRelayPairing,
    confirmRotation: confirmRelayRotation,
    printDirectGuidance: printDirectConnectionGuidance,
    isInteractive: () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
    output: createProcessOutput(),
    ...dependencyOverrides,
  };

  const canPrompt = dependencies.isInteractive() && options.json !== true;
  const fail = (code: string, message: string) => {
    dependencies.output.writeStderr(
      `${options.json ? JSON.stringify({ code, message }) : chalk.red(message)}\n`,
    );
    dependencies.output.setExitCode(1);
  };
  if (options.rotate) {
    if (options.relay || options.relayAddress !== undefined) {
      return fail(
        "INVALID_OPTIONS",
        "--rotate cannot be combined with --relay or --relay-address.",
      );
    }
    if (!options.yes) {
      if (!canPrompt) {
        return fail("CONFIRMATION_REQUIRED", `${ROTATION_WARNING} Pass --yes to confirm --rotate.`);
      }
      if (!(await dependencies.confirmRotation())) {
        return fail("ROTATION_CANCELLED", "Relay pairing reset cancelled.");
      }
    }
    let pairing: PairingOffer;
    try {
      pairing = await withRunningRelayDaemon(options.home, async (client, features) => {
        if (features?.relayPairingRotation === false) {
          throw new Error(
            "Reset relay pairing on the daemon host over loopback or a local socket.",
          );
        }
        if (features?.daemonStatusRpc !== true || features.relayPairingRotation !== true) {
          throw new Error("Update the OMP Desktop daemon before resetting relay pairing.");
        }
        const offer = await client.rotateDaemonPairingOffer();
        return { relayEnabled: offer.relayEnabled, url: offer.url || null, qr: offer.qr ?? null };
      });
    } catch (error) {
      return fail("ROTATION_FAILED", error instanceof Error ? error.message : String(error));
    }
    return outputPairingResult(pairing, options, dependencies.output);
  }
  if (options.yes) return fail("INVALID_OPTIONS", "--yes requires --rotate.");

  if (options.home) process.env.OMP_DESKTOP_HOME = options.home;
  const paseoHome = resolvePaseoHome();
  const relayRequested = options.relay === true || Boolean(options.relayAddress);
  let pairing = await dependencies.resolveOffer({
    paseoHome,
    enableRelay: relayRequested,
    relayAddress: options.relayAddress,
  });

  if (!pairing.relayEnabled && canPrompt) {
    const shouldEnable = await dependencies.confirmRelay();
    if (!shouldEnable) {
      dependencies.printDirectGuidance();
      dependencies.output.writeStderr(`${chalk.yellow("No pairing QR was created.")}\n`);
      dependencies.output.setExitCode(1);
      return;
    }
    pairing = await dependencies.resolveOffer({ paseoHome, enableRelay: true });
    dependencies.output.success("Relay enabled");
  }

  outputPairingResult(pairing, options, dependencies.output);
}

function outputPairingResult(
  pairing: PairingOffer,
  options: PairOptions,
  output: PairCommandOutput,
): void {
  if (options.rotate && !pairing.relayEnabled) {
    if (options.json) {
      output.writeStdout(`${JSON.stringify({ relayEnabled: false, url: null, qr: null })}\n`);
    } else {
      output.success("Previous relay links revoked. Relay remains disabled.");
    }
    return;
  }
  if (!pairing.relayEnabled || !pairing.url) {
    if (options.json) {
      output.writeStderr(
        `${JSON.stringify({
          code: "RELAY_DISABLED",
          message: "Relay pairing is disabled for this daemon.",
          action: "Run omp-desktop daemon pair --relay --json to enable it explicitly.",
        })}\n`,
      );
    } else {
      output.writeStderr(`${chalk.red("Relay pairing is disabled for this daemon.")}\n`);
      output.writeStderr(`${chalk.yellow("Run omp-desktop daemon pair --relay to enable it.")}\n`);
    }
    output.setExitCode(1);
    return;
  }

  if (options.json) {
    output.writeStdout(
      `${JSON.stringify(
        { relayEnabled: pairing.relayEnabled, url: pairing.url, qr: pairing.qr },
        null,
        2,
      )}\n`,
    );
    return;
  }

  if (options.rotate) output.success("Previous relay links revoked. Pair each device again.");
  output.writeStdout(
    formatPairingInstructions({
      url: pairing.url,
      qr: pairing.qr,
      columns: output.columns,
    }),
  );
}
