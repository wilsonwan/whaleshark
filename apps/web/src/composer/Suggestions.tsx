import {
  maxFindPaths,
  maxFindQueryLength,
  skillsFeature,
  type AgentCommand,
  type FilesFindResult,
  type GitTarget,
} from "@whaleshark/protocol";
import { BookBookmark, File, SquareSlash, WandSparkles } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { hasFeature, useConnection, useSource, type Outcome } from "../sessions";
import { Revealed } from "../ui/Revealed";
import { offersOf, put, wordAt, type Offer } from "./offers";
import { useSavedPrompts } from "./saved-prompts";

const icons: Record<Offer["kind"], ReactNode> = {
  skill: <WandSparkles />,
  prompt: <BookBookmark />,
  command: <SquareSlash />,
  file: <File />,
};

function Row({ offer }: { offer: Offer }) {
  const split = offer.kind === "file" ? offer.path.lastIndexOf("/") + 1 : 0;
  const [name, about] =
    offer.kind === "file"
      ? [offer.path.slice(split), offer.path.slice(0, split).replace(/\/$/u, "")]
      : [offer.kind === "prompt" ? offer.name : `/${offer.name}`, offer.about];
  return (
    <>
      <span aria-hidden className="flex shrink-0 text-muted [&_svg]:size-4">
        {icons[offer.kind]}
      </span>
      <span data-testid="offer-name" className="max-w-[60%] shrink-0 truncate">
        <Revealed text={name} />
      </span>
      {about && (
        <span title={about} className="min-w-0 truncate text-small text-muted">
          <Revealed text={about} />
        </span>
      )}
    </>
  );
}

type Field = RefObject<HTMLTextAreaElement | null>;

type Known = { skills: AgentCommand[]; commands: AgentCommand[]; failure?: string };

/** What the server knows for `/`, asked once for each time the list opens. */
function useCommands(
  open: boolean,
  { agent, target, reports }: { agent?: string; target: GitTarget | null; reports: boolean },
): Known | undefined {
  const source = useSource();
  const lists = hasFeature(useConnection(), skillsFeature);
  const [known, setKnown] = useState<Known>();
  const session = target?.session;
  const project = target?.project;
  useLayoutEffect(() => {
    if (!open || !agent || (!session && !project)) return;
    let current = true;
    void Promise.all([
      lists ? source.listSkills(agent, session ? { session } : { project: project! }) : undefined,
      reports && session ? source.listCommands(session) : undefined,
    ]).then(([skills, commands]) => {
      if (!current) return;
      const failed = [skills, commands].find((reply) => reply && !reply.ok);
      const codex = agent === "codex" && commands?.ok && commands.value.known;
      const reported = commands?.ok ? commands.value.commands : [];
      setKnown({
        skills: skills?.ok && !codex ? skills.value.skills : [],
        commands: codex ? [...reported].sort((a, b) => a.name.localeCompare(b.name)) : reported,
        ...(failed && !failed.ok && { failure: failed.failure.message }),
      });
    });
    return () => {
      current = false;
      setKnown(undefined);
    };
  }, [source, open, agent, session, project, lists, reports]);
  return known;
}

/** How long typing pauses before the next search, in milliseconds. */
const searchDelay = 120;

type Found = { query: string; reply: Outcome<FilesFindResult> };

/** The files for `query`. While a search runs, what is left of the files found before. */
function useFiles(target: GitTarget | null, query: string | undefined) {
  const source = useSource();
  const [found, setFound] = useState<Found>();
  const session = target?.session;
  const project = target?.project;
  const searching = useRef(false);
  const open = query !== undefined;
  useLayoutEffect(() => {
    if (!open) return;
    return () => {
      searching.current = false;
      setFound(undefined);
    };
  }, [source, session, project, open]);
  useEffect(() => {
    if (query === undefined || (!session && !project)) return;
    let current = true;
    const search = () =>
      void source.findFiles(session ? { session } : { project: project! }, query).then((reply) => {
        if (current) setFound({ query, reply });
      });
    const wait = setTimeout(search, searching.current ? searchDelay : 0);
    searching.current = true;
    return () => {
      current = false;
      clearTimeout(wait);
    };
  }, [source, session, project, query]);
  if (!found || query === undefined || found.query === query) return found?.reply;
  if (!found.reply.ok) return undefined;
  const needle = query.toLowerCase();
  const paths = found.reply.value.paths.filter((path) => path.toLowerCase().includes(needle));
  return paths.length ? { ok: true as const, value: { ...found.reply.value, paths } } : undefined;
}

