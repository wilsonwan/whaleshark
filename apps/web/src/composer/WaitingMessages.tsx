import { QuickReply } from "../sessions";
import { WaitingProgress } from "./WaitingProgress";
import {
  errorCode,
  startsWithCommand,
  quickReplyDefault,
  queueActionsFeature,
  queueEditsFeature,
} from "@whaleshark/protocol";
import {
  useLayoutEffect,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
} from "react";
import {
  agentRunning,
  appFailures,
  hasFeature,
  mayHaveArrived,
  ok,
  putBack,
  ready,
  useConnection,
  useSource,
  useFromSource,
  type AgentCapabilities,
  type Outcome,
  type QueueEntry,
  type Session,
} from "../sessions";
import { useKnownAgent } from "../new-session";
import { cut } from "../ui/cut";
import { Revealed } from "../ui/Revealed";
import { useLeaving } from "./leaving";
import { tooLong } from "./length";
import {
  backAgain,
  changeLeftText,
  keepEdit,
  machineOf,
  uploaded,
  unsavedText,
  type Draft,
  editDraft,
  readyFiles,
  type KeptWhy,
} from "./drafts";
import type { useQueue } from "./queue";
import { inConversation, useRemovals, waitForQueue, type Removal } from "./removals";
import { stopSession } from "./StopDialog";
import { moved, useReorder } from "../ui/reorder";
import { waitingWord } from "./waiting-word";
import { EditedRow, RemovedRow, rowTextLimit, WaitingRow, type RowActions } from "./WaitingRow";

export const waitingLine = "Queued messages wait.";
export const untilItEndsLine = (agent: string, messages: number) =>
  `${agent} takes no messages while it works, so ${messages === 1 ? "this one waits" : "these wait"} until it has finished.`;

/** Takes a message out of the queue and into the box or a turn, for servers without a better way. */
export interface TakingOut {
  pending: ReadonlySet<string>;
  take: (entry: QueueEntry, action: "edit" | "send") => void;
}

