import type { MissionLibraryEntry, Result } from "@whaleshark/protocol";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { MissionError, sinceText, type Missions } from "../sessions";
import type { SessionSource } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { moveAmongRows } from "../ui/ListDetail";
import { Revealed } from "../ui/Revealed";
import { useNear } from "../ui/use-near";
import { FileSign } from "./FileSign";
import { Isolated } from "./FileRow";
import { withEntry, type ProjectLibrary } from "./library-store";
import { folderOf, nameOf } from "./library-view";
import { amount, fileCount } from "./library-words";
import { Failure } from "./rows";

type Page = Result<"missions.libraryRemoved">;
type Removed = Page["entries"][number];

const wordsOf = (problem: unknown) =>
  problem instanceof Error ? problem.message : "That did not work.";

/** The removed files, read page by page, and from the start again when the files change. */
function useRemoved(store: Missions, id: string, offline: boolean) {
  const changedAt = useSyncExternalStore(
    store.subscribeLibrary,
    () => store.library(id)?.changedAt,
  );
  const [page, setPage] = useState<Page>();
  const [failure, setFailure] = useState("");
  const [attempt, setAttempt] = useState(0);
  const shown = useRef(0);
  const isReading = useRef(false);
  /** What was brought back since the read under way began, which may still list it. */
  const back = useRef(new Set<string>());
  useLayoutEffect(() => {
    shown.current = page?.entries.length ?? 0;
  }, [page]);

  /** Reads on from `from` until it has so many entries. */
  const read = useCallback(
    async (from: Page | undefined, atLeast: number, isLeft: () => boolean) => {
      isReading.current = true;
      back.current = new Set();
      try {
        let entries = from?.entries ?? [];
        let next: number | null | undefined = from ? from.next : undefined;
        do {
          const more: Page = await store.call("missions.libraryRemoved", {
            id,
            ...(typeof next === "number" && { before: next }),
          });
          entries = [...entries, ...more.entries];
          ({ next } = more);
        } while (next !== null && entries.length < atLeast && !isLeft());
        if (isLeft()) return;
        setPage({ entries: entries.filter((entry) => !back.current.has(entry.id)), next });
        setFailure("");
      } catch (problem) {
        if (!isLeft() && !(problem instanceof MissionError && problem.code === "lost"))
          setFailure(wordsOf(problem));
      } finally {
        if (!isLeft()) isReading.current = false;
      }
    },
    [store, id],
  );

  const run = useRef({});
  useEffect(() => {
    if (offline) return;
    const own = (run.current = {});
    const isLeft = () => run.current !== own;
    void read(undefined, shown.current, isLeft);
    return () => {
      run.current = {};
    };
  }, [read, offline, changedAt, attempt]);

  return {
    page,
    failure,
    retry: () => {
      setFailure("");
      setAttempt((count) => count + 1);
    },
    readMore: () => {
      if (!page || page.next === null || isReading.current || offline) return;
      const own = run.current;
      void read(page, page.entries.length + 1, () => run.current !== own);
    },
    take: (entry: string) => {
      back.current.add(entry);
      setPage((now) => now && { ...now, entries: now.entries.filter(({ id }) => id !== entry) });
    },
  };
}

