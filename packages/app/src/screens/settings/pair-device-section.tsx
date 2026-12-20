import { useCallback, useMemo, useState } from "react";
import { Image, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import * as Clipboard from "expo-clipboard";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { StyleSheet } from "react-native-unistyles";
import type {
  DaemonGetPairingOfferResponse,
  ServerInfoStatusPayload,
} from "@omp-desktop/protocol/messages";
import {
  AdaptiveModalSheet,
  AdaptiveTextInput,
  type SheetHeader,
} from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/alert";
import { useFetchQuery } from "@/data/query";
import { daemonPairingOfferQueryKey } from "@/data/daemon-pairing";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";
import { SettingsSection } from "./settings-section";

export function PairDeviceSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const handleOpen = useCallback(() => setVisible(true), []);
  const handleClose = useCallback(() => setVisible(false), []);
  const header = useMemo<SheetHeader>(
    () => ({ title: t("openProject.tiles.pairDevice.title") }),
    [t],
  );
  return (
    <SettingsSection title={t("openProject.tiles.pairDevice.title")}>
      <Button variant="outline" onPress={handleOpen} testID="settings-pair-device">
        {t("openProject.tiles.pairDevice.title")}
      </Button>
      {visible ? (
        <AdaptiveModalSheet
          visible
          header={header}
          onClose={handleClose}
          sizeContentToCurrentSnapPoint
          testID="pair-device-modal"
        >
          <PairDeviceOffer serverId={serverId} />
        </AdaptiveModalSheet>
      ) : null}
    </SettingsSection>
  );
}

type RelayAction = "enable" | "disable" | "rotate";

