import type { TFunction } from "i18next";
import { parseRelayAddress, type ConnectionOffer } from "@omp-desktop/protocol/connection-offer";
import type { HostProfile } from "@/types/host-connection";
import {
  applyConfiguredRelayToOffer,
  formatRelayServerAddress,
  normalizeHostPort,
  shouldUseTlsForDefaultHostedRelay,
} from "@/utils/daemon-endpoints";
import { connectToDaemon } from "@/utils/test-daemon-connection";

function formatOfferRelayAddress(relay: ConnectionOffer["relay"]): string {
  const endpoint = normalizeHostPort(relay.endpoint);
  const useTls = relay.useTls ?? shouldUseTlsForDefaultHostedRelay(endpoint);
  return formatRelayServerAddress(parseRelayAddress(endpoint, useTls));
}

export async function pairHostFromOffer(input: {
  t: TFunction;
  offer: ConnectionOffer;
  configuredRelayAddress: string;
  upsertConnectionFromOffer: (offer: ConnectionOffer, label?: string) => Promise<HostProfile>;
}): Promise<HostProfile> {
  const effectiveOffer = applyConfiguredRelayToOffer(input.offer, input.configuredRelayAddress);
  const advertisedRelay = formatOfferRelayAddress(input.offer.relay);
  const relay =
    effectiveOffer === input.offer
      ? advertisedRelay
      : formatOfferRelayAddress(effectiveOffer.relay);

  const { client, hostname, serverId } = await connectToDaemon(
    {
      id: "probe",
      type: "relay",
      relayEndpoint: normalizeHostPort(effectiveOffer.relay.endpoint),
      useTls: effectiveOffer.relay.useTls,
      daemonPublicKeyB64: effectiveOffer.daemonPublicKeyB64,
    },
    { serverId: effectiveOffer.serverId },
  ).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    const message =
      relay === advertisedRelay
        ? input.t("pairing.link.errors.relayConnectionFailed", { relay, detail })
        : input.t("pairing.link.errors.relayAddressMismatch", { relay, advertisedRelay, detail });
    throw new Error(message, { cause: error });
  });
  await client.close().catch(() => undefined);
  if (serverId !== effectiveOffer.serverId) {
    throw new Error(input.t("pairing.link.errors.identityMismatch"));
  }
  return input.upsertConnectionFromOffer(effectiveOffer, hostname ?? undefined);
}