export function useSuggestions(
  field: Field,
  value: string,
  change: (next: string, command?: string) => void,
  target: GitTarget | null,
  agent: string | undefined,
  /** Whether the agent reports commands of its own. */
  reports: boolean,
  /** Whether there can be skills or commands to list. */
  skilled: boolean,
) {
  const id = useId();
  const prompts = useSavedPrompts();
  const [caret, setCaret] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const afterPick = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!target) setCaret(null);
  }, [target]);
  const found = caret !== null && target ? wordAt(value, caret) : null;
  const word = found?.sign === "/" && !skilled && !prompts.length ? null : found;
  const slash = word?.sign === "/";
  const query = word?.sign === "@" ? word.query : undefined;
  const tooLong = query !== undefined && Array.from(query).length > maxFindQueryLength;
  const known = useCommands(slash, { agent, target, reports });
  const files = useFiles(target, tooLong ? undefined : query);
  const loading = slash ? !known : !tooLong && !files;
  const warning =
    !slash && files?.ok && !files.value.complete ? "Not every file was searched." : null;
  const rows: Offer[] = [];
  let message: string | undefined;
  if (slash) {
    if (known) rows.push(...offersOf(known.skills, prompts, known.commands, word.query));
    // Most words with a slash in them are paths, so only a bare / says that there is nothing.
    if (loading || (!rows.length && !word.query))
      message = known ? (known.failure ?? "No skills found.") : "Loading…";
  } else if (word) {
    if (files?.ok)
      rows.push(
        ...files.value.paths.slice(0, maxFindPaths).map((path): Offer => ({ kind: "file", path })),
      );
    if (tooLong) message = "No file matches.";
    else if (!files) message = "Loading…";
    else if (!files.ok) message = files.failure.message;
    else if (!rows.length) message = warning ?? "No file matches.";
  }
  const shown = !!word && (rows.length > 0 || message !== undefined);
  const active = rows[index] === undefined ? 0 : index;
  const selected = rows.length ? `${id}-${active}` : undefined;
  useLayoutEffect(() => {
    const nearest = { block: "nearest", container: "nearest" } as const;
    if (selected) document.getElementById(selected)?.scrollIntoView?.(nearest);
  }, [selected]);
  useLayoutEffect(() => {
    const position = afterPick.current;
    if (position === null) return;
    afterPick.current = null;
    field.current?.setSelectionRange(position, position);
  });
  const close = () => setCaret(null);
  const pick = (offer: Offer) => {
    if (!word) return;
    const next = put(value, word, offer);
    close();
    if (field.current && next.text.length > field.current.maxLength) return;
    afterPick.current = next.caret;
    change(next.text, offer.kind === "command" ? "/" + offer.name : undefined);
    field.current?.focus();
  };
  /** Writes the sign that opens a list at the caret. */
  const start = (sign: "@" | "/") => {
    const element = field.current;
    if (!element) return;
    const before = value.slice(0, element.selectionStart);
    const after = value.slice(element.selectionEnd);
    const written = (/\S$/u.test(before) ? " " : "") + sign;
    afterPick.current = before.length + written.length;
    setCaret(afterPick.current);
    setIndex(0);
    change(before + written + (/^\S/u.test(after) ? " " : "") + after);
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!shown || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
    const row = rows[active];
    if (event.key === "Escape") close();
    else if ((event.key === "Enter" && (row || loading)) || (event.key === "Tab" && row)) {
      if (row && !event.repeat) pick(row);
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
    open: shown,
    start,
    keyDown,
    props: {
      ...(shown && {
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
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
        move(event.currentTarget);
        change(event.currentTarget.value);
      },
    },
    list: shown && (
      <div
        role="listbox"
        id={id}
        aria-label={slash ? "Skills" : "Files"}
        className="-mx-1.5 min-h-9 max-h-72 overflow-y-auto border-b border-line px-1.5 pb-1.5 text-ui"
        onMouseDown={(event) => event.preventDefault()}
      >
        {message && (
          <div role="status" className="px-2 py-1.5 text-small text-muted">
            <Revealed text={message} />
          </div>
        )}
        {rows.map((offer, i) => (
          <div
            role="option"
            key={i}
            id={`${id}-${i}`}
            aria-selected={i === active}
            className="flex min-w-0 cursor-pointer items-center gap-2 rounded-mark px-2 py-1.5 hover:bg-hover aria-selected:bg-accent-soft aria-selected:outline-2 aria-selected:-outline-offset-2 aria-selected:outline-accent"
            onClick={() => pick(offer)}
          >
            <Row offer={offer} />
          </div>
        ))}
        {rows.length > 0 && warning && (
          <div className="px-2 py-1.5 text-small text-muted">{warning}</div>
        )}
      </div>
    ),
  };
}
