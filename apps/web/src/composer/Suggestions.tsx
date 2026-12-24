import {
  maxFindPaths,
  maxFindQueryLength,
  type AgentCommand,
  type FilesFindResult,
  type GitTarget,
  type SessionsCommandsResult,
} from "@whaleshark/protocol";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useSource, type Outcome } from "../sessions";
import { Revealed } from "../ui/Revealed";

type Word = { kind: "Commands" | "Files"; start: number; end: number; query: string };

function wordAt(text: string, caret: number, commands: boolean): Word | null {
  const before = text.slice(0, caret);
  if (commands && /^\/\S*$/u.test(before)) {
    const first = text.match(/^\/(\S*)/u)!;
    return { kind: "Commands", start: 0, end: first[0].length, query: first[1]! };
  }
  const mention = /(?:^|\s)@(\S*)$/u.exec(before);
  if (!mention) return null;
  const query = mention[1]!;
  return { kind: "Files", start: caret - query.length - 1, end: caret, query };
}

function matches(commands: AgentCommand[], query: string) {
  const needle = query.toLowerCase();
  const first: AgentCommand[] = [];
  const other: AgentCommand[] = [];
  for (const command of commands) {
    const name = command.name.toLowerCase();
    if (name.startsWith(needle)) first.push(command);
    else if (name.includes(needle)) other.push(command);
  }
  return first.concat(other).slice(0, 50);
}

function Row({ item }: { item: AgentCommand | string }) {
  if (typeof item === "string") {
    const split = item.lastIndexOf("/") + 1;
    return (
      <>
        <Revealed text={item.slice(split)} />
        {split > 0 && (
          <span className="ml-2 text-muted">
            <Revealed text={item.slice(0, split)} />
          </span>
        )}
      </>
    );
  }
  return (
    <>
      <span className="font-code">
        /<Revealed text={item.name} />
      </span>
      {item.hint && (
        <span className="ml-2 text-muted">
          <Revealed text={item.hint} />
        </span>
      )}
      {item.description && (
        <div title={item.description} className="line-clamp-2 text-small font-normal text-muted">
          <Revealed text={item.description} />
        </div>
      )}
    </>
  );
}

type Field = RefObject<HTMLTextAreaElement | null>;

function useResults(
  commandSession: string | undefined,
  agent: string | undefined,
  target: GitTarget | null,
  query: string | undefined,
) {
  const source = useSource();
  const [commands, setCommands] = useState<Outcome<SessionsCommandsResult>>();
  const [files, setFiles] = useState<Outcome<FilesFindResult>>();
  const running = useRef(false);
  const waiting = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!commandSession) return;
    let current = true;
    void source.listCommands(commandSession).then((reply) => {
      if (current) setCommands(reply);
    });
    return () => {
      current = false;
      setCommands(undefined);
    };
  }, [source, commandSession, agent]);

  const session = target?.session;
  const project = target?.project;
  useLayoutEffect(() => {
    if (query === undefined || (!session && !project)) return;
    let current = true;
    const search = () => {
      waiting.current = null;
      running.current = true;
      void source.findFiles(session ? { session } : { project: project! }, query).then((reply) => {
        if (current) setFiles(reply);
        running.current = false;
        waiting.current?.();
      });
    };
    if (running.current) waiting.current = search;
    else search();
    return () => {
      current = false;
      waiting.current = null;
      setFiles(undefined);
    };
  }, [source, session, project, query]);
  return { commands, files };
}

function usePosition(field: Field, open: boolean) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const anchor = field.current;
    const layer = list.current;
    if (!open || !anchor || !layer) return;
    const place = () => {
      const { left, width, top } = anchor.getBoundingClientRect();
      layer.style.left = `${left}px`;
      layer.style.width = `${width}px`;
      layer.style.bottom = `${window.innerHeight - top + 10}px`;
      layer.style.maxHeight = `min(18rem, ${Math.max(0, top - 16)}px)`;
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(anchor);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [field, open]);
  return list;
}

