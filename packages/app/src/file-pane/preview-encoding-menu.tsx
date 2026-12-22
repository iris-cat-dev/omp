import { useMemo } from "react";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DropdownTrigger } from "@/components/ui/dropdown-trigger";
import {
  canDecodeLegacyText,
  legacyTextEncodings,
  type LegacyTextEncoding,
} from "./text-preview-encoding";

export function PreviewEncodingMenu({
  encoding,
  onSelect,
  disabled,
}: {
  encoding: LegacyTextEncoding | null;
  onSelect(encoding: LegacyTextEncoding | null): void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const options = useMemo(() => {
    const legacy = (Object.keys(legacyTextEncodings) as LegacyTextEncoding[]).filter(
      canDecodeLegacyText,
    );
    return [
      { id: "auto", label: t("filePreviewEncoding.automatic"), select: () => onSelect(null) },
      ...legacy.map((id) => ({
        id,
        label: legacyTextEncodings[id],
        select: () => onSelect(id),
      })),
    ];
  }, [onSelect, t]);
  if (options.length === 1) return null;
  const title = t("filePreviewEncoding.open");
  const label = encoding
    ? t("filePreviewEncoding.readOnly", { encoding: legacyTextEncodings[encoding] })
    : title;
  return (
    <DropdownMenu compactMode="sheet">
      <DropdownTrigger
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={disabled}
        style={styles.trigger}
      >
        <Text style={styles.label}>{label}</Text>
      </DropdownTrigger>
      <DropdownMenuContent align="end" sheetTitle={title} minWidth={180}>
        {options.map(({ id, label: optionLabel, select }) => (
          <DropdownMenuItem key={id} onSelect={select}>
            {optionLabel}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  trigger: { paddingHorizontal: theme.spacing[2], paddingVertical: theme.spacing[1] },
  label: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
