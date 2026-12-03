let loadedIcons: Record<string, unknown> | null = null;

export function getLoadedPluginIcons(): Record<string, unknown> | null {
  return loadedIcons;
}

export function setLoadedPluginIcons(icons: Record<string, unknown>): void {
  loadedIcons = icons;
}
