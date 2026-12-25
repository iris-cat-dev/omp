import { Download } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { Pressable, Text } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { paneContentToolbarIconButtonStyle } from "@/components/ui/pane-content-toolbar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { Theme } from "@/styles/theme";

const ThemedDownload = withUnistyles(Download);
const iconColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export function SaveLocalButton({ onPress }: { onPress: () => void }) {
  const { t } = useTranslation();
  const label = t("workspace.fileActions.saveAsLocal");
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          onPress={onPress}
          style={paneContentToolbarIconButtonStyle}
        >
          <ThemedDownload size={14} uniProps={iconColor} />
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <Text style={styles.tooltip}>{label}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create((theme) => ({
  tooltip: { fontSize: theme.fontSize.sm, color: theme.colors.foreground },
}));
