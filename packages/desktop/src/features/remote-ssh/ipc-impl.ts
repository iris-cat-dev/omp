import { app, type IpcMainInvokeEvent } from "electron";
import { parseRelayAddress } from "@omp-desktop/protocol/connection-offer";
import { waitForLoginShellEnv } from "../../login-shell-env.js";
import { RemoteSshDeployment } from "./installer.js";
import { createRemoteSshProfileStore } from "./profile-store.js";
import {
  RemoteSshInputSchema,
  RemoteSshOperationInputSchema,
  RemoteSshProfileInputSchema,
  RemoteSshServerIdInputSchema,
  RemoteSshStartInputSchema,
  type RemoteSshDeployResult,
  type RemoteSshProfileInput,
} from "./types.js";

export interface RemoteSshIpcHandlers {
  start: (event: IpcMainInvokeEvent, payload: unknown) => Promise<RemoteSshDeployResult>;
  writeInput: (event: IpcMainInvokeEvent, payload: unknown) => void;
  cancel: (event: IpcMainInvokeEvent, payload: unknown) => void;
  getProfile: (_event: IpcMainInvokeEvent, payload: unknown) => Promise<RemoteSshProfileInput | null>;
  saveProfile: (_event: IpcMainInvokeEvent, payload: unknown) => Promise<void>;
  removeProfile: (_event: IpcMainInvokeEvent, payload: unknown) => Promise<void>;
}

interface OwnedOperation {
  ownerId: number;
  deployment: RemoteSshDeployment;
}

function getOwnedOperation(
  operations: ReadonlyMap<string, OwnedOperation>,
  operationId: string,
  event: IpcMainInvokeEvent,
): OwnedOperation {
  const operation = operations.get(operationId);
  if (!operation || operation.ownerId !== event.sender.id) {
    throw new Error("SSH operation does not belong to this window");
  }
  return operation;
}

export function createRemoteSshIpcHandlers(): RemoteSshIpcHandlers {
  const operations = new Map<string, OwnedOperation>();
  const profiles = createRemoteSshProfileStore(app.getPath("userData"));

  return {
    start: async (event: IpcMainInvokeEvent, payload: unknown) => {
      await waitForLoginShellEnv();
      const input = RemoteSshStartInputSchema.parse(payload);
      if (input.relayAddress) parseRelayAddress(input.relayAddress, true);
      if (operations.has(input.operationId)) throw new Error("SSH operation already exists");
      const deployment = new RemoteSshDeployment(input, (remoteEvent) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send("paseo:event:remote-ssh", remoteEvent);
        }
      });
      operations.set(input.operationId, { ownerId: event.sender.id, deployment });
      const handleDestroyed = () => deployment.cancel();
      event.sender.once("destroyed", handleDestroyed);
      try {
        return await deployment.run();
      } finally {
        event.sender.removeListener("destroyed", handleDestroyed);
        operations.delete(input.operationId);
      }
    },
    writeInput: (event: IpcMainInvokeEvent, payload: unknown) => {
      const input = RemoteSshInputSchema.parse(payload);
      getOwnedOperation(operations, input.operationId, event).deployment.writeInput(input.input);
    },
    cancel: (event: IpcMainInvokeEvent, payload: unknown) => {
      const input = RemoteSshOperationInputSchema.parse(payload);
      getOwnedOperation(operations, input.operationId, event).deployment.cancel();
    },
    getProfile: async (_event: IpcMainInvokeEvent, payload: unknown) => {
      const input = RemoteSshServerIdInputSchema.parse(payload);
      return profiles.get(input.serverId);
    },
    saveProfile: async (_event: IpcMainInvokeEvent, payload: unknown) => {
      const input = RemoteSshProfileInputSchema.parse(payload);
      await profiles.save(input);
    },
    removeProfile: async (_event: IpcMainInvokeEvent, payload: unknown) => {
      const input = RemoteSshServerIdInputSchema.parse(payload);
      await profiles.remove(input.serverId);
    },
  };
}
