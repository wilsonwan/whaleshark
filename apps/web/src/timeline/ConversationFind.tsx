import {
  maxArchivedQueryLength,
  occurrences,
  countOccurrences,
  timelineFindFeature,
  timelineWords,
  type TimelineFindResult,
} from "@whaleshark/protocol";
import { ArrowDown, ArrowUp, Search, X } from "lucide-react";
import {
  createContext,
  useSyncExternalStore,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  currentConversationId,
  hasFeature,
  ready,
  useSource,
  useConnection,
  type Session,
} from "../sessions";
import { MenuItem } from "../ui/Menu";
import type { TimelineItem } from "./model";
import type { FeedView } from "./feed";
import { placeOf } from "./row-groups";
import type { TimelineRow } from "./work";

type Hit = TimelineFindResult["matches"][number];
type Place = { hit: Hit; offset: number };
type Selection = { query: string; current?: Place; matches: Map<string, Hit> };
const none = new Map<string, Hit>();
export const FindContext = createContext<Selection>({ query: "", matches: none });

export function withFound(rows: readonly TimelineRow[], items: readonly TimelineItem[]) {
  if (!items.length) return rows;
  const result: TimelineRow[] = [];
  let at = 0;
  function insert(until: number) {
    while (at < items.length && items[at]!.seq <= until)
      result.push({ kind: "entry", item: items[at++]!, tight: false });
  }
  for (const row of rows) {
    const seq = placeOf(row);
    if (seq !== null) insert(seq);
    result.push(row);
  }
  insert(Infinity);
  return result;
}

function highlighted(text: string, query: string, offset: number) {
  const parts: ReactNode[] = [];
  let start = 0;
  let count = 0;
  for (const at of occurrences(text, query)) {
    const active = count++ === offset;
    parts.push(
      text.slice(start, at),
      <mark
        key={at}
        data-current-match={active || undefined}
        className={
          active ? "bg-mark text-mark-fg outline-2 outline-primary" : "bg-find-yellow text-mark-fg"
        }
      >
        {text.slice(at, at + query.length)}
      </mark>,
    );
    start = at + query.length;
  }
  parts.push(text.slice(start));
  return { parts, count };
}

export function FoundEntry({
  item,
  selection,
  children,
}: {
  item: TimelineItem;
  selection: Selection;
  children: ReactNode;
}) {
  const { query, current } = selection;
  const active = current?.hit.item === item.id;
  if (item.kind === "page")
    return (
      <div
        data-current-match={active || undefined}
        className={
          active
            ? "rounded-card outline-2 outline-mark"
            : "rounded-card outline-2 outline-find-yellow"
        }
      >
        {children}
      </div>
    );
  const label =
    item.kind === "user"
      ? "You"
      : item.kind === "agent"
        ? item.author
        : item.kind === "thinking"
          ? "Reasoning"
          : item.kind === "request"
            ? "Question"
            : item.kind === "tool"
              ? "Tool details"
              : "Update";
  let offset = active ? current.offset : -1;
  return (
    <article data-seq={item.seq} aria-label={label} className="min-w-0">
      <div className="mb-1 text-small text-muted">{label}</div>
      <div
        className={
          item.kind === "tool"
            ? "max-h-80 overflow-auto rounded-card bg-hover p-2 font-mono text-small"
            : ""
        }
      >
        {timelineWords(item).map((part, i) => {
          const result = highlighted(part, query, offset);
          offset -= result.count;
          return (
            <div key={i} className="whitespace-pre-wrap wrap-anywhere">
              {result.parts}
            </div>
          );
        })}
      </div>
    </article>
  );
}

function locate(hits: Hit[], index: number): Place | undefined {
  for (const hit of hits) {
    if (index < hit.count) return { hit, offset: index };
    index -= hit.count;
  }
}

