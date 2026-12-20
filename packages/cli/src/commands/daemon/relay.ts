import { readFile } from "node:fs/promises";
import path from "node:path";
import type { DaemonClient } from "@omp-desktop/client/internal/daemon-client";
import type { ServerInfoStatusPayload } from "@omp-desktop/protocol/messages";
import type { Command } from "commander";
import type { CommandOptions, SingleResult } from "../../output/index.js";
import { tryConnectToDaemon } from "../../utils/client.js";
import { resolveLocalDaemonState } from "./local-daemon.js";

export function verifyRelayDaemon(client: DaemonClient, expectedServerId: string) {
  const info = client.getLastServerInfoMessage();
  if (!expectedServerId || !info || info.serverId.trim() !== expectedServerId) {
    throw new Error(
      "The reachable daemon belongs to a different OMP Desktop home. Check --home or the daemon listen configuration.",
    );
  }
  return info;
}

export async function withRunningRelayDaemon<T>(
  home: string | undefined,
  run: (client: DaemonClient, features: ServerInfoStatusPayload["features"]) => Promise<T>,
): Promise<T> {
  const state = resolveLocalDaemonState({ home });
  const client = await tryConnectToDaemon({ host: state.listen, timeout: 1_500 });
  if (!client) {
    throw new Error(
      "Cannot reach the running local daemon. Check --home and PASEO_PASSWORD, or start the daemon first.",
    );
  }
  try {
    // A mutation must match an existing home, not a newly generated ID or a shell override.
    const serverId = await readFile(path.join(state.home, "server-id"), "utf8").catch(() => "");
    const info = verifyRelayDaemon(client, serverId.trim());
    return await run(client, info.features);
  } finally {
    await client.close().catch(() => undefined);
  }
}

export async function runDaemonRelayCommand(
  mode: string,
  options: CommandOptions,
  _command: Command,
): Promise<SingleResult<{ relayEnabled: boolean }>> {
  if (mode !== "on" && mode !== "off") {
    throw { code: "INVALID_RELAY_STATE", message: 'Relay state must be "on" or "off".' };
  }
  const home = typeof options.home === "string" ? options.home : undefined;
  const enabled = mode === "on";
  try {
    await withRunningRelayDaemon(home, async (client, features) => {
      if (features?.relayConfig !== true) {
        throw new Error("Update the OMP Desktop daemon before configuring relay.");
      }
      if (features.relayEnabledMutable === false) {
        throw new Error(
          "Relay is controlled by a daemon launch override. Restart without --relay, --no-relay or PASEO_RELAY_ENABLED to change it.",
        );
      }
      const { config } = await client.patchDaemonConfig({ relay: { enabled } });
      if (config.relay?.enabled !== enabled) {
        throw new Error("The daemon did not apply the requested relay setting.");
      }
    });
  } catch (error) {
    throw {
      code: "RELAY_UPDATE_FAILED",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  return {
    type: "single",
    data: { relayEnabled: enabled },
    schema: {
      columns: [],
      idField: () => mode,
      renderHuman: () => `Relay ${enabled ? "enabled" : "disabled"}.`,
    },
  };
}
