import type { TFunction } from "i18next";
import { formatDuration } from "@/utils/time";

type UnitDisplay = "narrow" | "long";
type DurationUnit = "hour" | "minute" | "second" | "millisecond";

const formatters = new Map<string, Intl.NumberFormat | null>();

function formatUnit(
  count: number,
  unit: DurationUnit,
  locale: string,
  unitDisplay: UnitDisplay,
  t: TFunction,
): string {
  const key = `${locale}:${unitDisplay}:${unit}`;
  let formatter = formatters.get(key);
  if (formatter !== null) {
    try {
      if (!formatter) {
        formatter = new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay });
        formatters.set(key, formatter);
      }
      return formatter.format(count);
    } catch (error) {
      // mini-electron can construct the formatter but throw an ICU TypeError on format().
      if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
      formatters.set(key, null);
    }
  }
  return unit === "millisecond"
    ? `${count}ms`
    : t(`agentStream.turnMetadata.duration.${unit}`, { count });
}

export function formatTurnDuration(
  ms: number,
  locale: string,
  unitDisplay: UnitDisplay,
  t: TFunction,
): string {
  // Chinese footers use the same compact h/m/s labels as English.
  const compact = unitDisplay === "narrow" && (locale === "en" || locale.startsWith("zh"));
  if (ms > 0 && ms < 1000) {
    const count = Math.max(1, Math.floor(ms));
    const label = compact ? `${count}ms` : formatUnit(count, "millisecond", locale, unitDisplay, t);
    return ms < 1 ? `<${label}` : label;
  }
  if (compact) return formatDuration(ms);
  return formatDuration(ms, (count, unit) => formatUnit(count, unit, locale, unitDisplay, t));
}
