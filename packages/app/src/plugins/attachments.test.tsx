// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineRpc } from "@omp-desktop/plugin";
import { createActivationScope } from "@omp-desktop/plugin/host";
import type { ExternalTextComposerAttachment } from "@/attachments/types";
import { setupPluginClient } from "./context";
import { pluginClientRegistry, type PluginClientInstance } from "./registry";
import { ExternalTextAttachmentFrame, ExternalTextAttachmentPill, usePluginAttachmentPicker } from "./attachments";

vi.mock("react-native", () => ({
  Text: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Pressable: ({ children, onPress, testID, disabled }: { children: React.ReactNode; onPress: () => void; testID: string; disabled: boolean }) => <button data-testid={testID} onClick={onPress} disabled={disabled}>{children}</button>,
}));
vi.mock("react-native-unistyles", () => ({ StyleSheet: { create: () => ({}) }, useUnistyles: () => ({ theme: { colors: { foregroundMuted: "gray" } } }) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./icons", () => ({ resolvePluginIcon: () => () => <svg /> }));
vi.mock("@/runtime/host-runtime", () => ({ getHostRuntimeStore: () => { throw new Error("The attachment picker does not acquire an OMP session"); } }));
vi.mock("@/components/adaptive-modal-sheet", () => ({ AdaptiveModalSheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => visible ? <div>{children}</div> : null }));
vi.mock("@/components/attachment-pill", () => ({
  AttachmentPill: ({ children, onOpen, openAccessibilityLabel }: { children: React.ReactNode; onOpen: () => void; openAccessibilityLabel: string }) => <button aria-label={openAccessibilityLabel} onClick={onOpen}>{children}</button>,
  AttachmentFrame: ({ children, onPress, accessibilityLabel }: { children: React.ReactNode; onPress: () => void; accessibilityLabel: string }) => <button aria-label={accessibilityLabel} onClick={onPress}>{children}</button>,
  AttachmentLabel: ({ title }: { title: string }) => <span>{title}</span>,
}));
vi.mock("@/components/ui/button", () => ({ Button: ({ children }: { children: React.ReactNode }) => <button>{children}</button> }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: () => { throw new Error("This scenario does not open external URLs"); } }));

const instances: PluginClientInstance[] = [];
const resource = { id: "42", identifier: "DOC-42", title: "Saved source document", url: "https://example.com/42", text: "Complete source text\nStill readable after uninstall.", resourceType: "document" };
const search = defineRpc({ name: "search", input: z.object({ query: z.string() }), output: z.object({ items: z.array(z.object({ id: z.string(), identifier: z.string(), title: z.string(), url: z.string(), text: z.string(), resourceType: z.string() })) }) });
const unavailable = (): never => { throw new Error("Unexpected host API access"); };
async function install(hostId: string, owner: "desktop" | "daemon", title: string) {
  const instance = await setupPluginClient({
    activationSource: owner,
    hostId, installation: { id: "same-name", packageId: "fixture", owner, version: "1.0.0", generation: 1, enabled: true, declaredCapabilities: [], grantedCapabilities: [] },
    mode: "active", format: "package", scope: createActivationScope(1),
    services: { getOmp: unavailable, storage: { get: async () => unavailable(), patch: async () => unavailable() }, secrets: { configured: async () => unavailable(), set: async () => unavailable(), delete: async () => unavailable() }, native: { invoke: async () => unavailable(), subscribe: unavailable }, invoke: async (method) => { if (method !== "search") throw new Error("Unknown fixture RPC"); return { items: [resource] }; } },
    setup(ctx) { ctx.addAttachmentSource({ id: "source", title, icon: "Paperclip", pickerTitle: title, searchPlaceholder: "Search", search }); },
  });
  if (!instance) throw new Error("Attachment fixture activation was cancelled");
  instances.push(instance);
  pluginClientRegistry.replace(instance);
  return instance;
}
function Picker({ hostId, draftId, onAttach, onAttachFile }: {
  hostId: string;
  draftId?: string;
  onAttach: (attachment: ExternalTextComposerAttachment) => void;
  onAttachFile?: Parameters<typeof usePluginAttachmentPicker>[0]["onAttachFile"];
}) {
  const { menuItems, picker } = usePluginAttachmentPicker({ hostId, draftId, disabled: false, onAttach, onAttachFile });
  return <>{menuItems.map(item => <button key={item.id} onClick={item.onSelect}>{item.label}</button>)}{picker}</>;
}
afterEach(async () => {
  cleanup();
  await Promise.all(instances.splice(0).map(async instance => { pluginClientRegistry.remove(instance.key, instance.scope); await instance.scope.dispose(); }));
});

describe("external attachment source ownership", () => {
  it("offers this device's sources with only the selected daemon's sources", async () => {
    await install("desktop", "desktop", "Local source");
    await install("host-a", "daemon", "Host A source");
    await install("host-b", "daemon", "Host B source");
    const onAttach = vi.fn();
    const view = render(<Picker hostId="host-b" onAttach={onAttach} />);
    expect(screen.getByRole("button", { name: "Local source" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Host B source" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Host A source" })).toBeNull();
    view.rerender(<Picker hostId="host-a" onAttach={onAttach} />);
    expect(screen.getByRole("button", { name: "Local source" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Host A source" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Host B source" })).toBeNull();
  });
  it("keeps local snapshot identity across host switches and reads it after source removal", async () => {
    const local = await install("desktop", "desktop", "Local source");
    await install("desktop", "daemon", "Daemon named desktop");
    const onAttach = vi.fn<(attachment: ExternalTextComposerAttachment) => void>();
    const view = render(<Picker hostId="desktop" onAttach={onAttach} />);
    fireEvent.click(screen.getByRole("button", { name: "Local source" }));
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-42"));
    await waitFor(() => expect(onAttach).toHaveBeenCalledTimes(1));
    const saved = onAttach.mock.calls[0][0];
    expect(JSON.parse(saved.id)).toEqual(["desktop", "desktop", "same-name", "source", "42"]);
    expect(saved.text).toBe(resource.text);
    view.rerender(<Picker hostId="host-b" onAttach={onAttach} />);
    fireEvent.click(screen.getByRole("button", { name: "Local source" }));
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-42"));
    expect(onAttach.mock.calls[1][0].id).toBe(saved.id);
    view.unmount();
    pluginClientRegistry.remove(local.key, local.scope);
    await local.scope.dispose();
    const draft = render(<ExternalTextAttachmentPill attachment={saved} index={0} disabled={false} onRemove={() => { throw new Error("This scenario does not remove the snapshot"); }} />);
    fireEvent.click(screen.getByRole("button", { name: resource.title }));
    expect(screen.getByText(/Complete source text.*Still readable after uninstall\./)).toBeTruthy();
    draft.unmount();
    render(<ExternalTextAttachmentFrame title={saved.title} text={saved.text} externalResource={saved.externalResource}><span>{saved.title}</span></ExternalTextAttachmentFrame>);
    fireEvent.click(screen.getByRole("button", { name: resource.title }));
    expect(screen.getByText(/Complete source text.*Still readable after uninstall\./)).toBeTruthy();
  });
});

describe("local file attachments", () => {
  const zip = { kind: "file", id: "archive", identifier: "Today", title: "工单.zip", fileName: "工单.zip", size: 5, mimeType: "application/zip" };
  const readFile = defineRpc({
    name: "read-file",
    input: z.object({ id: z.string(), offset: z.number(), size: z.number() }),
    output: z.object({ data: z.string() }),
  });
  const list = defineRpc({ name: "archive-list", input: z.object({ query: z.string() }), output: z.object({ items: z.array(z.unknown()) }) });
  async function installZipSource(load: () => Promise<{ data: string }>) {
    const instance = await setupPluginClient({
      activationSource: "desktop",
      hostId: "desktop", installation: { id: "zip", packageId: "zip", owner: "desktop", version: "1.0.0", generation: 1, enabled: true, declaredCapabilities: [], grantedCapabilities: [] },
      mode: "active", format: "package", scope: createActivationScope(1),
      services: { getOmp: unavailable, storage: { get: async () => unavailable(), patch: async () => unavailable() }, secrets: { configured: async () => unavailable(), set: async () => unavailable(), delete: async () => unavailable() }, native: { invoke: async () => unavailable(), subscribe: unavailable },
        invoke: async (method) => {
          if (method === "archive-list") return { items: [zip] };
          if (method === "read-file") return load();
          throw new Error(`Unknown fixture RPC: ${method}`);
        },
      },
      setup(ctx) { ctx.addAttachmentSource({ id: "zip", title: "聊天记录", icon: "Archive", pickerTitle: "聊天记录", searchPlaceholder: "Search", search: list, readFile }); },
    });
    if (!instance) throw new Error("Attachment fixture activation was cancelled");
    instances.push(instance);
    pluginClientRegistry.replace(instance);
  }

  it("opens only the selected archive and refuses incomplete bytes", async () => {
    const load = vi.fn().mockResolvedValueOnce({ data: "UEsDBA==" }).mockResolvedValueOnce({ data: "UEsDBP8=" });
    await installZipSource(load);
    const onAttachFile = vi.fn(async () => {});
    render(<Picker hostId="host-a" draftId="a" onAttach={unavailable} onAttachFile={onAttachFile} />);
    fireEvent.click(screen.getByRole("button", { name: "聊天记录" }));
    const item = await screen.findByTestId("plugin-attachment-result-archive");
    expect(load).not.toHaveBeenCalled();
    fireEvent.click(item);
    expect(await screen.findByText("Plugin file is incomplete.")).toBeTruthy();
    expect(onAttachFile).not.toHaveBeenCalled();
    fireEvent.click(item);
    await waitFor(() => expect(onAttachFile).toHaveBeenCalledWith({
      fileName: "工单.zip", mimeType: "application/zip", bytes: new Uint8Array([0x50, 0x4b, 3, 4, 255]),
    }, expect.any(AbortSignal)));
  });

  it("does not attach a delayed read to a different conversation on the same host", async () => {
    const { promise, resolve } = Promise.withResolvers<{ data: string }>();
    const load = vi.fn(() => promise);
    await installZipSource(load);
    const onAttachFile = vi.fn(async () => {});
    const view = render(<Picker hostId="host-a" draftId="a" onAttach={unavailable} onAttachFile={onAttachFile} />);
    fireEvent.click(screen.getByRole("button", { name: "聊天记录" }));
    fireEvent.click(await screen.findByTestId("plugin-attachment-result-archive"));
    await waitFor(() => expect(load).toHaveBeenCalledOnce());
    view.rerender(<Picker hostId="host-a" draftId="b" onAttach={unavailable} onAttachFile={onAttachFile} />);
    await act(async () => { resolve({ data: "UEsDBP8=" }); });
    expect(onAttachFile).not.toHaveBeenCalled();
    expect(screen.queryByTestId("plugin-attachment-result-archive")).toBeNull();
  });
});
