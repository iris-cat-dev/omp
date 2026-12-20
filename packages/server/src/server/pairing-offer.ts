import type { Logger } from "pino";
import { shouldUseTlsForDefaultHostedRelay } from "@omp-desktop/protocol/daemon-endpoints";

import { createConnectionOfferV2, encodeOfferToFragmentUrl } from "./connection-offer.js";
import { DEFAULT_APP_BASE_URL, DEFAULT_RELAY_ENDPOINT } from "./config.js";
import { loadOrCreateDaemonKeyPair } from "./daemon-keypair.js";
import { renderPairingQr, renderPairingQrDataUrl } from "./pairing-qr.js";
import { getOrCreateServerId } from "./server-id.js";

export interface LocalPairingOffer {
  relayEnabled: boolean;
  url: string | null;
  qr: string | null;
  qrDataUrl?: string;
}

export async function generateLocalPairingOffer(args: {
  paseoHome: string;
  identity?: { serverId: string; daemonPublicKeyB64: string };
  qrFormat?: "png";
  relayEnabled?: boolean;
  relayEndpoint?: string;
  relayPublicEndpoint?: string;
  relayUseTls?: boolean;
  relayPublicUseTls?: boolean;
  appBaseUrl?: string;
  includeQr?: boolean;
  logger?: Logger;
}): Promise<LocalPairingOffer> {
  const relayEnabled = args.relayEnabled ?? false;
  if (!relayEnabled) {
    return {
      relayEnabled: false,
      url: null,
      qr: null,
    };
  }

  const relayEndpoint = args.relayEndpoint ?? DEFAULT_RELAY_ENDPOINT;
  const relayPublicEndpoint = args.relayPublicEndpoint ?? relayEndpoint;
  const relayUseTls = args.relayUseTls ?? shouldUseTlsForDefaultHostedRelay(relayEndpoint);
  const relayPublicUseTls = args.relayPublicUseTls ?? relayUseTls;
  const appBaseUrl = args.appBaseUrl ?? DEFAULT_APP_BASE_URL;
  // Only the offline CLI resolves identity from disk. A running daemon must
  // advertise the exact key its transport is using, even if files were moved.
  const identity = args.identity ?? {
    serverId: getOrCreateServerId(args.paseoHome, { logger: args.logger }),
    daemonPublicKeyB64: (await loadOrCreateDaemonKeyPair(args.paseoHome, args.logger)).publicKeyB64,
  };
  const offer = await createConnectionOfferV2({
    ...identity,
    relay: { endpoint: relayPublicEndpoint, useTls: relayPublicUseTls },
  });
  const url = encodeOfferToFragmentUrl({ offer, appBaseUrl });

  if (args.includeQr === false) {
    return {
      relayEnabled: true,
      url,
      qr: null,
    };
  }

  let qr: string | null = null;
  try {
    if (args.qrFormat === "png") {
      return { relayEnabled, url, qr: null, qrDataUrl: await renderPairingQrDataUrl(url) };
    }
    qr = await renderPairingQr(url);
  } catch (error) {
    args.logger?.debug({ error }, "Failed to render pairing QR");
  }

  return {
    relayEnabled: true,
    url,
    qr,
  };
}
