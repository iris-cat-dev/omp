import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  TEAM_USER_SENDER_ID,
  type TeamActivity,
  type TeamNote,
  type TeamView,
} from "@omp-desktop/protocol/agent-team";
import { toErrorMessage } from "@/utils/error-messages";

type ReadActivity = (cycle: number, after?: number) => Promise<TeamActivity>;

export interface TeamActivityState {
  data?: TeamActivity | null;
  error?: string | null;
  unread: number;
  notesChanged: boolean;
  markRead: () => void;
  markNotesRead: () => void;
  retry: () => void;
  onActivity: (page: TeamActivity) => void;
}

function sameNotes(a: TeamNote[], b: TeamNote[]) {
  return (
    a.length === b.length &&
    a.every((note, i) => note.key === b[i].key && note.value === b[i].value)
  );
}

// Live activity belongs to the lead pane, not the sheet. Historical cycles use a
// separate instance so navigating history never acknowledges live messages.
export function useTeamActivity(
  view: TeamView | null,
  online: boolean,
  read?: ReadActivity,
): TeamActivityState {
  const cycle = view?.cycle?.number;
  const leadId = view?.leadId;
  const revision = view?.revision;
  const scope = useMemo(() => ({ leadId, cycle, read }), [leadId, cycle, read]);
  const [snapshot, setSnapshot] = useState<{
    scope: typeof scope;
    data: TeamActivity | null;
    readThrough: number;
    seenNotes: TeamNote[];
    error: string | null;
  } | null>(null);
  const current = snapshot?.scope === scope ? snapshot : null;
  const [reload, setReload] = useState(0);
  const retry = useCallback(() => setReload((n) => n + 1), []);
  const latest = useRef<{ scope: typeof scope; data: TeamActivity } | null>(null);
  const request = useRef(0);

  const publish = useCallback(
    (data: TeamActivity) => {
      latest.current = { scope, data };
      setSnapshot((previous) => {
        const last = previous?.scope === scope ? previous : null;
        const prior = last?.data;
        if (
          prior &&
          prior.messages === data.messages &&
          sameNotes(prior.notes, data.notes) &&
          !last.error
        )
          return last;
        return {
          scope,
          data,
          // The first snapshot is a baseline, not a batch of new notifications.
          readThrough: prior ? last.readThrough : (data.messages.at(-1)?.seq ?? 0),
          seenNotes: prior ? last.seenNotes : data.notes,
          error: null,
        };
      });
    },
    [scope],
  );

  useEffect(() => {
    if (!online || cycle === undefined || !read) return;
    const id = ++request.current;
    let cancelled = false;
    const previous = latest.current?.scope === scope ? latest.current.data : null;
    void (async () => {
      try {
        let messages = previous?.messages ?? [];
        let after = messages.at(-1)?.seq;
        // The host pages oldest-first. Notes are a complete snapshot on every page.
        for (;;) {
          const page = await read(cycle, after);
          if (cancelled || id !== request.current || page.cycle !== cycle) return;
          if (page.messages.length) messages = messages.concat(page.messages);
          if (!page.hasMore || page.nextCursor === null || page.nextCursor <= (after ?? 0)) {
            publish({ ...page, messages });
            return;
          }
          after = page.nextCursor;
        }
      } catch (failure) {
        if (cancelled || request.current !== id) return;
        const error = toErrorMessage(failure);
        setSnapshot((last) =>
          last?.scope === scope
            ? { ...last, error }
            : {
                scope,
                error,
                data: null,
                readThrough: 0,
                seenNotes: [],
              },
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cycle, online, publish, read, reload, revision, scope]);

  const onActivity = useCallback(
    (page: TeamActivity) => {
      if (page.cycle !== cycle || latest.current?.scope !== scope) {
        retry();
        return;
      }
      // Writes return only the first page. Never replace a longer feed with it.
      if (page.hasMore || page.messages.length < latest.current.data.messages.length) {
        retry();
        return;
      }
      request.current++;
      publish(page);
    },
    [cycle, publish, retry, scope],
  );

  const data = current?.data;
  const through = data?.messages.at(-1)?.seq ?? 0;
  const markRead = useCallback(() => {
    setSnapshot((last) =>
      last?.scope === scope && last.readThrough < through
        ? { ...last, readThrough: through }
        : last,
    );
  }, [scope, through]);
  const markNotesRead = useCallback(() => {
    setSnapshot((last) =>
      last?.scope === scope && data && last.data === data && !sameNotes(last.seenNotes, data.notes)
        ? { ...last, seenNotes: data.notes }
        : last,
    );
  }, [data, scope]);
  const unread =
    data && current && through > current.readThrough
      ? data.messages.filter(
          (m) => m.seq > current.readThrough && m.senderId !== TEAM_USER_SENDER_ID,
        ).length
      : 0;
  return {
    data,
    error: current?.error,
    onActivity,
    retry,
    unread,
    markRead,
    markNotesRead,
    notesChanged: Boolean(data && current && !sameNotes(current.seenNotes, data.notes)),
  };
}
