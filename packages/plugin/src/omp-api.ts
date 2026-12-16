import type { OmpApi } from "@omp-desktop/client";
import { IMAGE_GENERATION_CAPABILITY } from "@omp-desktop/protocol/image-generation";
import { WORKSPACE_FILES_CAPABILITY } from "@omp-desktop/protocol/messages";
import type { PluginInstallation } from "./runtime-contracts.js";
import type { PluginActivationScope } from "./activation.js";

const teamCapabilities: Record<keyof OmpApi["teams"], "agents.events" | "agents.prompt"> = {
  get: "agents.events",
  watch: "agents.events",
  unwatch: "agents.events",
  activity: "agents.events",
  subscribe: "agents.events",
  pause: "agents.prompt",
  resume: "agents.prompt",
  stop: "agents.prompt",
  cancelWorker: "agents.prompt",
  sendMessage: "agents.prompt",
  setNote: "agents.prompt",
  deleteNote: "agents.prompt",
};

function isManagementAuthoring(path: readonly string[]): boolean {
  return (
    path[0] === "providers" ||
    (path.length === 2 && path[0] === "host" && path[1] === "info") ||
    (path[0] === "workspaces" &&
      path[1] === "create" &&
      (path.length === 2 || (path.length === 4 && path[2] === "agents" && path[3] === "create")))
  );
}

export function createPluginOmpApi(
  api: OmpApi,
  installation: PluginInstallation,
  scope: PluginActivationScope,
  options: { mode: "manage" | "active"; legacy?: boolean },
): OmpApi {
  const proxies = new WeakMap<object, object>();
  const subscriptions = new WeakMap<object, () => void | Promise<void>>();
  const capability = (path: readonly string[]) => {
    if (path[0] === "images") return IMAGE_GENERATION_CAPABILITY;
    if (path[0] === "workspaceFiles") return WORKSPACE_FILES_CAPABILITY;
    const method = path.at(-1);
    if (path[0] === "teams") {
      return teamCapabilities[method as keyof OmpApi["teams"]];
    }
    if (method === "configuration") return "agents.configuration";
    if (method === "respondToPermission") return "agents.permissions";
    if (method === "create" || method === "open") return "agents.create";
    if (
      method === "send" ||
      method === "run" ||
      method === "stop" ||
      method === "compact" ||
      method === "setModel" ||
      method === "setTitle" ||
      method === "archive" ||
      method === "detach"
    )
      return "agents.prompt";
    return "agents.events";
  };
  const wrap = (value: unknown, path: readonly string[]): unknown => {
    if (value === null || typeof value !== "object") return value;
    const existing = proxies.get(value);
    if (existing) return existing;
    const proxy = new Proxy(value, {
      get(target, key) {
        if (key === "unsubscribe" && subscriptions.has(target)) return subscriptions.get(target);
        scope.assertCurrent(installation.generation);
        if (typeof key !== "string") return Reflect.get(target, key);
        if (["close", "dispose", "disconnect", "connect", "ensureConnected"].includes(key))
          throw new Error("Plugin does not own the host connection");
        if (
          !options.legacy &&
          path.length === 0 &&
          ["config", "omp", "forgeAuth", "plugins"].includes(key)
        )
          throw new Error(`Global host API is unavailable to plugin: ${key}`);
        const member = Reflect.get(target, key, target);
        const next = [...path, key];
        // Guard API namespaces and owned handles, not returned data or its Array methods.
        if (typeof member !== "function")
          return path.length === 0 || key === "agents" || key === "timeline"
            ? wrap(member, next)
            : member;
        const returnsOwnedObject =
          key === "ref" || key === "create" || key === "open" || key === "observe";
        return (...args: unknown[]) => {
          scope.assertCurrent(installation.generation);
          const managementAuthoring =
            installation.owner === "desktop" && isManagementAuthoring(next);
          if (options.mode !== "active" && !managementAuthoring)
            throw new Error(
              next[0] === "workspaceFiles"
                ? "Workspace file operations are unavailable in management mode"
                : "Agent operations are unavailable in management mode",
            );
          const required = capability(next);
          if (
            (!options.legacy ||
              required === IMAGE_GENERATION_CAPABILITY ||
              required === WORKSPACE_FILES_CAPABILITY) &&
            (!installation.declaredCapabilities.includes(required) ||
              !installation.grantedCapabilities.includes(required))
          )
            throw new Error(`Plugin capability is not granted: ${required}`);
          const guarded = args.map((argument) =>
            typeof argument === "function"
              ? (...values: unknown[]) => {
                  if (scope.signal.aborted) return;
                  scope.assertCurrent(installation.generation);
                  return argument(...values);
                }
              : argument,
          );
          if (next[0] === "images" && key === "generate") {
            const inputOptions = guarded[1] as { signal?: AbortSignal } | undefined;
            const signal = inputOptions?.signal
              ? AbortSignal.any([scope.signal, inputOptions.signal])
              : scope.signal;
            guarded[1] = { signal };
          }
          const result = Reflect.apply(member, target, guarded);
          if (typeof result === "function") return scope.own(() => result());
          if (result instanceof Promise)
            return result.then(async (resolved) => {
              const unsubscribe =
                resolved &&
                typeof resolved === "object" &&
                typeof resolved.unsubscribe === "function"
                  ? resolved.unsubscribe
                  : undefined;
              if (scope.signal.aborted) {
                if (unsubscribe) await unsubscribe();
                scope.assertCurrent(installation.generation);
              }
              scope.assertCurrent(installation.generation);
              if (unsubscribe) subscriptions.set(resolved, scope.own(unsubscribe));
              return returnsOwnedObject ? wrap(resolved, next) : resolved;
            });
          return returnsOwnedObject ? wrap(result, next) : result;
        };
      },
    });
    proxies.set(value, proxy);
    return proxy;
  };
  return wrap(api, []) as OmpApi;
}
