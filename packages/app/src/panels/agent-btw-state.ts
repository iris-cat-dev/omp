import type { AgentBtwEvent, AgentBtwRecord } from "@omp-desktop/protocol/agent-btw";

export function parseBtwQuestion(text: string): string | null {
  const match = /^\/btw(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return match ? (match[1]?.trim() ?? "") : null;
}

export function latestBtwTurn(record: AgentBtwRecord) {
  return record.followUps?.at(-1) ?? record;
}

function isNewerSnapshot(current: AgentBtwRecord, incoming: AgentBtwRecord): boolean {
  const currentIndex = current.followUps?.length ?? 0;
  const incomingIndex = incoming.followUps?.length ?? 0;
  if (incomingIndex !== currentIndex) return incomingIndex > currentIndex;
  const currentTurn = latestBtwTurn(current);
  const incomingTurn = latestBtwTurn(incoming);
  if (incomingTurn.updatedAt < currentTurn.updatedAt) return false;
  // Replayed starts cannot overwrite a partial history response or a final frame.
  return (
    incomingTurn.status !== "running" ||
    (currentTurn.status === "running" && incomingTurn.answer.length >= currentTurn.answer.length)
  );
}

export function applyBtwEvent(
  records: AgentBtwRecord[],
  event: Exclude<AgentBtwEvent, { type: "notice" }>,
): AgentBtwRecord[] {
  const id = event.type === "record" ? event.record.id : event.recordId;
  const index = records.findIndex((record) => record.id === id);
  const current = records[index];
  if (!current) {
    if (event.type !== "record") return records;
    const insertion = records.findIndex((record) => record.createdAt <= event.record.createdAt);
    return insertion < 0
      ? [...records, event.record]
      : records.toSpliced(insertion, 0, event.record);
  }

  if (event.type === "record") {
    return isNewerSnapshot(current, event.record) ? records.with(index, event.record) : records;
  }

  const turnIndex = current.followUps?.length ?? 0;
  const turn = latestBtwTurn(current);

  if (turn.status !== "running" || event.turnIndex !== turnIndex) return records;
  const overlap = turn.answer.length - event.offset;
  if (overlap < 0 || overlap >= event.delta.length) return records;
  if (overlap > 0 && !turn.answer.endsWith(event.delta.slice(0, overlap))) return records;
  const answer = turn.answer + event.delta.slice(overlap);
  if (current.followUps?.length) {
    return records.with(index, {
      ...current,
      followUps: current.followUps.with(turnIndex - 1, { ...turn, answer }),
    });
  }
  return records.with(index, { ...current, answer });
}