function PairDeviceOffer({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const { patchConfig } = useDaemonConfig(serverId);
  const features = useSessionStore((state) => state.sessions[serverId]?.serverInfo?.features);
  const queryClient = useQueryClient();
  const queryKey = daemonPairingOfferQueryKey(serverId);
  const supportsPairing = features?.daemonStatusRpc === true;
  const pairing = useFetchQuery({
    queryKey,
    queryFn: async () => {
      if (!client) throw new Error(t("workspace.terminal.hostDisconnected"));
      return client.getDaemonPairingOffer({ qrFormat: "png" });
    },
    enabled: isConnected && supportsPairing,
    dataShape: "value",
    staleTimeMs: 0,
    gcTime: 0,
    retry: false,
  });
  const change = useMutation({
    gcTime: 0,
    mutationFn: async (action: RelayAction) => {
      if (!isConnected || !client) throw new Error(t("workspace.terminal.hostDisconnected"));
      if (action === "rotate") {
        return client.rotateDaemonPairingOffer({ qrFormat: "png" });
      }
      const config = await patchConfig({ relay: { enabled: action === "enable" } });
      if (!config) throw new Error(t("workspace.terminal.hostDisconnected"));
      return null;
    },
    onSettled: async (offer) => {
      if (offer) {
        queryClient.setQueryData(queryKey, offer);
      } else {
        // A config push may already be refreshing the offer. Also reconcile ambiguous RPC failures.
        await pairing.refetch({ cancelRefetch: false });
      }
    },
  });
  const enabled = pairing.data?.relayEnabled;
  const busy = change.isPending || pairing.isFetching;
  const handleToggle = useCallback(async () => {
    if (enabled) {
      const confirmed = await confirmDialog({
        title: t("pairing.device.disableTitle"),
        message: t("pairing.device.disableMessage"),
        confirmLabel: t("pairing.device.disableRelay"),
        destructive: true,
      });
      if (!confirmed) return;
    }
    change.mutate(enabled ? "disable" : "enable");
  }, [change, enabled, t]);
  const handleRotate = useCallback(async () => {
    const confirmed = await confirmDialog({
      title: t("pairing.device.rotateTitle"),
      message: t("pairing.device.rotateMessage"),
      confirmLabel: t("pairing.device.rotate"),
      destructive: true,
    });
    if (confirmed) change.mutate("rotate");
  }, [change, t]);
  const handleRetry = useCallback(() => {
    void pairing.refetch();
  }, [pairing]);

  if (!isConnected || !client)
    return <Alert variant="error" description={t("workspace.terminal.hostDisconnected")} />;
  if (!supportsPairing)
    return <Alert variant="warning" description={t("pairing.device.updateRequired")} />;
  if (pairing.isPending) return <Text style={styles.text}>{t("pairing.device.loadingOffer")}</Text>;
  if (pairing.error) {
    return (
      <Alert
        variant="error"
        title={t("pairing.device.failedToLoadOffer")}
        description={pairing.error.message}
      >
        <Button onPress={handleRetry} disabled={busy} testID="pair-device-retry">
          {t("pairing.device.retry")}
        </Button>
      </Alert>
    );
  }
  return (
    <View style={styles.content}>
      <RelayControls
        features={features}
        enabled={pairing.data.relayEnabled}
        busy={busy}
        pending={change.isPending ? change.variables : undefined}
        onToggle={handleToggle}
        onRotate={handleRotate}
      />
      {change.error ? (
        <Alert variant="error" description={change.error.message} testID="pair-device-error" />
      ) : null}
      {!busy && change.data?.url === pairing.data.url ? (
        <Alert
          variant="success"
          description={t(enabled ? "pairing.device.rotated" : "pairing.device.rotatedOff")}
          testID="pair-device-rotated"
        />
      ) : null}
      <PairingDetails busy={busy} offer={pairing.data} onRetry={handleRetry} />
    </View>
  );
}

function PairingDetails({
  busy,
  offer,
  onRetry,
}: {
  busy: boolean;
  offer: DaemonGetPairingOfferResponse["payload"];
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  if (busy) return <Text style={styles.text}>{t("pairing.device.loadingOffer")}</Text>;
  if (!offer.relayEnabled) {
    return <Text style={styles.text}>{t("pairing.device.enableDescription")}</Text>;
  }
  if (offer.url) {
    return <PairDeviceLink key={offer.url} url={offer.url} qrDataUrl={offer.qrDataUrl} />;
  }
  return (
    <Alert variant="warning" description={t("pairing.device.unavailable")}>
      <Button onPress={onRetry} testID="pair-device-retry">
        {t("pairing.device.retry")}
      </Button>
    </Alert>
  );
}

function RelayControls({
  features,
  enabled,
  busy,
  pending,
  onToggle,
  onRotate,
}: {
  features: NonNullable<ServerInfoStatusPayload["features"]>;
  enabled: boolean;
  busy: boolean;
  pending?: RelayAction;
  onToggle: () => void;
  onRotate: () => void;
}) {
  const { t } = useTranslation();
  const canToggle = features.relayConfig === true && features.relayEnabledMutable !== false;
  const rotation = features.relayPairingRotation;
  return (
    <View style={styles.content}>
      <View style={styles.controls}>
        <Text style={styles.status} testID="pair-device-relay-status">
          {t(enabled ? "pairing.device.relayEnabled" : "pairing.device.relayDisabled")}
        </Text>
        {canToggle ? (
          <Button
            variant={enabled ? "outline" : "default"}
            size="sm"
            onPress={onToggle}
            disabled={busy}
            loading={pending === "enable" || pending === "disable"}
            testID={enabled ? "pair-device-disable-relay" : "pair-device-enable-relay"}
          >
            {t(enabled ? "pairing.device.disableRelay" : "pairing.device.enableRelay")}
          </Button>
        ) : null}
        {rotation === true ? (
          <Button
            variant="outline"
            size="sm"
            onPress={onRotate}
            disabled={busy}
            loading={pending === "rotate"}
            testID="pair-device-rotate"
          >
            {t("pairing.device.rotate")}
          </Button>
        ) : null}
      </View>
      {features.relayEnabledMutable === false ? (
        <Alert
          variant="info"
          description={t("pairing.device.locked")}
          testID="pair-device-locked"
        />
      ) : null}
      {features.relayConfig !== true || rotation === undefined ? (
        <Alert variant="warning" description={t("pairing.device.updateRequired")} />
      ) : null}
      {rotation === false ? (
        <Alert
          variant="info"
          description={t("pairing.device.localOnly", {
            command: "omp-desktop daemon pair --rotate",
          })}
          testID="pair-device-local-only"
        />
      ) : null}
    </View>
  );
}

function PairDeviceLink({ url, qrDataUrl }: { url: string; qrDataUrl?: string | null }) {
  const { t } = useTranslation();
  const [qrFailed, setQrFailed] = useState(false);
  const qrSource = useMemo(
    () => (qrDataUrl?.startsWith("data:image/png;base64,") ? { uri: qrDataUrl } : null),
    [qrDataUrl],
  );
  const copyLink = useMutation({
    mutationFn: async () => {
      if (!(await Clipboard.setStringAsync(url))) {
        throw new Error(t("workspace.tabs.toasts.copyFailed"));
      }
    },
  });
  const handleCopy = useCallback(() => copyLink.mutate(), [copyLink]);
  const handleQrError = useCallback(() => setQrFailed(true), []);
  return (
    <View style={styles.content} testID="pair-device-content">
      <Text style={styles.text}>{t("pairing.device.hint")}</Text>
      {!qrFailed && qrSource ? (
        <Image
          source={qrSource}
          style={styles.qr}
          resizeMode="contain"
          accessibilityLabel={t("pairing.device.qrAccessibility")}
          onError={handleQrError}
          testID="pair-device-qr"
        />
      ) : (
        <Text style={styles.text}>{t("pairing.device.qrUnavailable")}</Text>
      )}
      <AdaptiveTextInput
        initialValue={url}
        resetKey={url}
        readOnly
        selectTextOnFocus
        style={styles.input}
        accessibilityLabel={t("pairing.link.label")}
        testID="pair-device-link"
      />
      <Button
        variant="default"
        onPress={handleCopy}
        loading={copyLink.isPending}
        testID="pair-device-copy-link"
      >
        {t(copyLink.isSuccess ? "pairing.device.copied" : "pairing.device.copy")}
      </Button>
      {copyLink.error ? <Alert variant="error" description={copyLink.error.message} /> : null}
      <Alert variant="warning" description={t("pairing.device.securityWarning")} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[3] },
  controls: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  status: {
    flexGrow: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  qr: { width: "100%", maxWidth: 248, aspectRatio: 1, alignSelf: "center" },
  text: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base },
  input: {
    minWidth: 0,
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    color: theme.colors.foreground,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
}));