/** The messages that wait for the agent, as rows on top of the box. */
export function WaitingMessages({
  session,
  queue,
  draft,
  capabilities,
  sendBlocked,
  taking,
  editNewest,
  onSent,
  onDone,
  folded,
  onBusy,
}: {
  session: Session;
  queue: ReturnType<typeof useQueue>;
  draft: Draft;
  capabilities: AgentCapabilities;
  sendBlocked?: string;
  taking: TakingOut;
  /** Filled with what opens the newest message to change it, which returns whether there was one. */
  editNewest: RefObject<(() => boolean) | null>;
  onSent: () => void;
  /** Called when the person is done with a row, to go back to the box. */
  onDone: () => void;
  folded: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const source = useSource();
  const connection = useConnection();
  const connected = ready(connection);
  const canEdit = hasFeature(connection, queueEditsFeature);
  const canAct = hasFeature(connection, queueActionsFeature);
  const { failure, expect, reread } = queue;
  const running = agentRunning(session);
  const agent = useKnownAgent(source, session.agent);
  /** The message that is sent as soon as the agent stopped for it. */
  const [stoppingFor, setStoppingFor] = useState<string>();
  const isStopping = stoppingFor !== undefined;
  const stopsFirst = !!agent && !agent.capabilities.steer && (running || isStopping);
  const quick = useFromSource((state) => state?.settings?.quickReplies);
  const enabled =
    capabilities.sideChat &&
    capabilities.steer &&
    quick &&
    (quick[session.agent] ?? quickReplyDefault(session.agent));
  const { removals, add, drop } = useRemovals();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<{
    entry: QueueEntry;
    draft: Draft;
    failed?: { revision: number; sent: ReturnType<Draft["read"]>; message: string };
  }>();
  const saving = useRef<{ recover: boolean } | null>(null);
  const waits = ({ kind }: QueueEntry) => kind === "follow-up";
  const removed = new Set(removals.map(({ entry }) => entry.id));
  const here = queue.visible.filter(({ id }) => !removed.has(id));

  const run = async (entry: QueueEntry, work: () => Promise<Outcome<void>>) => {
    setBusy((all) => new Set(all).add(entry.id));
    draft.update({ failure: null });
    const outcome = await work();
    setBusy((all) => new Set([...all].filter((id) => id !== entry.id)));
    if (!outcome.ok) {
      draft.update({ failure: outcome.failure.message });
      reread();
    }
    return outcome;
  };

  const moveTo = (entry: QueueEntry, before: string | null) => {
    expect((all) => moved(all, entry, before));
    void run(entry, () => source.moveQueued(session.id, entry.id, before));
  };
  const { list, shown, said, dragged, drag, step } = useReorder(here, moveTo);

  const loseEdit = (why: KeptWhy) => {
    saving.current = null;
    if (editing) keepEdit(draft, editing.draft, editing.entry.text, why);
    setEditing(undefined);
  };
  const loseMessage = useEffectEvent(() => loseEdit({ note: changeLeftText }));
  const leaveEdit = () => {
    if (!saving.current) return loseEdit({ failure: unsavedText });
    saving.current.recover = true;
    saving.current = null;
    setEditing(undefined);
  };
  useLeaving(leaveEdit);
  const current = queue.visible.find((entry) => entry.id === editing?.entry.id && waits(entry));
  const editedIsGone = editing && !current;
  useEffect(() => {
    if (editedIsGone) loseMessage();
  }, [editedIsGone]);

  const failed = editing?.failed;
  const conflict =
    editing?.failed && (current?.revision ?? 0) > (editing.entry.revision ?? 0)
      ? current
      : undefined;
  const reconcile = useEffectEvent(() => {
    if (
      !editing ||
      !conflict ||
      !failed ||
      (conflict.revision ?? 0) <= failed.revision ||
      saving.current
    )
      return;
    if (draft.read().failure === failed.message) draft.update({ failure: null });
    const { sent } = failed;
    const files = conflict.attachments ?? [];
    if (
      editing.draft.read() === sent &&
      sent.text === conflict.text &&
      sent.chips.length === files.length &&
      sent.chips.every((chip, index) => chip.state === "ready" && chip.file.id === files[index]?.id)
    ) {
      setEditing(undefined);
      queueMicrotask(onDone);
    }
  });
  useEffect(() => {
    if (conflict) reconcile();
  }, [conflict, failed]);

  const edit = (entry: QueueEntry) => {
    if (!canEdit || entry.from) {
      if (draft.occupied) draft.update({ failure: "Empty the field first to edit this message." });
      else taking.take(entry, "edit");
      return;
    }
    draft.update({ failure: null });
    if (editing) leaveEdit();
    setEditing({ entry, draft: editDraft(entry.text, entry.attachments) });
  };

  const save = async (original: QueueEntry, row: Draft) => {
    const entry = conflict ?? original;
    const sent = row.read();
    const { text, chips } = sent;
    const attachments = readyFiles(chips);
    const ids = attachments.map((file) => file.id);
    const problem = tooLong(text);
    if (problem) return draft.update({ failure: problem });
    const pending = { recover: false };
    saving.current = pending;
    const outcome = await run(entry, () =>
      source.editQueued(session.id, entry.id, text, ids, entry.revision),
    );
    const active = saving.current === pending;
    if (active) saving.current = null;
    if (!outcome.ok) {
      if (active)
        setEditing((edit) =>
          edit?.draft === row
            ? {
                ...edit,
                failed: { revision: entry.revision ?? 0, sent, message: outcome.failure.message },
              }
            : edit,
        );
      if (pending.recover)
        keepEdit(draft, row, original.text, { failure: outcome.failure.message });
      return;
    }

    expect((all) =>
      all.map((other) =>
        other.id === entry.id && other.revision === entry.revision
          ? { ...other, text, attachments, revision: (entry.revision ?? 0) + 1 }
          : other,
      ),
    );
    if (active) {
      setEditing(undefined);
      onDone();
    }
  };

  const isOnPage = useRef(false);
  useLayoutEffect(() => {
    isOnPage.current = true;
    return () => {
      isOnPage.current = false;
    };
  }, []);

  const isRunning = () => {
    const now = source.getState()?.sessions.find(({ id }) => id === session.id);
    return !!now && agentRunning(now);
  };

  const sendNow = (entry: QueueEntry) => {
    if (!canAct) return taking.take(entry, "send");
    const running = isRunning();
    onSent();
    void run(entry, () => source.sendQueued(session.id, entry.id, entry.revision ?? 0)).then(
      (outcome) => {
        if (!outcome.ok) return;
        expect((all) =>
          running
            ? all.map((other) => (other.id === entry.id ? { ...other, kind: "steer" } : other))
            : all.filter(({ id }) => id !== entry.id),
        );
      },
    );
    onDone();
  };

  const sendAfterStop = async (entry: QueueEntry): Promise<Outcome<void>> => {
    const stopped = await source.stop(session.id);
    if (!stopped.ok) return stopped;
    const now = source.getConnection();
    if (!ready(now) || machineOf(now) !== machineOf(connection))
      return { ok: false, failure: { message: appFailures.not_connected } };
    const sent = await source.sendQueued(session.id, entry.id, entry.revision ?? 0);
    if (sent.ok || sent.failure.code !== errorCode.notFound) return sent;
    reread();
    return ok(undefined);
  };

  const stopAndSend = (entry: QueueEntry) => {
    if (!isRunning()) return sendNow(entry);
    stopSession(source, session.id, () => {
      setStoppingFor(entry.id);
      void run(entry, () => sendAfterStop(entry)).then((outcome) => {
        setStoppingFor(undefined);
        if (!outcome.ok) return;
        expect((all) => all.filter(({ id }) => id !== entry.id));
        if (isOnPage.current) onSent();
      });
    });
    onDone();
  };

  const remove = (entry: QueueEntry) => {
    const removal = run(entry, () => source.unqueue(session.id, entry.id, entry.revision ?? 0));
    if (canAct) add(rows, entry, removal);
    else
      void removal.then(({ ok }) => {
        if (ok) expect((all) => all.filter(({ id }) => id !== entry.id));
      });
    onDone();
  };

  const undo = async (removal: Removal) => {
    const { entry, removed } = removal;
    drop(entry.id);
    expect((all) => putBack(all, removals, entry.id));
    const recover = (failure: string) => {
      const { text, chips } = draft.read();
      draft.update({
        text: [text, entry.text].filter(Boolean).join("\n"),
        chips: [...chips, ...backAgain(uploaded(entry.attachments), entry.reused)],
        failure,
      });
    };
    const connected = async () =>
      (await waitForQueue(source)) && machineOf(source.getConnection()) === machineOf(connection);
    const result = await removed;
    if (!result.ok && !mayHaveArrived(result.failure)) return;
    if (!(await connected())) return recover(appFailures.connection_lost);
    if (!result.ok) {
      const current = await source.queue(session.id);
      if (!current.ok) return recover(current.failure.message);
      if (current.value.some(({ id }) => id === entry.id)) return;
    }
    const outcome = await run(entry, () => source.restoreQueued(session.id, entry.id));
    if (outcome.ok) return;
    if (mayHaveArrived(outcome.failure) && (await connected())) {
      const current = await source.queue(session.id);
      if (current.ok && current.value.some(({ id }) => id === entry.id)) return;
      if (await inConversation(source, session.id, entry)) return;
    }
    recover(outcome.failure.message);
  };

  useEffect(() => {
    editNewest.current = () => {
      const newest = here.findLast((entry) => waits(entry) && !waitingWord(entry));
      if (!newest || editing) return false;
      if ((!canEdit || newest.from) && draft.occupied) return false;
      edit(newest);
      return true;
    };
    return () => {
      editNewest.current = null;
    };
  });

  const actionsOf = (entry: QueueEntry): RowActions | null => {
    if (!waits(entry) || !connected) return null;
    const occupied = draft.occupied ? "Empty the field first to send this message now" : undefined;
    const isBehind = isStopping && stoppingFor !== entry.id;
    const behind = isBehind ? "Another message is sent first" : undefined;
    const at = here.indexOf(entry);
    return {
      edit: () => edit(entry),
      ...(stopsFirst
        ? canAct && { send: () => stopAndSend(entry), stopsFirst }
        : (running ? canAct && capabilities.steer : true) && { send: () => sendNow(entry) }),
      sendBlocked: sendBlocked ?? (canAct ? behind : occupied),
      remove: () => remove(entry),
      ...(canAct &&
        here.length > 1 && {
          move: {
            place: `${at + 1} of ${here.length}`,
            drag: (event) => drag(entry, event),
            step: (by: -1 | 1) => step(entry, by),
          },
        }),
    };
  };

  const protectedRow = !!editing || removals.length > 0 || !!failure || !!dragged;
  useLayoutEffect(() => {
    onBusy(protectedRow);
  }, [onBusy, protectedRow]);
  const rows = putBack(shown, removals);
  if (rows.length === 0 && !failure) return null;
  const stopped = session.state === "stopped" || session.state === "error";
  const own = here.filter((entry) => waits(entry) && !entry.from).length;
  const why =
    stopsFirst && own > 0
      ? untilItEndsLine(agent.name, own)
      : stopped && here.some(waits)
        ? waitingLine
        : undefined;
  return (
    <div
      hidden={folded && !protectedRow}
      className="box-row flex flex-col gap-1 [&[hidden]]:hidden"
    >
      {failure && (
        <p role="alert" className="text-small text-error wrap-anywhere">
          <Revealed text={cut(failure, rowTextLimit)} />
        </p>
      )}
      {why && <p className="text-small text-muted">{why}</p>}
      {rows.length > 0 && (
        <ul
          ref={list}
          aria-label="Queued messages"
          className={`flex flex-col overflow-y-auto ${editing ? "max-h-72" : "max-h-28"} ${dragged ? "cursor-grabbing select-none" : ""}`}
        >
          {rows.map((entry) => {
            const removal = removals.find((other) => other.entry.id === entry.id);
            if (removal)
              return (
                <RemovedRow
                  key={`removed ${entry.id}`}
                  onUndo={() => void undo(removal)}
                  onEnd={() => {
                    drop(entry.id);
                    void removal.removed.then(({ ok }) => {
                      if (ok) expect((all) => all.filter(({ id }) => id !== entry.id));
                    });
                  }}
                />
              );
            return editing?.entry.id === entry.id ? (
              <EditedRow
                key={entry.id}
                entry={editing.entry}
                draft={editing.draft}
                capabilities={capabilities}
                conflict={conflict}
                onSave={() => save(editing.entry, editing.draft)}
                onCancel={() => {
                  setEditing(undefined);
                  onDone();
                }}
              />
            ) : (
              <WaitingRow
                below={
                  running &&
                  entry.kind !== "unknown" &&
                  !entry.from &&
                  !startsWithCommand(entry.text) && (
                    <QuickReply
                      message={entry.id}
                      fallback={!enabled && <WaitingProgress session={session} entry={entry} />}
                    />
                  )
                }
                key={entry.id}
                entry={entry}
                busy={busy.has(entry.id) || taking.pending.has(entry.id)}
                dragged={dragged === entry.id}
                actions={actionsOf(entry)}
              />
            );
          })}
        </ul>
      )}
      <span role="status" className="sr-only">
        {said}
      </span>
    </div>
  );
}
