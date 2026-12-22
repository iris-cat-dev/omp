import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writePrivateFileAtomicSync } from "./private-files.js";

type Decision = "approved" | "cancelled";
const KEY_FILE = "browser-script-approval.key";

function sign(key: Buffer, requestId: string, decision: Decision): string {
  return createHmac("sha256", key).update(`${requestId}:${decision}`).digest("hex");
}

/** The Desktop main process can sign a single decision; the key never crosses IPC or WebSocket. */
export async function signDesktopBrowserApproval(
  paseoHome: string,
  requestId: string,
  decision: Decision,
): Promise<string> {
  const key = await readFile(join(paseoHome, KEY_FILE));
  if (key.length !== 32) throw new Error("Invalid local browser script approval key");
  return sign(key, requestId, decision);
}

export class BrowserScriptApprovalKey {
  private key?: Buffer;

  constructor(private readonly paseoHome: string) {}

  prepare(): void {
    if (this.key) return;
    const key = randomBytes(32);
    writePrivateFileAtomicSync(join(this.paseoHome, KEY_FILE), key);
    this.key = key;
  }

  verify(requestId: string, decision: Decision, proof?: string): boolean {
    return (
      this.key !== undefined &&
      proof !== undefined &&
      /^[a-f0-9]{64}$/u.test(proof) &&
      timingSafeEqual(
        Buffer.from(proof, "hex"),
        Buffer.from(sign(this.key, requestId, decision), "hex"),
      )
    );
  }
}
