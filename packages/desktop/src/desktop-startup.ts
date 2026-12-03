export interface DesktopStartupDependencies {
  hasPendingGuiLaunchRequest: boolean;
  runCliPassthroughIfRequested: () => Promise<boolean>;
  inheritLoginShellEnv: () => void | Promise<void>;
  bootstrapGui: () => Promise<void>;
}

export async function runDesktopStartup(deps: DesktopStartupDependencies): Promise<void> {
  if (!deps.hasPendingGuiLaunchRequest && (await deps.runCliPassthroughIfRequested())) {
    return;
  }

  // Start login-shell environment inheritance without blocking GUI bootstrap
  // (app.whenReady + first window creation). Consumers that spawn tools or the
  // daemon await waitForLoginShellEnv() before using inherited PATH/env.
  void Promise.resolve(deps.inheritLoginShellEnv()).catch(() => {});
  await deps.bootstrapGui();
}
