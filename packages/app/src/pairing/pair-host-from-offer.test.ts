import { createInstance } from "i18next";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { en } from "@/i18n/resources/en";
import { pairHostFromOffer } from "./pair-host-from-offer";

const probe = vi.hoisted(() => vi.fn());
vi.mock("@/utils/test-daemon-connection", () => ({ connectToDaemon: probe }));

const i18n = createInstance();
beforeAll(async () => {
  await i18n.init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
});

function pair(configuredRelayAddress: string, endpoint = "relay.example.com:443") {
  return pairHostFromOffer({
    t: i18n.t,
    offer: { v: 2, serverId: "host", daemonPublicKeyB64: "pk", relay: { endpoint } },
    configuredRelayAddress,
    upsertConnectionFromOffer: async () => {
      throw new Error("Storage unavailable");
    },
  });
}

describe("Relay pairing failures", () => {
  it.each([
    ["", "relay.example.com:443", ["wss://relay.example.com:443"]],
    ["wss://relay.example.com/ws", "RELAY.example.com:443", ["wss://relay.example.com:443"]],
    ["wss://[::1]", "[0:0:0:0:0:0:0:1]:443", ["wss://[::1]:443"]],
    [
      "ws://relay.example.com:443",
      "relay.example.com:443",
      ["ws://relay.example.com:443", "wss://relay.example.com:443"],
    ],
    [
      "wss://relay.example.com:8443",
      "relay.example.com:443",
      ["wss://relay.example.com:8443", "wss://relay.example.com:443"],
    ],
    [
      "wss://other.example.com",
      "relay.example.com:443",
      ["wss://other.example.com:443", "wss://relay.example.com:443"],
    ],
  ] as const)(
    "compares %s with %s and preserves the transport detail",
    async (configured, endpoint, addresses) => {
      const detail = "Transport closed (code 1006)";
      probe.mockRejectedValueOnce(new Error(detail));
      const error = await pair(configured, endpoint).catch((reason: Error) => reason);
      if (!(error instanceof Error)) throw new Error("Expected pairing to fail");
      expect(error.message).toContain(detail);
      expect(error.message.match(/wss?:\/\/\S+:\d+/g)).toEqual(addresses);
    },
  );

  it("does not diagnose identity or storage failures as connection failures", async () => {
    const client = { close: async () => {} };
    probe.mockResolvedValueOnce({ client, serverId: "other" });
    await expect(pair("")).rejects.toMatchObject({
      message: en.pairing.link.errors.identityMismatch,
    });
    probe.mockResolvedValueOnce({ client, serverId: "host" });
    await expect(pair("")).rejects.toMatchObject({ message: "Storage unavailable" });
  });
});
