import { Fragment, type ComponentProps } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ProviderUsageWindowBar } from "./window-bar";
import type { ProviderUsageWindow } from "./types";

export function ProviderUsageWindows({
  windows,
  showReset = true,
  ...barProps
}: Omit<ComponentProps<typeof ProviderUsageWindowBar>, "window"> & {
  windows: readonly ProviderUsageWindow[];
}) {
  return windows.map((window, index) => (
    <Fragment key={window.id}>
      {window.group && window.group !== windows[index - 1]?.group ? (
        <Text style={styles.group}>{window.group}</Text>
      ) : null}
      <ProviderUsageWindowBar
        {...barProps}
        window={window}
        showReset={Boolean(window.group) || showReset}
      />
    </Fragment>
  ));
}

const styles = StyleSheet.create((theme) => ({
  group: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
}));
