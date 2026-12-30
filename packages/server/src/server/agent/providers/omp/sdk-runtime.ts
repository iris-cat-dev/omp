import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "pino";
import type { ProviderRuntimeSettings } from "../../provider-launch-config.js";
import { createProviderEnv } from "../../provider-launch-config.js";
import { assertChildWithPipes } from "../jsonl-rpc-process.js";
import type { LocalModelBridge } from "../../../local-model-bridge.js";
import { execCommand } from "../../../../utils/spawn.js";
import {
  prepareOmpLocalModelsLaunch,
  resolveOmpBackgroundJobsExtensionPath,
  resolveOmpImageSettingsExtensionPath,
  resolveOmpServiceTierExtensionPath,
  startOmpRpcSession,
} from "./cli-runtime.js";
import { OMP_SERVICE_TIER_TOKEN_ENV } from "./service-tier-extension.js";
import { resolveOmpRuntimeHelperPath } from "./sdk-host-command.js";
import {
  assertOmpNativeImageSettings,
  OMP_IMAGE_SETTINGS_TOKEN_ENV,
  prepareOmpImageSettingsOverlay,
} from "./image-settings.js";
import {
  startOmpLocalModelGateway,
  type OmpLocalModelGatewaySource,
} from "./local-model-gateway.js";
import {
  supportsBundledOmpBtwSdk,
  supportsOmpDesktopTeamSdk,
  resolveOmpSdkInstallation,
  resolveOmpSdkBrokerEndpoint,
  type OmpSdkInstallation,
} from "./sdk-installation.js";
import { resolveOmpSdkHostCommand } from "./sdk-host-command.js";
import {
  OMP_PROVIDER_API_KEY_IPC,
  type OmpProviderApiKeyOperation,
  type OmpProviderApiKeyResult,
} from "./provider-api-key-extension.js";
import {
  OMP_SDK_ROOT_ENV,
  OMP_SDK_LAUNCH_ENV,
  OMP_SDK_TEAM_ACCOUNT_REQUIRED,
  OMP_SDK_TEAM_WORKER_REQUIRED,
  OmpSdkHostLaunchSchema,
} from "./sdk-host-protocol.js";
import type {
  OmpRuntime,
  OmpRuntimeLaunch,
  OmpRuntimeSession,
  OmpStartSessionInput,
} from "./runtime.js";

export * from "./sdk-installation.js";

export interface OmpSdkRuntimeOptions {
  logger: Logger;
  runtimeSettings?: ProviderRuntimeSettings;
  localModelBridge?: LocalModelBridge;
  disabledBuiltInTools?: readonly string[];
}

/** SDK state stays in a Node child while all Desktop RPC/event contracts remain shared. */
export class OmpSdkRuntime implements OmpRuntime {
  private configuredBtwSupport?: boolean;

  constructor(readonly options: OmpSdkRuntimeOptions) {}

  get supportsBtw(): boolean {
    const runtimeSettings = this.options.runtimeSettings;
    return (this.configuredBtwSupport ??= supportsBundledOmpBtwSdk(
      runtimeSettings,
      createProviderEnv({ runtimeSettings }),
    ));
  }

  get supportsDesktopTeamWorkflow(): boolean {
    return supportsOmpDesktopTeamSdk(this.options.runtimeSettings);
  }

  get supportsDesktopTeamAccountSelection(): boolean {
    return supportsOmpDesktopTeamSdk(this.options.runtimeSettings, process.env, true);
  }

  getInstallation(): Promise<OmpSdkInstallation> {
    return resolveOmpSdkInstallation(this.options.runtimeSettings);
  }

  async resolveBrokerEndpoint(
    runtimeDir: string,
    launchEnv?: Record<string, string>,
  ): Promise<string> {
    const env = createProviderEnv({
      runtimeSettings: this.options.runtimeSettings,
      overlays: [launchEnv],
    });
    const installation = await resolveOmpSdkInstallation(this.options.runtimeSettings, env);
    return resolveOmpSdkBrokerEndpoint(installation, runtimeDir);
  }

  async stopDaemon(input: {
    cwd: string;
    name: string;
    id: string;
    env?: Record<string, string>;
  }): Promise<void> {
    const env = createProviderEnv({
      runtimeSettings: this.options.runtimeSettings,
      overlays: [input.env],
    });
    const installation = await resolveOmpSdkInstallation(this.options.runtimeSettings, env);
    const [command, ...args] = await resolveOmpSdkHostCommand();
    await execCommand(command, [...args, "--stop-daemon", input.name], {
      cwd: input.cwd,
      env: {
        ...env,
        ELECTRON_RUN_AS_NODE: "1",
        [OMP_SDK_ROOT_ENV]: installation.root,
        OMP_DESKTOP_STOP_DAEMON_ID: input.id,
      },
      envMode: "internal",
    });
  }

