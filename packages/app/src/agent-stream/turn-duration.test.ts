import { createInstance } from "i18next";
import { describe, expect, it } from "vitest";
import { en } from "@/i18n/resources/en";
import { zhCN } from "@/i18n/resources/zh-CN";
import { formatTurnDuration } from "./turn-duration";

const i18n = createInstance();
await i18n.init({
  lng: "en",
  resources: { en: { translation: en }, "zh-CN": { translation: zhCN } },
});

describe("turn duration", () => {
  it("keeps compact Chinese footers and localized long units on full ICU", () => {
    const zh = i18n.getFixedT("zh-CN");
    expect(formatTurnDuration(0.5, "zh-CN", "narrow", zh)).toBe("<1ms");
    expect(formatTurnDuration(999.9, "zh-CN", "narrow", zh)).toBe("999ms");
    expect(formatTurnDuration(1000, "zh-CN", "narrow", zh)).toBe("1s");
    expect(formatTurnDuration(75_000, "zh-CN", "narrow", zh)).toBe("1m 15s");
    expect(formatTurnDuration(75_000, "en", "long", i18n.t)).toBe("1 minute 15 seconds");
  });

  it("renders the footer and details when ICU fails at format time", () => {
    const zh = i18n.getFixedT("zh-CN");
    const { prototype } = Intl.NumberFormat;
    const original = Object.getOwnPropertyDescriptor(prototype, "format")!;
    Object.defineProperty(prototype, "format", {
      configurable: true,
      value() {
        throw new TypeError("Internal error. Icu error.");
      },
    });
    try {
      expect(formatTurnDuration(0, "zh-CN", "narrow", zh)).toBe("0s");
      expect(formatTurnDuration(3_660_000, "zh-CN", "narrow", zh)).toBe("1h 1m");
      expect(formatTurnDuration(0.2, "zh-CN", "long", zh)).toBe("<1ms");
      expect(formatTurnDuration(123, "zh-CN", "long", zh)).toBe("123ms");
      expect(formatTurnDuration(75_000, "zh-CN", "long", zh)).toBe("1分钟 15秒");
      expect(formatTurnDuration(3_660_000, "zh-CN", "long", zh)).toBe("1小时 1分钟");
    } finally {
      Object.defineProperty(prototype, "format", original);
    }
  });
});
