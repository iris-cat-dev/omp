import { realpath } from "node:fs/promises";
import type * as PluginCompiler from "@omp-desktop/plugin/compiler";
import { IsolatedPluginWorker } from "@omp-desktop/plugin/worker";
import type { PluginActivationScope } from "@omp-desktop/plugin/host";
import type { LocalPluginRecord, LocalPluginDirectoryInspection } from "@omp-desktop/protocol/desktop-local-plugins";
import type { LocalPluginDefinition } from "./local-runtime.js";
import type { LocalPluginLogs } from "./logs.js";
import { createPluginNativeEntry, type PluginNativeEntryDependencies } from "./native-entry.js";

export async function inspectLocalPluginDirectory(directory: string): Promise<LocalPluginDirectoryInspection> {
  const { inspectPluginPackage } = require("@omp-desktop/plugin/compiler") as typeof PluginCompiler;
  const inspected = await inspectPluginPackage(await realpath(directory));
  if (inspected.metadata && inspected.metadata.owner !== "desktop") throw new Error("This package belongs to a daemon. Select a daemon installation target.");
  return inspected;
}
export interface LocalPluginWorkerBridge { invoke(method: string, input: unknown, generation: number): Promise<unknown>; emit(event: string, payload: unknown): void }
export interface ExternalLocalPluginDependencies {
  logs: LocalPluginLogs;
  environment?: Readonly<Record<string, string>>;
  hostCall(record: LocalPluginRecord, scope: PluginActivationScope, mode: "active" | "manage", worker: LocalPluginWorkerBridge, operation: string, input: unknown): Promise<unknown>;
  subscribe(event: string, listener: (payload: unknown) => void): () => void;
  fail(id: string, generation: number, message: string): void;
  waiting(id: string, generation: number, reason: string | null): void;
  clearData(id: string): Promise<void>;
  native?: PluginNativeEntryDependencies;
}
export async function loadExternalLocalPlugin(record: LocalPluginRecord, scope: PluginActivationScope, dependencies: ExternalLocalPluginDependencies): Promise<LocalPluginDefinition> {
  const inspected = await inspectLocalPluginDirectory(record.source.identity);
  scope.assertCurrent();
  if (inspected.id !== record.packageId || inspected.version !== record.version || inspected.capabilities.some((capability) => !record.grantedCapabilities.includes(capability))) throw new Error("Plugin source changed its version, identity or capabilities. Inspect and approve this source before reloading.");
  const { compilePlugin, compilePackageEntries } = require("@omp-desktop/plugin/compiler") as typeof PluginCompiler;
  const bundles = inspected.format === "legacy" ? await compilePlugin(inspected.serviceEntry!) : await compilePackageEntries(inspected);
  scope.assertCurrent();
  if (inspected.nativeEntry && !dependencies.native) throw new Error("Desktop native host integration is unavailable.");
  const native = inspected.nativeEntry ? createPluginNativeEntry(record, scope, inspected, dependencies.native!) : undefined;
  let worker: IsolatedPluginWorker | undefined;
  let workerMode: "active" | "manage" | undefined;
  let starting: Promise<IsolatedPluginWorker> | undefined;
  const start = (mode: "active" | "manage") => {
    scope.assertCurrent();
    if (worker) { if (workerMode !== mode) throw new Error("Plugin management worker must stop before activation."); return Promise.resolve(worker); }
    if (starting) return starting;
    workerMode = mode;
    dependencies.logs.append(record.id, "host", `Starting ${mode} generation ${scope.generation}`);
    starting = IsolatedPluginWorker.start({ installation: record, format: inspected.format, signal: scope.signal, serviceEntry: inspected.serviceEntry!, serverBundle: bundles.serverBundle, mode, environment: dependencies.environment,
      hostCall: (operation, input) => dependencies.hostCall(record, scope, mode, bridge, operation, input),
      onLog: (stream, message) => dependencies.logs.append(record.id, stream, message),
      onFailure: (error) => { dependencies.logs.append(record.id, "stderr", error.message); if (mode === "active") dependencies.fail(record.id, scope.generation, error.message); },
      onWaiting: (reason) => dependencies.waiting(record.id, scope.generation, reason),
    }).then(async (started) => {
      if (scope.signal.aborted) { await started.stop(); scope.assertCurrent(); }
      worker = started;
      scope.own(() => started.stop());
      scope.own(dependencies.subscribe(`storage:${record.id}`, (payload) => { started.emit("storage:changed", payload); started.emit("plugins:changed", payload); }));
      scope.own(dependencies.subscribe(`client:${record.id}:released`, (payload) => started.emit("client:released", payload)));
      scope.own(dependencies.subscribe("window:removed", (payload) => started.emit("window:removed", payload)));
      scope.own(dependencies.subscribe(`selection:${record.id}`, (payload) => started.emit("background:selectionChanged", payload)));
      return started;
    }).finally(() => { starting = undefined; });
    return starting;
  };
  const bridge: LocalPluginWorkerBridge = { invoke: (method, input, generation) => start(workerMode ?? "active").then((instance) => instance.invoke(method, input, generation)), emit: (event, payload) => worker?.emit(event, payload) };
  return {
    id: record.id,
    clientBundle: inspected.clientEntry || inspected.format === "legacy" ? bundles.clientBundle : undefined,
    setup: inspected.serviceEntry || native ? async (context) => {
      if (inspected.serviceEntry) await start("active");
      return native?.setup(context);
    } : undefined,
    prepareToStop: native?.prepareToStop,
    invoke: inspected.serviceEntry ? async (method, input, generation) => { const instance = await start("active"); return instance.invoke(method, input, generation); } : undefined,
    manageInvoke: inspected.serviceEntry ? async (method, input, generation) => { const instance = await start("manage"); return instance.invoke(method, input, generation); } : undefined,
    clearData: () => dependencies.clearData(record.id),
  };
}