/** What was removed or replaced, the last first, to look at and to bring back. */
export function RemovedFiles({
  source,
  store,
  mission,
  library,
  disabled,
  offline,
  now,
  onOpen,
  fallback,
}: {
  source: SessionSource;
  store: Missions;
  mission: string;
  library: ProjectLibrary;
  disabled: boolean;
  offline: boolean;
  now: number;
  onOpen: (entry: MissionLibraryEntry, opener: () => HTMLElement | null) => void;
  /** What gets the focus when the last row is gone. */
  fallback: () => HTMLElement | null | undefined;
}) {
  const { page, failure, retry, readMore, take } = useRemoved(store, mission, offline);
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState<string>();
  const [question, setQuestion] = useState<{ entry: Removed; words: string }>();
  const list = useRef<HTMLUListElement>(null);
  const buttonOf = (id: string | undefined) =>
    (id && list.current?.querySelector<HTMLElement>(`[data-back="${CSS.escape(id)}"]`)) || null;
  const focusNext = useRef<readonly string[]>(undefined);

  const { place, near } = useNear<HTMLDivElement>("continuous");
  const onNear = useEffectEvent(readMore);
  useEffect(() => {
    if (near) onNear();
  }, [near, page]);
  useLayoutEffect(() => {
    if (!focusNext.current) return;
    const next = focusNext.current.map(buttonOf).find((button) => button !== null);
    focusNext.current = undefined;
    if (document.activeElement === document.body) (next ?? fallback())?.focus();
  });

  const bringBack = async (entry: Removed, replace = false) => {
    if (busy !== undefined) return;
    setBusy(entry.id);
    setProblems(({ [entry.id]: _, ...others }) => others);
    try {
      const { entry: back } = await store.call("missions.libraryRemove", {
        id: mission,
        entry: entry.id,
        removed: false,
        ...(replace && { replace }),
      });
      library.apply(withEntry(back));
      const ids = page?.entries.map(({ id }) => id) ?? [];
      const at = ids.indexOf(entry.id);
      focusNext.current = [...ids.slice(at + 1), ...ids.slice(0, at).reverse()];
      take(entry.id);
    } catch (problem) {
      const words = wordsOf(problem);
      if (!replace && problem instanceof MissionError && problem.code === "conflict")
        setQuestion({ entry, words });
      else setProblems((all) => ({ ...all, [entry.id]: words }));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <>
      {failure && (
        <div className="flex flex-col items-start gap-2 text-small">
          <Failure>{failure}</Failure>
          <Button size="small" onClick={retry}>
            Try again
          </Button>
        </div>
      )}
      {!page && !failure && !offline && <p className="text-small text-muted">Loading…</p>}
      {page && !page.entries.length && (
        <p className="text-small text-muted">Nothing was removed.</p>
      )}
      <ul ref={list} aria-label="Removed files" onKeyDown={moveAmongRows} className="flex flex-col">
        {page?.entries.map((entry) => (
          <RemovedRow
            key={entry.id}
            source={source}
            mission={mission}
            entry={entry}
            age={sinceText(entry.removedAt ?? 0, now)}
            problem={problems[entry.id] ?? ""}
            isBusy={busy === entry.id}
            disabled={disabled}
            offline={offline}
            onOpen={onOpen}
            onBringBack={() => void bringBack(entry)}
          />
        ))}
      </ul>
      <div ref={place} aria-hidden className="h-px" />
      {question && (
        <TakePlace
          entry={question.entry}
          words={question.words}
          opener={() => buttonOf(question.entry.id) ?? fallback() ?? null}
          onClose={(isYes) => {
            setQuestion(undefined);
            if (isYes) void bringBack(question.entry, true);
          }}
        />
      )}
    </>
  );
}

function RemovedRow({
  source,
  mission,
  entry,
  age,
  problem,
  isBusy,
  disabled,
  offline,
  onOpen,
  onBringBack,
}: {
  source: SessionSource;
  mission: string;
  entry: Removed;
  age: string;
  problem: string;
  isBusy: boolean;
  disabled: boolean;
  offline: boolean;
  onOpen: (entry: MissionLibraryEntry, opener: () => HTMLElement | null) => void;
  onBringBack: () => void;
}) {
  const row = useRef<HTMLButtonElement>(null);
  const isFolder = entry.kind === "folder";
  const name = nameOf(entry.path);
  const went = entry.replacedBy === null ? "Removed" : "Replaced";
  const facts = [
    folderOf(entry.path),
    /^\d+[mhd]$/.test(age) ? `${went} ${age} ago` : `${went} ${age}`,
    isFolder ? `${fileCount(entry.files)} with it` : amount(entry.size),
  ].filter(Boolean);
  const content = (
    <>
      <FileSign file={{ source, mission, entry }} canRead={!offline} />
      <span className="flex min-w-0 flex-1 flex-col">
        <Isolated className="h-5 text-ui">{name}</Isolated>
        <span className="min-w-0 truncate text-small text-muted">
          {facts.map((fact, index) => (
            <span key={index}>
              {index > 0 && " · "}
              <bdi>
                <Revealed text={fact} />
              </bdi>
            </span>
          ))}
        </span>
      </span>
    </>
  );
  const look = "flex min-w-0 flex-1 items-center gap-2.5 rounded-row px-2 py-1.5 text-left";
  return (
    <li className="-mx-2 flex min-w-0 flex-col">
      <div className="flex min-w-0 items-center gap-2 pr-2">
        {isFolder ? (
          <div className={look}>{content}</div>
        ) : (
          <button
            ref={row}
            type="button"
            data-row=""
            aria-label={[name, ...facts].join(", ")}
            disabled={offline}
            className={`${look} scroll-mt-14 transition-colors not-disabled:hover:bg-hover`}
            onClick={() => onOpen(entry, () => row.current)}
          >
            {content}
          </button>
        )}
        {!disabled && (
          <Button
            size="small"
            data-back={entry.id}
            aria-label={`Bring back ${name}`}
            disabled={isBusy}
            focusableWhenDisabled
            className="shrink-0"
            onClick={onBringBack}
          >
            Bring back
          </Button>
        )}
      </div>
      {problem && (
        <div className="px-2 pb-1.5">
          <Failure>{problem}</Failure>
        </div>
      )}
    </li>
  );
}

function TakePlace({
  entry,
  words,
  opener,
  onClose,
}: {
  entry: Removed;
  /** What the server said. */
  words: string;
  opener: () => HTMLElement | null;
  onClose: (isYes: boolean) => void;
}) {
  const yes = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      title={
        <>
          Replace what is there with “
          <bdi>
            <Revealed text={nameOf(entry.path)} />
          </bdi>
          ”?
        </>
      }
      initialFocus={yes}
      finalFocus={() => opener() ?? true}
      onOpenChange={(open) => !open && onClose(false)}
      footer={
        <>
          <Button variant="quiet" onClick={() => onClose(false)}>
            Cancel
          </Button>
          <Button ref={yes} variant="primary" onClick={() => onClose(true)}>
            Replace
          </Button>
        </>
      }
    >
      <p className="wrap-anywhere">
        <Revealed text={words} controls />
      </p>
      <p className="text-muted">
        {entry.kind === "folder"
          ? "Files that give up their place can be brought back too."
          : "The file that gives up its place can be brought back too."}
      </p>
    </Dialog>
  );
}
