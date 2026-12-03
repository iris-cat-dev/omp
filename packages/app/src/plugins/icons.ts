import type { LucideIcon } from "lucide-react-native";
import { getLoadedPluginIcons } from "./icons-store";

export function resolvePluginIcon(name: string): LucideIcon {
  const icons = getLoadedPluginIcons();
  if (!icons) {
    throw new Error(`Plugin icons have not been loaded yet: ${name}`);
  }
  const key = name.includes("-")
    ? name
        .split("-")
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join("")
    : name;
  const candidate: unknown = Reflect.get(icons, key);
  if (
    typeof candidate === "function" ||
    (typeof candidate === "object" && candidate !== null && "$$typeof" in candidate)
  ) {
    return candidate as LucideIcon;
  }
  throw new Error(`Unknown Lucide icon: ${name}`);
}
