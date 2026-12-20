import { router, type Href } from "expo-router";
import { navigateToLastWorkspace } from "@/stores/navigation-active-workspace-store";
import {
  buildOpenProjectRoute,
  buildProjectSettingsRoute,
  buildProjectsSettingsRoute,
  buildSettingsHostSectionRoute,
  buildSettingsRoute,
  type HostSectionSlug,
  type SettingsSectionSlug,
} from "@/utils/host-routes";

export type SettingsView =
  | { kind: "root" }
  | { kind: "section"; section: SettingsSectionSlug }
  | { kind: "host"; serverId: string; section: HostSectionSlug }
  | { kind: "project"; serverId: string; projectId: string };

export function getSettingsHostSwitchRoute(view: SettingsView, serverId: string) {
  if (view.kind === "project") {
    // Project IDs belong to their host and cannot be carried across hosts.
    return buildProjectsSettingsRoute(serverId);
  }
  if (view.kind === "host") {
    return buildSettingsHostSectionRoute(serverId, view.section);
  }
  return null;
}

export function openHostOverview(serverId: string): void {
  router.push(buildSettingsHostSectionRoute(serverId, "host"));
}

export function openProjectSettings(serverId: string, projectId: string): void {
  router.push(buildProjectSettingsRoute(serverId, projectId));
}

export function returnFromSettings(view: SettingsView): void {
  if (view.kind === "root") {
    if (!navigateToLastWorkspace()) {
      // Pop back to the existing chooser, or replace settings if opened directly.
      router.dismissTo(buildOpenProjectRoute());
    }
    return;
  }

  const parent =
    view.kind === "project" ? buildProjectsSettingsRoute(view.serverId) : buildSettingsRoute();
  router.dismissTo(parent as Href);
}
