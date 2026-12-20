import type { QRCodeToStringOptionsOther } from "qrcode";

const BLACK_ON_WHITE = "\u001b[47m\u001b[30m";
const RESET_COLORS = "\u001b[0m";

type QrCodeModule = typeof import("qrcode");
let qrCodeModulePromise: Promise<QrCodeModule> | null = null;
function loadQrCodeModule(): Promise<QrCodeModule> {
  // Cold-start deferral: load qrcode only when rendering a terminal pairing QR code.
  qrCodeModulePromise ??= import("qrcode");
  return qrCodeModulePromise;
}

export async function renderPairingQr(url: string): Promise<string> {
  const QRCode = await loadQrCodeModule();
  const utf8Options: QRCodeToStringOptionsOther = {
    type: "utf8",
    margin: 4,
  };

  const qr = await QRCode.toString(url, utf8Options);
  return qr
    .split("\n")
    .map((line) => `${BLACK_ON_WHITE}${line}${RESET_COLORS}`)
    .join("\n");
}

export async function renderPairingQrDataUrl(url: string): Promise<string> {
  const QRCode = await loadQrCodeModule();
  return QRCode.toDataURL(url, { margin: 4, scale: 6 });
}
