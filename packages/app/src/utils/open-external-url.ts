import * as Linking from "expo-linking";
import { getDesktopHost, type DesktopIsolatedLoginInput } from "@/desktop/host";
import { isWeb } from "@/constants/platform";

const ALLOWED_EXTERNAL_URL_PROTOCOLS: Record<string, true> = { "http:": true, "https:": true };

function isAllowedExternalUrl(url: string): boolean {
  try {
    return ALLOWED_EXTERNAL_URL_PROTOCOLS[new URL(url).protocol] === true;
  } catch {
    return false;
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isWeb) {
    const opener = getDesktopHost()?.opener?.openUrl;
    if (typeof opener === "function") {
      await opener(url);
      return;
    }

    // Mirror the Electron opener's scheme allowlist: forge-supplied URLs
    // (check target_url, job links) reach this sink, so refuse anything that
    // is not plain http(s) instead of handing it to window.open.
    if (!isAllowedExternalUrl(url)) {
      return;
    }

    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }

  if (!isAllowedExternalUrl(url)) {
    return;
  }

  await Linking.openURL(url);
}

/** Direct login may fall back to the system browser; proxied login must stay isolated. */
export async function openIsolatedLoginUrl(input: DesktopIsolatedLoginInput): Promise<void> {
  if (isWeb) {
    const openIsolated = getDesktopHost()?.opener?.openIsolatedLogin;
    if (typeof openIsolated === "function") {
      await openIsolated(input);
      return;
    }
  }
  if (input.strictProxy || input.proxyUrl) {
    throw new Error("Proxied Codex login requires the OMP Desktop isolated browser.");
  }
  await openExternalUrl(input.url);
}

/** Tear down any ephemeral proxy bridge and temp browser profile for a completed/cancelled login flow. */
export async function cleanupIsolatedLoginSession(flowId: string): Promise<void> {
  if (!isWeb) return;
  const cleanup = getDesktopHost()?.opener?.cleanupIsolatedLogin;
  if (typeof cleanup === "function") {
    await cleanup(flowId).catch(() => undefined);
  }
}