export function useConversationFind(
  session: Session,
  view: FeedView,
  root: RefObject<HTMLElement | null>,
  visible: boolean,
) {
  const source = useSource();
  const connection = useConnection();
  const store = session.mission ? source.missions : undefined;
  const away = useSyncExternalStore(
    store?.subscribe ?? source.subscribeConnection,
    () => !!store && store.snapshot().connection === undefined,
  );
  const available = !away && ready(connection) && hasFeature(connection, timelineFindFeature);
  const [text, setText] = useState<string | null>(null);
  const open = text !== null && (available || !ready(connection));
  const query = open && text.trim() ? text : "";
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLElement | null>(null);
  const [attempt, retry] = useState(0);
  const [failed, fail] = useState(false);
  const [loading, wait] = useState(false);
  const [hits, setHits] = useState<Hit[]>([]);
  const [kept, setKept] = useState<Hit>();
  const [reply, setReply] = useState<string>();
  const [index, select] = useState(0);
  const [moves, recordMove] = useState(0);
  const current = useMemo(() => locate(hits, index), [hits, index]);
  const latest = useRef(current);
  useLayoutEffect(() => {
    latest.current = current;
  }, [current]);
  const total = hits.reduce((n, h) => n + h.count, 0);
  const matches = useMemo(() => {
    if (!open) return kept ? new Map([[kept.item, kept]]) : none;
    const found = new Map<string, Hit>();
    for (const hit of hits) {
      if (hit.seq <= 0) continue;
      const item = view.timeline.versions.get(hit.item);
      if (item?.seq === hit.seq && item.rev > hit.rev) {
        const count = timelineWords(item).reduce((n, part) => n + countOccurrences(part, query), 0);
        if (count) found.set(hit.item, { ...hit, rev: item.rev, count });
      } else found.set(hit.item, hit);
    }
    return found;
  }, [hits, open, kept, query, view.timeline.versions]);
  const id = session.id;
  const plan = session.plan;
  const revision = useMemo(() => {
    let rev = 0;
    if (query) for (const item of view.timeline.versions.values()) rev = Math.max(rev, item.rev);
    return rev;
  }, [view.timeline.versions, query]);
  const tooLong = Array.from(query).length > maxArchivedQueryLength;
  const changes = useRef({ revision, plan });
  const refresh = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    changes.current = { revision, plan };
    refresh.current?.();
  }, [revision, plan]);
  useLayoutEffect(() => {
    if (!available) {
      if (ready(connection)) edit(null);
      else if (query) {
        fail(true);
        wait(false);
      }
      return;
    }
    if (!query || tooLong) return;
    let live = true;
    wait(true);
    fail(false);
    async function scan() {
      const pages: Hit[][] = [];
      let before: number | undefined;
      do {
        const reply = await source.findTimeline(id, query, before);
        if (!live) return;
        if (!reply.ok || (before !== undefined && (reply.value.before ?? 0) >= before))
          throw Error();
        pages.push(reply.value.matches);
        before = reply.value.before;
      } while (before !== undefined);
      const next = pages.reverse().flat();
      changes.current.plan?.forEach(({ text }, i) => {
        const count = countOccurrences(text, query);
        if (count) next.push({ item: "", seq: -i, rev: 0, count });
      });
      const previous = latest.current;
      let position = 0;
      if (previous) {
        const at = next.findIndex(
          (hit) =>
            hit.item === previous.hit.item &&
            hit.seq === previous.hit.seq &&
            hit.count > previous.offset,
        );
        if (at >= 0) position = next.slice(0, at).reduce((n, h) => n + h.count, previous.offset);
      }
      setHits(next);
      select(position);
      wait(false);
    }
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      refresh.current = null;
      timer = setTimeout(() => {
        const started = changes.current;
        void scan()
          .then(() => {
            if (!live) return;
            if (started !== changes.current) schedule();
            else refresh.current = schedule;
          })
          .catch(() => {
            if (live) {
              fail(true);
              wait(false);
            }
          });
      }, 120);
    }
    schedule();
    return () => {
      live = false;
      refresh.current = null;
      clearTimeout(timer);
    };
  }, [available, source, connection, id, query, tooLong, attempt, view.reloads]);
  function edit(value: string | null) {
    setText(value);
    select(0);
    setHits([]);
    fail(false);
    wait(false);
  }
  function show() {
    if (open) {
      input.current?.focus();
      input.current?.select();
      return;
    }
    back.current =
      document.activeElement instanceof HTMLElement &&
      root.current?.closest("[data-conversation]")?.contains(document.activeElement)
        ? document.activeElement
        : (document.querySelector<HTMLElement>(
            '[data-session-menu][aria-expanded="true"], [aria-label="Project menu"][aria-expanded="true"], [aria-label="Second menu"][aria-expanded="true"]',
          ) ?? root.current);
    edit("");
  }
  function close() {
    const hit = current?.hit;
    const item = hit && view.timeline.versions.get(hit.item);
    setReply(item?.kind === "agent" ? item.id : undefined);
    setKept(
      item &&
        item.rev === hit?.rev &&
        item.kind !== "agent" &&
        item.kind !== "page" &&
        item.kind !== "user"
        ? hit
        : undefined,
    );
    edit(null);
    (back.current?.isConnected ? back.current : root.current)?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!visible || (!available && !open)) return;
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey) return;
      const element = e.target instanceof Element ? e.target : document.activeElement;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (element?.closest('[role="dialog"],[role="menu"]')) return;
      const container = element?.closest("[data-conversation]");
      if (
        container
          ? container !== root.current?.closest("[data-conversation]")
          : element !== document.body || currentConversationId() !== id
      )
        return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        show();
      } else if (open && e.key === "Escape") {
        e.preventDefault();
        close();
      }
    }
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });
  function move(delta: number) {
    if (total) {
      select((i) => (i + total + delta) % total);
      recordMove((n) => n + 1);
    }
    input.current?.focus();
  }
  const selection = useMemo(() => ({ query, current, matches }), [query, current, matches]);
  const step = current && current.hit.seq <= 0 ? plan?.[-current.hit.seq] : null;
  const bar = open && (
    <div className="z-10 mx-2 my-1 w-70 max-w-[95%] shrink-0 self-end rounded-card border border-line bg-fill">
      <div
        className="flex h-9 items-center gap-1 px-1 text-small"
        role="search"
        aria-label="Find in conversation"
      >
        <input
          data-conversation-find=""
          aria-label="Find in conversation"
          placeholder="Find in conversation"
          className="h-7 min-w-0 flex-1 rounded-mark px-1"
          ref={input}
          value={text}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              move(e.shiftKey ? -1 : 1);
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
        />
        <span role="status" aria-live="polite" className="text-muted tabular-nums">
          {loading ? "Searching…" : (total ? index + 1 : 0) + "/" + total}
        </span>
        <button
          aria-label="Previous match"
          className="grid size-7 place-items-center disabled:opacity-40"
          disabled={!total}
          onClick={() => move(-1)}
        >
          <ArrowUp size={16} />
        </button>
        <button
          aria-label="Next match"
          className="grid size-7 place-items-center disabled:opacity-40"
          disabled={!total}
          onClick={() => move(1)}
        >
          <ArrowDown size={16} />
        </button>
        <button aria-label="Close Find" className="grid size-7 place-items-center" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {tooLong && (
        <div role="alert" className="p-2 text-small">
          Enter at most 200 characters.
        </div>
      )}
      {failed && (
        <div role="alert" className="p-2 text-small">
          Search incomplete.{" "}
          <button
            className="text-accent"
            onClick={() => {
              retry((n) => n + 1);
              input.current?.focus();
            }}
          >
            Retry
          </button>
        </div>
      )}
      {step && current && (
        <div className="max-h-32 overflow-auto p-2 text-small whitespace-pre-wrap wrap-anywhere">
          Plan · {-current.hit.seq + 1}. {highlighted(step.text, query, current.offset).parts}
        </div>
      )}
    </div>
  );
  return {
    open,
    bar,
    selection,
    reply: open ? undefined : reply,
    attempt,
    moves,
    fail,
    loading,
    failed,
    menu: available && (
      <MenuItem icon={<Search />} onClick={show}>
        Find in conversation
      </MenuItem>
    ),
  };
}
