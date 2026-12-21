import type { LocalModelStreamFrame } from "@omp-desktop/protocol/local-models";

const MAX_CHUNK = 128 * 1024;
const MAX_BUFFERED_EVENT = 2 * 1024 * 1024;

type Delta = {
  type: "text_delta" | "thinking_delta" | "toolcall_delta";
  contentIndex: number;
  delta: string;
  partial: object;
};

// Only the native gateway's single-line data events can be combined. Preserve
// extensions, comments, terminal events and unfamiliar wire formats verbatim.
function parseDelta(raw: string): Delta | null {
  if (!raw.startsWith("data: {")) return null;
  let value: Delta;
  try {
    value = JSON.parse(raw.slice(6));
  } catch {
    return null;
  }
  if (
    !["text_delta", "thinking_delta", "toolcall_delta"].includes(value.type) ||
    !Number.isInteger(value.contentIndex) ||
    typeof value.delta !== "string" ||
    !value.partial ||
    typeof value.partial !== "object" ||
    Object.keys(value).length !== 4
  )
    return null;
  return value;
}

/** One pi-native SSE response. Each delta carries a cumulative partial message;
 * forwarding every snapshot can put minutes of data ahead of relay heartbeats. */
export class LocalModelStream {
  private tail = "";
  private pending: Delta | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private passthrough = false;

  constructor(private readonly send: (frame: LocalModelStreamFrame) => void) {}

  push(frame: LocalModelStreamFrame): void {
    if (this.passthrough) return this.send(frame);
    if (frame.type !== "chunk") {
      if (frame.type === "error") this.cancel();
      else this.flush();
      this.send(frame);
      return;
    }
    this.tail += frame.data;
    let start = 0;
    for (;;) {
      const end = this.tail.indexOf("\n\n", start);
      if (end < 0) break;
      this.event(this.tail.slice(start, end + 2));
      start = end + 2;
    }
    this.tail = this.tail.slice(start);
    if (this.tail.length > MAX_BUFFERED_EVENT || this.tail.includes("\r\n")) {
      this.passthrough = true;
      this.flush();
    }
  }

  private event(raw: string): void {
    const next = parseDelta(raw);
    if (!next) {
      this.flushDelta();
      this.write(raw);
      return;
    }
    if (this.pending) {
      if (this.pending.type === next.type && this.pending.contentIndex === next.contentIndex)
        next.delta = this.pending.delta + next.delta;
      else this.flushDelta();
    }
    this.pending = next;
    // Set a deadline on the first delta, not a debounce that can starve long turns.
    if (this.timer === undefined) {
      const delay = Math.min(4000, Math.max(400, Math.ceil(raw.length / 12)));
      this.timer = setTimeout(() => this.flushDelta(), delay);
    }
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = null;
    this.tail = "";
  }

  private flushDelta(): void {
    if (!this.pending) return;
    const data = `data: ${JSON.stringify(this.pending)}\n\n`;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = null;
    this.write(data);
  }

  private flush(): void {
    this.flushDelta();
    this.write(this.tail);
    this.tail = "";
  }

  private write(data: string): void {
    for (let start = 0; start < data.length; ) {
      let end = Math.min(start + MAX_CHUNK, data.length);
      const last = data.charCodeAt(end - 1);
      if (end < data.length && last >= 0xd800 && last <= 0xdbff) end--;
      this.send({ type: "chunk", data: data.slice(start, end) });
      start = end;
    }
  }
}
