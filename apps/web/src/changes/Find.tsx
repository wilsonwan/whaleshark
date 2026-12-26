import { CaseSensitive, ChevronDown, ChevronUp, X } from "lucide-react";
import {
  createContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useEffectEvent,
  type RefObject,
} from "react";
import type { DiffMatch, Hunk } from "../diff";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { PathText } from "../git";
import { count } from "../ui/count";

export const CurrentMatch = createContext<Match | undefined>(undefined);

interface Match extends DiffMatch {
  key: string;
  change: number;
}

interface Searchable {
  hunks?: readonly Hunk[];
  linesOmitted?: number;
}

interface Found {
  total: number;
  at?: (index: number) => Match | undefined;
  skipped?: string;
  partial?: string;
}

function find(
  key: string,
  path: string,
  changes: readonly Searchable[] | null,
  pattern: RegExp,
): Found {
  if (!changes) return { total: 0, skipped: path };
  const omitted = changes.some((edit) => edit.linesOmitted);
  if (omitted && !changes.some((edit) => edit.hunks?.some((hunk) => hunk.lines.length)))
    return { total: 0, skipped: path };
  let total = 0;
  const lines: {
    change: number;
    hunk: number;
    row: number;
    offset: number;
    text: string;
    first: number;
  }[] = [];
  for (const [change, edit] of changes.entries()) {
    let offset = 0;
    for (const [hunk, part] of (edit.hunks ?? []).entries()) {
      for (const [row, { text }] of part.lines.entries()) {
        const first = total;
        while (pattern.test(text)) total++;
        if (total > first) lines.push({ change, hunk, row, offset, text, first });
        offset++;
      }
    }
  }
  return {
    total,
    partial: omitted ? path : undefined,
    at(index) {
      const line = lines.findLast((one) => one.first <= index);
      if (!line) return;
      const { text, first, ...place } = line;
      let current = first;
      for (const match of text.matchAll(pattern)) {
        if (current++ === index)
          return { key, ...place, start: match.index, end: match.index + match[0].length };
      }
    },
  };
}

export interface Search {
  pattern: RegExp;
  files: Map<string, Found>;
  update: () => void;
}

export function useFindFile(
  search: Search | null,
  key: string,
  path: string,
  changes: readonly Searchable[] | null | undefined,
) {
  useEffect(() => {
    if (!search || changes === undefined) return;
    search.files.set(key, find(key, path, changes, search.pattern));
    search.update();
    return () => {
      search.files.delete(key);
      search.update();
    };
  }, [search, key, path, changes]);
}

function Names({ label, names }: { label: string; names: Set<string> }) {
  if (!names.size) return null;
  return (
    <p className="max-h-16 overflow-auto px-3 pb-1 text-small text-muted">
      {label}:{" "}
      {[...names].map((name, index) => (
        <span key={name}>
          {index ? ", " : ""}
          <PathText text={name} />
        </span>
      ))}
    </p>
  );
}

export function useFind(
  body: RefObject<HTMLDivElement | null>,
  keys: readonly string[],
  fold: (key: string, open: boolean) => void,
) {
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLElement>(null);
  const [text, setText] = useState<string | null>(null);
  const [sensitive, setSensitive] = useState(false);
  const [selection, setSelection] = useState({ position: 0 });
  const [, update] = useReducer((n: number) => n + 1, 0);
  const open = text !== null;
  const search = useMemo<Search | null>(
    () =>
      open && text
        ? {
            pattern: new RegExp(
              text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
              sensitive ? "gu" : "giu",
            ),
            files: new Map(),
            update,
          }
        : null,
    [open, text, sensitive],
  );
  let total = 0;
  let selected: Found | undefined;
  let first: Found | undefined;
  let before = 0;
  const skipped = new Set<string>();
  const partial = new Set<string>();
  let pending = false;
  if (search)
    for (const key of keys) {
      const file = search.files.get(key);
      if (!file) {
        pending = true;
        continue;
      }
      if (file.skipped) skipped.add(file.skipped);
      if (file.partial) partial.add(file.partial);
      if (file.total) first ??= file;
      if (!selected && selection.position < total + file.total) {
        selected = file;
        before = total;
      }
      total += file.total;
    }
  const index = selected ? selection.position : 0;
  const match = useMemo(
    () => (selected ? selected.at?.(selection.position - before) : first?.at?.(0)),
    [selected, selection, before, first],
  );
  useLayoutEffect(() => {
    if (match) fold(match.key, true);
  }, [match, fold]);
  useLayoutEffect(() => {
    if (open) input.current?.focus();
    else if (back.current) {
      const target = back.current.isConnected ? back.current : body.current;
      target?.focus({ preventScroll: true });
      back.current = null;
    }
  }, [open, body]);
  const edit = (next: string | null) => {
    setSelection({ position: 0 });
    setText(next);
  };
  const close = () => edit(null);
  const move = (step: number) => {
    if (total) setSelection({ position: (index + step + total) % total });
    input.current?.focus();
  };
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      if (event.repeat) return;
      if (open) {
        input.current?.focus();
        input.current?.select();
      } else {
        back.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        edit("");
      }
    } else if (open && event.key === "Escape") {
      event.preventDefault();
      close();
    }
  });
  useEffect(() => {
    const panel = body.current?.closest<HTMLElement>('[role="tabpanel"]') ?? body.current;
    if (!panel) return;
    const tab = document.getElementById(panel.getAttribute("aria-labelledby") ?? "");
    panel.addEventListener("keydown", onKeyDown);
    tab?.addEventListener("keydown", onKeyDown);
    return () => {
      panel.removeEventListener("keydown", onKeyDown);
      tab?.removeEventListener("keydown", onKeyDown);
    };
  }, [body]);
  const field = open ? (
    <div className="shrink-0 border-b border-line">
      <div className="flex items-center gap-1 px-3 py-1.5">
        <Input
          ref={input}
          data-changes-find=""
          className="max-w-72"
          aria-label="Find in changes"
          placeholder="Find in changes"
          value={text}
          onChange={(event) => edit(event.target.value)}
          onKeyDown={(event) => {
            if (event.defaultPrevented || event.key !== "Enter" || event.nativeEvent.isComposing)
              return;
            event.preventDefault();
            move(event.shiftKey ? -1 : 1);
          }}
        />
        {text ? (
          <>
            <span role="status" className="shrink-0 px-1 text-small text-muted">
              {pending ? "Searching…" : `${total ? count(index + 1) : 0} of ${count(total)}`}
            </span>
            <IconButton
              label="Match case"
              icon={<CaseSensitive />}
              pressed={sensitive}
              onPressedChange={(value) => {
                setSensitive(value);
                setSelection({ position: 0 });
                input.current?.focus();
              }}
            />
            <IconButton
              label="Previous match"
              icon={<ChevronUp />}
              disabled={!match}
              onClick={() => move(-1)}
            />
            <IconButton
              label="Next match"
              icon={<ChevronDown />}
              disabled={!match}
              onClick={() => move(1)}
            />
          </>
        ) : null}
        <IconButton label="Close find" icon={<X />} onClick={close} />
      </div>
      <Names label="Not searched" names={skipped} />
      <Names label="Only the lines shown were searched" names={partial} />
    </div>
  ) : null;
  return { search, match, field };
}