  async startSession(input: OmpStartSessionInput): Promise<OmpRuntimeSession> {
    const preparationStartedAt = performance.now();
    input.signal?.throwIfAborted();
    const major = Number(process.versions.node.split(".")[0]);
    if (major < 24) throw new Error("OMP SDK backend requires Node.js 24 or newer");
    const runtimeSettings = this.options.runtimeSettings;
    const env = this.createSdkSessionEnv(runtimeSettings, input);
    const desktopConversation =
      !input.sandbox &&
      !input.noSession &&
      !input.providerApiKeyManagement &&
      !input.localModelGateway &&
      input.protocolMode === "rpc-ui";
    const enableDesktopTeamWorkflow =
      desktopConversation && supportsOmpDesktopTeamSdk(runtimeSettings, env);
    if (input.desktopTeamWorker && (!enableDesktopTeamWorkflow || input.modeId !== "full")) {
      throw new Error(OMP_SDK_TEAM_WORKER_REQUIRED);
    }
    if (
      input.desktopTeamAccountId !== undefined &&
      (!enableDesktopTeamWorkflow || !supportsOmpDesktopTeamSdk(runtimeSettings, env, true))
    ) {
      throw new Error(OMP_SDK_TEAM_ACCOUNT_REQUIRED);
    }
    const installation = await resolveOmpSdkInstallation(runtimeSettings, env);
    const command = await resolveOmpSdkHostCommand();
    const serviceTierToken =
      input.desktopTeamWorker && !input.enableTeamWorkerSpeed ? "" : randomUUID();
    const launch: OmpRuntimeLaunch = {
      cwd: input.cwd,
      argv: [...command],
      protocolMode: input.protocolMode ?? "rpc",
      model: input.model,
      thinkingOptionId: input.thinkingOptionId,
      session: input.session,
      noSession: input.noSession,
      autoTitle: input.autoTitle === true && input.noSession !== true,
      systemPrompt: input.systemPrompt,
      env: {
        ...env,
        ELECTRON_RUN_AS_NODE: "1",
        [OMP_SDK_ROOT_ENV]: installation.root,
        [OMP_SERVICE_TIER_TOKEN_ENV]: serviceTierToken,
      },
    };
    const { bridge, enabled } = await prepareOmpLocalModelsLaunch(
      launch,
      input,
      this.options.localModelBridge,
    );
    const extensions =
      input.sandbox || input.desktopTeamWorker ? [] : [resolveOmpServiceTierExtensionPath()];
    const credentialManagement = input.providerApiKeyManagement && !input.sandbox;
    if (credentialManagement) {
      extensions.push(resolveOmpRuntimeHelperPath("provider-api-key-extension", import.meta.url));
    }
    if (!input.sandbox && launch.protocolMode === "rpc-ui")
      extensions.push(resolveOmpBackgroundJobsExtensionPath());
    const configureImageSettings =
      (!input.sandbox || input.sandbox.imageGeneration) && input.getImageGenerationConfig;
    // The bundled host's --version only re-reads this same SDK manifest.
    if (configureImageSettings) assertOmpNativeImageSettings(installation.version);
    const imageLaunch = configureImageSettings ? await prepareOmpImageSettingsOverlay() : undefined;
    let modelSource: OmpLocalModelGatewaySource | undefined;
    let goalConfigDir: string | undefined;
    let cleanupPromise: Promise<void> | undefined;
    const cleanup = (): Promise<void> =>
      (cleanupPromise ??= Promise.all([
        imageLaunch?.cleanup(),
        goalConfigDir ? rm(goalConfigDir, { recursive: true, force: true }) : undefined,
        modelSource?.close(),
      ]).then(() => undefined));
    try {
      let goalConfig: string | undefined;
      if (desktopConversation && !input.desktopTeamWorker && input.enableGoalContinuation) {
        // Scope auto-continuation to this host, leaving goal.enabled and tool policy untouched.
        goalConfigDir = await mkdtemp(join(tmpdir(), "omp-desktop-goal-"));
        goalConfig = join(goalConfigDir, "config.yml");
        await writeFile(goalConfig, "goal:\n  continuationModes: [interactive, rpc]\n");
      }
      if (input.sandbox && !enabled) {
        modelSource = await startOmpLocalModelGateway(
          (sourceInput) =>
            this.startSession({
              ...sourceInput,
              cwd: env.HOME || env.USERPROFILE || sourceInput.cwd,
              signal: input.signal,
              env: { ...input.env, ...sourceInput.env },
              proxyPolicy: input.proxyPolicy,
            }),
          { signal: input.signal },
        );
        if (
          input.model &&
          !modelSource.models.some((model) => `${model.provider}/${model.id}` === input.model)
        ) {
          throw new Error(`Sandbox model is unavailable: ${input.model}`);
        }
        launch.env = {
          ...launch.env,
          OMP_DESKTOP_SANDBOX_MODEL_BRIDGE: JSON.stringify(modelSource.launchConfig),
        };
      }
      const denied = this.configureSdkHostLaunch(
        input,
        launch,
        command,
        extensions,
        runtimeSettings,
        imageLaunch,
        goalConfig,
      );
      input.signal?.throwIfAborted();
      input.onActivity?.("prepareMs", performance.now() - preparationStartedAt);
      const startStartedAt = performance.now();
      let credentialWorker: ChildProcess | undefined;
      const enableNativeBtw =
        input.enableBtw === true &&
        !input.sandbox &&
        !input.desktopTeamWorker &&
        !credentialManagement &&
        launch.protocolMode === "rpc-ui";
      const session = await startOmpRpcSession({
        launch,
        enableAskDialog: !input.sandbox,
        enableNativePlan: !input.sandbox && !input.noSession && !input.desktopTeamWorker,
        enableNativeBtw,
        desktopTeam: input.desktopTeamWorker
          ? "worker"
          : enableDesktopTeamWorkflow
            ? "lead-capable"
            : undefined,
        // This is our Node host, not an external provider command. The shared
        // transport's default spawn strips ELECTRON_RUN_AS_NODE, which makes a
        // packaged Desktop executable re-enter its GUI/CLI dispatch instead.
        // Keep it in the host environment so SDK worker subprocesses inherit it.
        spawnProcess: (hostLaunch) => {
          const [executable, ...args] = hostLaunch.argv;
          const child = spawn(executable, args, {
            cwd: hostLaunch.cwd,
            env: hostLaunch.env,
            stdio: credentialManagement ? ["pipe", "pipe", "pipe", "ipc"] : "pipe",
            windowsHide: true,
          });
          assertChildWithPipes(child);
          if (credentialManagement) credentialWorker = child;
          return child;
        },
        logger: this.options.logger,
        signal: input.signal,
        onRetirementCreated: input.onRetirementCreated,
        getImageGenerationConfig:
          !input.sandbox || input.sandbox.imageGeneration
            ? input.getImageGenerationConfig
            : undefined,
        imageSettingsToken: imageLaunch?.token,
        imageToolAllowed:
          (!input.sandbox || input.sandbox.imageGeneration === true) &&
          !denied.includes("generate_image"),
        localModelBridge: bridge,
        localModelsEnabled: enabled && !launch.env?.OMP_DESKTOP_SANDBOX_MODEL_BRIDGE,
        serviceTierToken,
        cleanup,
      });
      if (
        enableNativeBtw &&
        (runtimeSettings?.ompSdkPath !== undefined || input.env?.[OMP_SDK_ROOT_ENV] === undefined)
      ) {
        // A session-specific SDK override cannot change the provider's cold capability.
        this.configuredBtwSupport = !!session.btw;
      }
      if (credentialWorker) {
        const worker = credentialWorker;
        session.manageProviderApiKeys = (operation) =>
          requestProviderApiKeyOperation(worker, operation);
      }
      if (input.sandbox || input.desktopTeamWorker) {
        try {
          input.signal?.throwIfAborted();
          const state = await session.getState();
          if (
            input.desktopTeamWorker &&
            (state.desktopTeamWorker !== true || state.approvalMode !== "yolo")
          ) {
            throw new Error(OMP_SDK_TEAM_WORKER_REQUIRED);
          }
          if (
            input.sandbox &&
            (!state.model ||
              (launch.model && `${state.model.provider}/${state.model.id}` !== launch.model))
          ) {
            throw new Error(
              `Sandbox model is unavailable: ${launch.model ?? "saved or configured model"}`,
            );
          }
          input.signal?.throwIfAborted();
        } catch (error) {
          await session.close();
          throw error;
        }
      }
      input.onActivity?.("startMs", performance.now() - startStartedAt);
      return session;
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  private createSdkSessionEnv(
    runtimeSettings: ProviderRuntimeSettings | undefined,
    input: OmpStartSessionInput,
  ): NodeJS.ProcessEnv {
    const configuredCommand = runtimeSettings?.command;
    const defaultBinary = process.env.OMP_COMMAND?.trim() || "omp";
    if (
      configuredCommand &&
      configuredCommand.mode !== "default" &&
      !(
        configuredCommand.mode === "replace" &&
        configuredCommand.argv.length === 1 &&
        configuredCommand.argv[0] === defaultBinary
      )
    ) {
      throw new Error(
        "OMP SDK backend does not execute custom CLI commands; remove the command override or select the CLI backend",
      );
    }
    const env = createProviderEnv({ runtimeSettings, overlays: [input.env] });
    return env;
  }

  private configureSdkHostLaunch(
    input: OmpStartSessionInput,
    launch: OmpRuntimeLaunch,
    command: readonly string[],
    extensions: string[],
    runtimeSettings: ProviderRuntimeSettings | undefined,
    imageLaunch: { configPath: string; token: string } | undefined,
    goalConfig: string | undefined,
  ): string[] {
    if (imageLaunch && !input.sandbox) extensions.push(resolveOmpImageSettingsExtensionPath());
    const denied = [
      ...new Set([
        ...(runtimeSettings?.disallowedTools ?? []),
        ...(this.options.disabledBuiltInTools ?? []),
      ]),
    ];
    const systemPrompt = input.systemPrompt?.trim();
    const payload = OmpSdkHostLaunchSchema.parse({
      cwd: input.cwd,
      sandbox: input.sandbox,
      systemPrompt: input.sandbox ? input.systemPrompt : undefined,
      imageSettingsAdapter:
        input.sandbox?.imageGeneration && imageLaunch
          ? resolveOmpImageSettingsExtensionPath()
          : undefined,
      modelBridgeExtension: input.sandbox
        ? launch.env?.OMP_DESKTOP_SANDBOX_MODEL_BRIDGE
          ? resolveOmpRuntimeHelperPath("sandbox-models-extension", import.meta.url)
          : launch.env?.OMP_DESKTOP_LOCAL_MODEL_BRIDGE
            ? resolveOmpRuntimeHelperPath("local-models-extension", import.meta.url)
            : undefined
        : undefined,
      proxyPolicy: input.proxyPolicy ?? runtimeSettings?.proxyPolicy,
      protocolMode: launch.protocolMode,
      model: launch.model,
      desktopPluginPrompts: !input.sandbox && !input.desktopTeamWorker,
      desktopPlanMode: !input.sandbox && !input.noSession && !input.desktopTeamWorker,
      desktopTeamWorker: input.desktopTeamWorker,
      enableTeamWorkerSpeed: input.enableTeamWorkerSpeed || undefined,
      desktopTeamAccountId: input.desktopTeamAccountId,
      thinkingOptionId: input.thinkingOptionId,
      session: input.session,
      noSession: input.noSession,
      autoTitle: launch.autoTitle,
      extraArgs: input.sandbox
        ? []
        : [
            ...(input.extraArgs ?? []),
            ...launch.argv.slice(command.length),
            ...(systemPrompt ? ["--append-system-prompt", systemPrompt] : []),
          ],
      extensions: input.sandbox ? [] : extensions,
      disallowedTools: input.localModelGateway ? [] : denied,
      configFiles: [
        ...(goalConfig ? [goalConfig] : []),
        ...(!input.sandbox && imageLaunch ? [imageLaunch.configPath] : []),
      ],
    });
    launch.argv = [...command];
    launch.env = {
      ...launch.env,
      ...(imageLaunch ? { [OMP_IMAGE_SETTINGS_TOKEN_ENV]: imageLaunch.token } : {}),
      [OMP_SDK_LAUNCH_ENV]: JSON.stringify(payload),
    };
    return denied;
  }
}

function requestProviderApiKeyOperation(
  child: ChildProcess,
  operation: OmpProviderApiKeyOperation,
): Promise<OmpProviderApiKeyResult> {
  if (!child.connected)
    return Promise.reject(new Error("OMP SDK credential control is unavailable"));
  const id = randomUUID();
  const { promise, resolve, reject } = Promise.withResolvers<OmpProviderApiKeyResult>();
  const onMessage = (message: { type?: string; id?: string; result?: OmpProviderApiKeyResult }) => {
    if (message?.type !== OMP_PROVIDER_API_KEY_IPC || message.id !== id || !message.result) return;
    cleanup();
    resolve(message.result);
  };
  const onDisconnect = () => {
    cleanup();
    reject(new Error("OMP SDK credential control is unavailable"));
  };
  const cleanup = () => {
    clearTimeout(timer);
    child.off("message", onMessage);
    child.off("disconnect", onDisconnect);
  };
  const timer = setTimeout(onDisconnect, operation.operation === "list" ? 5_000 : 90_000);
  child.on("message", onMessage);
  child.on("disconnect", onDisconnect);
  child.send({ type: OMP_PROVIDER_API_KEY_IPC, id, ...operation }, (error) => {
    if (error) onDisconnect();
  });
  return promise;
}
