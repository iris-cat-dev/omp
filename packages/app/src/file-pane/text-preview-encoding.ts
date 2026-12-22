export const legacyTextEncodings = {
  gb18030: "GBK / GB18030",
  big5: "Big5",
  shift_jis: "Shift JIS",
  "windows-1252": "Windows-1252",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
} as const;

export type LegacyTextEncoding = keyof typeof legacyTextEncodings;

function createDecoder(encoding: LegacyTextEncoding | "utf-8"): TextDecoder | null {
  try {
    const decoder = new TextDecoder(encoding, { fatal: true });
    // Some native runtimes have a UTF-8-only shim that silently ignores the label.
    return decoder.encoding === encoding ? decoder : null;
  } catch {
    return null;
  }
}

export function canDecodeLegacyText(encoding: LegacyTextEncoding): boolean {
  return createDecoder(encoding) !== null;
}

export function utf16BomEncoding(bytes: Uint8Array): LegacyTextEncoding | null {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    // The UTF-32 LE signature starts with the same two bytes.
    return bytes[2] === 0 && bytes[3] === 0 ? null : "utf-16le";
  }
  return null;
}

// Permit file whitespace but reject binary controls and a reversed UTF-16 BOM.
// eslint-disable-next-line no-control-regex
const nonTextCharacters = /[\x00-\x08\x0e-\x1f\x7f-\x9f\ufffe]/;

export function decodePreviewText(
  bytes: Uint8Array,
  encoding: LegacyTextEncoding | "utf-8",
  partial = false,
): string | null {
  const decoder = createDecoder(encoding);
  if (!decoder) return null;
  try {
    const text = decoder.decode(bytes, { stream: partial });
    return nonTextCharacters.test(text) ? null : text;
  } catch {
    return null;
  }
}