export function useSuggestions(
  field: Field,
  value: string,
  change: (next: string) => void,
  target: GitTarget | null,
  agent: string | undefined,
) {
  const id = useId();
  const [caret, setCaret] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const afterPick = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!target) setCaret(null);
  }, [target]);
  const word = caret !== null && target ? wordAt(value, caret, !!agent) : null;
  const command = word?.kind === "Commands";
  const query = word?.kind === "Files" ? word.query : undefined;
  const tooLong = query !== undefined && Array.from(query).length > maxFindQueryLength;
  const { commands, files } = useResults(
    command ? target?.session : undefined,
    agent,
    target,
    tooLong ? undefined : query,
  );
  const rows: (AgentCommand | string)[] = [];
  let message: string | undefined;
  const result = command ? commands : files;
  if (tooLong) message = "No file matches.";
  else if (!result) message = "Loading…";
  else if (!result.ok) message = result.failure.message;
  else if (command && commands?.ok) {
    if (!commands.value.known) message = "Commands are listed once the agent has started.";
    else {
      rows.push(...matches(commands.value.commands, word.query));
      if (!rows.length) message = "No command matches.";
    }
  } else if (files?.ok) {
    rows.push(...files.value.paths.slice(0, maxFindPaths));
    if (!rows.length) message = "No file matches.";
  }
  const active = rows[index] === undefined ? 0 : index;
  const list = usePosition(field, !!word);
  const selected = rows.length ? `${id}-${active}` : undefined;
  useLayoutEffect(() => {
    if (selected) document.getElementById(selected)?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  useLayoutEffect(() => {
    const position = afterPick.current;
    if (position === null) return;
    afterPick.current = null;
    field.current?.setSelectionRange(position, position);
  });
  const close = () => setCaret(null);
  const pick = (row: AgentCommand | string) => {
    if (!word) return;
    const insert =
      typeof row === "string" ? `@${/\s/u.test(row) ? `"${row}"` : row} ` : `/${row.name} `;
    const next = value.slice(0, word.start) + insert + value.slice(word.end);
    close();
    if (field.current && next.length > field.current.maxLength) return;
    afterPick.current = word.start + insert.length;
    change(next);
    field.current?.focus();
  };
  /** Writes the sign that opens a list, at the caret or, for a command, where it counts. */
  const start = (sign: "@" | "/") => {
    const element = field.current;
    if (!element) return;
    const [from, to] = sign === "/" ? [0, 0] : [element.selectionStart, element.selectionEnd];
    const [before, after] = [value.slice(0, from), value.slice(to)];
    const written = (/\S$/u.test(before) ? " " : "") + sign;
    afterPick.current = from + written.length;
    setCaret(afterPick.current);
    setIndex(0);
    change(before + written + (/^\S/u.test(after) ? " " : "") + after);
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!word || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
    const row = rows[active];
    if (event.key === "Escape") close();
    else if (row && (event.key === "Enter" || event.key === "Tab")) {
      if (!event.repeat) pick(row);
    } else if (row && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      setIndex((active + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
    } else return false;
    event.preventDefault();
    return true;
  };
  const move = (element: HTMLTextAreaElement) => {
    setCaret(element.selectionStart === element.selectionEnd ? element.selectionStart : null);
    setIndex(0);
  };
  return {
    open: !!word,
    start,
    keyDown,
    props: {
      ...(word && {
        role: "combobox",
        "aria-expanded": true,
        "aria-controls": id,
        "aria-activedescendant": selected,
        "aria-autocomplete": "list" as const,
      }),
      onBlur: close,
      onSelect: () => {
        if (
          word &&
          field.current &&
          (field.current.selectionStart !== caret || field.current.selectionEnd !== caret)
        )
          move(field.current);
      },
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
        move(event.currentTarget);
        change(event.currentTarget.value);
      },
    },
    list:
      word &&
      createPortal(
        <div
          ref={list}
          role="listbox"
          id={id}
          aria-label={word.kind}
          className="floating-layer fixed z-50 overflow-y-auto rounded-card p-1 text-ui wrap-anywhere"
        >
          {message && (
            <div role="status" className="p-2 text-small">
              <Revealed text={message} />
            </div>
          )}
          {rows.map((row, i) => (
            <div
              role="option"
              key={i}
              id={`${id}-${i}`}
              aria-selected={i === active}
              className="cursor-pointer rounded-mark px-2 py-1 hover:bg-hover aria-selected:bg-accent-soft aria-selected:font-medium"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(row)}
            >
              <Row item={row} />
            </div>
          ))}
          {!command && files?.ok && !files.value.complete && (
            <div className="p-2 text-small text-muted">Not every file was searched.</div>
          )}
        </div>,
        document.body,
      ),
  };
}
