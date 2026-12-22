import { afterEach, expect, it, vi } from "vitest";
import {
  LocalModelStreamFrameSchema,
  type LocalModelStreamFrame,
} from "@omp-desktop/protocol/local-models";
import { LocalModelStream } from "./local-model-stream";

function fixture() {
  const frames: LocalModelStreamFrame[] = [];
  const stream = new LocalModelStream((frame) =>
    frames.push(LocalModelStreamFrameSchema.parse(frame)),
  );
  const chunk = (data: string) => stream.push({ type: "chunk", data });
  const text = () => frames.map((frame) => (frame.type === "chunk" ? frame.data : "")).join("");
  return { stream, frames, chunk, text };
}

function delta(type: string, contentIndex: number, delta: string, text: string) {
  return `data: ${JSON.stringify({ type, contentIndex, delta, partial: { text } })}\n\n`;
}

afterEach(() => {
  vi.useRealTimers();
});

it.each(["text_delta", "thinking_delta", "toolcall_delta"])(
  "merges fragmented %s with the latest partial before a terminal event",
  (type) => {
    const { stream, frames, chunk, text } = fixture();
    const terminal = 'data: {"type":"done","message":{"content":[]}}\n\ndata: [DONE]\n\n';
    const first = delta(type, 0, "你", "你");
    chunk(first.slice(0, -1));
    chunk(first.slice(-1) + delta(type, 0, "好", "你好") + terminal);
    stream.push({ type: "end" });
    expect(text()).toBe(delta(type, 0, "你好", "你好") + terminal);
    expect(frames.at(-1)?.type).toBe("end");
  },
);

it("preserves block boundaries, unknown fields, comments and incomplete tails", () => {
  const { stream, text, chunk } = fixture();
  const first = delta("text_delta", 0, "a", "a");
  const extended = first.replace('{"type"', '{"extra":1,"type"');
  const raw =
    first +
    extended +
    first +
    delta("text_delta", 1, "b", "b") +
    delta("thinking_delta", 1, "c", "c") +
    ": keepalive\n\ndata: {";
  chunk(raw);
  stream.push({ type: "end" });
  expect(text()).toBe(raw);
});

it("does not starve a continuous stream or emit a cancelled request's pending data", () => {
  vi.useFakeTimers();
  const live = fixture();
  const cancelled = fixture();
  for (let i = 0; i < 3; i++) {
    live.chunk(delta("text_delta", 0, "a", "a".repeat(i + 1)));
    if (i < 2) cancelled.chunk(delta("text_delta", 0, "b", "b".repeat(i + 1)));
    vi.advanceTimersByTime(150);
    if (i === 1) cancelled.stream.cancel();
  }
  expect(live.text()).toBe(delta("text_delta", 0, "aaa", "aaa"));
  vi.runAllTimers();
  expect(cancelled.text()).toBe("");
});

it("splits oversized Unicode data at transport-safe boundaries", () => {
  const { frames, chunk } = fixture();
  const raw = "a".repeat(128 * 1024 - 1) + "𐐷\n\n";
  chunk(raw.slice(0, 50000));
  chunk(raw.slice(50000));
  expect(
    frames
      .map((f) =>
        f.type === "chunk" ? new TextDecoder().decode(new TextEncoder().encode(f.data)) : "",
      )
      .join(""),
  ).toBe(raw);
});
