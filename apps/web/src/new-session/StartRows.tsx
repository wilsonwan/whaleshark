import { X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import {
  type Draft,
  draftFor,
  firstLine,
  keepTried,
  machineOf,
  RemovedRow,
  type SavedMessage,
} from "../composer";
import { useSource, useSourceState } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Tooltip } from "../ui/Tooltip";
import { newSessionKey } from "./memory";
import {
  fetchRetry,
  isFree,
  keptRow,
  letGo,
  type NewSessionBox,
  openStarted,
  putBack,
  removeStart,
  startWithoutFetching,
} from "./start-next";
import { rowId, showRows, startRows, type StartRow, subscribeRows } from "./start-rows";

function useKept(drafts: readonly Draft[]) {
  const last = useRef<readonly (readonly SavedMessage[])[]>([]);
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = drafts.map((draft) => draft.subscribe(listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    [drafts],
  );
  const read = () => {
    const next = drafts.map((draft) => draft.read().kept);
    const isSame =
      next.length === last.current.length && next.every((kept, i) => kept === last.current[i]);
    return isSame ? last.current : (last.current = next);
  };
  return useSyncExternalStore(subscribe, read, read);
}

function useSameList<T>(list: readonly T[]) {
  const [kept, setKept] = useState(list);
  const isSame = kept.length === list.length && kept.every((item, i) => item === list[i]);
  if (!isSame) setKept(list);
  return isSame ? kept : list;
}

/** What left the box of each computer, newest first, without what another window still sends. */
function useStartRows() {
  const source = useSource();
  const machines = useSourceState()?.machines ?? [];
  const origins = useSameList(
    source.forMachine ? machines.map(({ id }) => id) : [machineOf(source.getConnection())],
  );
  const drafts = useSameList(origins.map((origin) => draftFor(newSessionKey, origin)));
  const kept = useKept(drafts);
  const own = useSyncExternalStore(subscribeRows, startRows, startRows);
  const [free, setFree] = useState<ReadonlySet<string>>(new Set());
  const rows: StartRow[] = own.filter(
    (row) =>
      origins.includes(row.origin) &&
      (!row.holds ||
        row.stage.state === "starting" ||
        kept[origins.indexOf(row.origin)]?.some(({ at }) => at === row.at)),
  );
  const asked: StartRow[] = [];
  const known = new Set(own.map(rowId));
  for (const [index, origin] of origins.entries())
    for (const message of kept[index] ?? []) {
      const row = keptRow(origin, message);
      if (known.has(rowId(row))) continue;
      if (row.stage.state === "unsure" && !free.has(rowId(row))) asked.push(row);
      else rows.push(row);
    }
  const waiting = asked.map(rowId).join("\n");
  const unsettled = useRef(asked);
  unsettled.current = asked;
  useEffect(() => {
    if (!waiting) return;
    let isShown = true;
    for (const row of unsettled.current)
      void isFree(row, true).then(() => {
        if (!isShown) return;
        draftFor(newSessionKey, row.origin).follow();
        setFree((all) => new Set(all).add(rowId(row)));
      });
    return () => {
      isShown = false;
    };
  }, [waiting]);
  return rows;
}

function stageWords(
  { stage, computer, origin, inWorktree }: StartRow,
  nameOf: (machine: string) => string | undefined,
  here: string,
) {
  const there = computer === undefined ? undefined : nameOf(computer);
  const on = there ? " on " + there : "";
  const written =
    !there && origin !== here && nameOf(origin) ? ` Written on ${nameOf(origin)}.` : "";
  switch (stage.state) {
    case "starting":
      return `${inWorktree ? "Creating the worktree" : "Starting the session"}${on}…`;
    case "started":
      return `Started${on}`;
    case "refused":
      return `Started${on} without its message: ${stage.reason}`;
    case "failed":
      return `Did not start${on}: ${stage.reason}`;
    case "unsure":
      return `May have started${on}. Look in the list of sessions first.${written}`;
    case "unsent":
      return written ? `Not sent.${written}` : "Not sent";
  }
}

/** The messages that were sent from New session while it stayed open, and what became of each. */
export function StartRows({
  box,
  blocked,
  focusBox,
}: {
  box: NewSessionBox;
  /** Why the box cannot change its message now. */
  blocked?: string;
  focusBox: () => void;
}) {
  const source = useSource();
  const machines = useSourceState()?.machines ?? [];
  const rows = useStartRows();
  const [removed, setRemoved] = useState<
    readonly { row: StartRow; undo: () => boolean | undefined }[]
  >([]);
  useEffect(showRows, []);
  const nameOf = (machine: string) =>
    machines.length > 1 ? machines.find(({ id }) => id === machine)?.name : undefined;
  const drop = (row: StartRow) => setRemoved((all) => all.filter((one) => one.row !== row));
  const act = async (row: StartRow, work: () => void) => {
    if (row.source || row.stage.state === "unsent" || (await isFree(row))) work();
  };
  const shown = [
    ...rows.map((row) => ({ row, undo: undefined })),
    ...removed.filter(({ row }) => !rows.some((other) => rowId(other) === rowId(row))),
  ].sort((a, b) => b.row.at - a.row.at);
  const results = rows.filter((row) => row.results > 0 && row.stage.state !== "starting");
  if (!shown.length) return null;
  return (
    <>
      <ul
        aria-label="Sent from here"
        className="mt-3 flex flex-col rounded-card border border-line px-3 py-1"
      >
        {shown.map(({ row, undo }) =>
          undo ? (
            <RemovedRow
              key={"removed " + rowId(row)}
              onUndo={() => {
                if (undo()) drop(row);
                focusBox();
              }}
              onEnd={() => drop(row)}
            />
          ) : (
            <Row
              key={rowId(row)}
              row={row}
              words={stageWords(row, nameOf, box.origin)}
              blocked={blocked}
              open={() => openStarted(row, source)}
              putBack={() => void act(row, () => putBack(row, box))}
              again={() => {
                startWithoutFetching(row, keepTried);
                focusBox();
              }}
              remove={() =>
                void act(row, () => {
                  const undo = removeStart(row);
                  if (undo) setRemoved((all) => [...all, { row, undo }]);
                  focusBox();
                })
              }
              dismiss={() => {
                letGo(row);
                focusBox();
              }}
            />
          ),
        )}
      </ul>
      <div role="status" aria-atomic="false" aria-relevant="additions" className="sr-only">
        {results.map((row) => (
          <p key={`${rowId(row)} ${row.results}`}>
            {stageWords(row, nameOf, box.origin)} · <Revealed text={firstLine(row.message)} />
          </p>
        ))}
      </div>
    </>
  );
}

function Row({
  row,
  words,
  blocked,
  open,
  putBack,
  again,
  remove,
  dismiss,
}: {
  row: StartRow;
  words: string;
  blocked: string | undefined;
  open: () => void;
  putBack: () => void;
  again: () => void;
  remove: () => void;
  dismiss: () => void;
}) {
  const id = useId();
  const { stage, holds, message } = row;
  const { state } = stage;
  const isWrong = state === "failed" || state === "refused";
  const back = (
    <Button
      variant="quiet"
      size="small"
      aria-describedby={id}
      disabled={!!blocked}
      focusableWhenDisabled
      onClick={putBack}
    >
      Put back
    </Button>
  );
  return (
    <li
      data-start={state}
      className="flex min-h-9 flex-wrap items-center gap-x-2 border-b border-line py-1 text-small last:border-b-0"
    >
      <span className="flex min-w-0 flex-[1_1_12rem] flex-wrap gap-x-2">
        <span className={cx("max-w-full wrap-anywhere", isWrong ? "text-error" : "text-muted")}>
          <Revealed text={words} />
        </span>
        <span id={id} className="min-w-0 flex-[1_1_7rem] truncate">
          <Revealed text={firstLine(message)} />
        </span>
      </span>
      <span className="ml-auto flex max-w-full flex-wrap items-center justify-end">
        {"session" in stage && (
          <Button variant="quiet" size="small" aria-describedby={id} onClick={open}>
            Open
          </Button>
        )}
        {fetchRetry(row) && (
          <Button variant="quiet" size="small" aria-describedby={id} onClick={again}>
            Start without fetching
          </Button>
        )}
        {holds && state !== "starting" && (
          <>
            {blocked ? <Tooltip content={blocked}>{back}</Tooltip> : back}
            <Button variant="quiet" size="small" aria-describedby={id} onClick={remove}>
              Remove
            </Button>
          </>
        )}
        {!holds && state !== "starting" && (
          <IconButton label="Dismiss" icon={<X />} aria-describedby={id} onClick={dismiss} />
        )}
      </span>
    </li>
  );
}
