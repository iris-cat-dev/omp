import { lazy, Suspense } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { SettingsView } from "@/navigation/settings-navigation";

// Cold-start bundle split: keep SettingsScreen and provider model catalogs off the initial route.
const SettingsScreen = lazy(() => import("@/screens/settings-screen"));

export function LazySettingsScreen({ view }: { view: SettingsView }) {
  return (
    <Suspense fallback={<View style={styles.fallback} />}>
      <SettingsScreen view={view} />
    </Suspense>
  );
}

const styles = StyleSheet.create((theme) => ({
  fallback: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
}));
