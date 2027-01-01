import {
  maxFindQueryLength,
  skillsFeature,
  messageSecretsFeature,
  type AgentCommand,
  type GitTarget,
} from "@whaleshark/protocol";
import {
  BookBookmark,
  Bot,
  File,
  Folder,
  FolderOpen,
  GitPullRequest,
  LoaderCircle,
  Paperclip,
  MessageSquare,
  SquareSlash,
  WandSparkles,
} from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { agoText, hasFeature, useConnection, useFromSource, useSource } from "../sessions";
import { useSavedSetting } from "../saved-settings";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { readyFiles, uploaded, type Draft } from "./drafts";
import { withNotes } from "./excerpts";
import { tooLong as lengthProblem } from "./length";
import { conversationFile } from "./conversation-file";
import { useReferenceSearch } from "./reference-search";
import { offersOf, put, wordAt, type Offer } from "./offers";
import { useSavedPrompts } from "./saved-prompts";
import { useSkillText } from "./skill-text";
import { type NamedByTitle, threadOffers, type ThreadsToName, titleAt } from "./thread-offers";

const icons: Record<Offer["kind"], ReactNode> = {
  skill: <WandSparkles />,
  prompt: <BookBookmark />,
  command: <SquareSlash />,
  thread: <MessageSquare />,
  file: <File />,
  folder: <Folder />,
  project: <FolderOpen />,
  model: <Bot />,
  session: <MessageSquare />,
  side: <Paperclip />,
  pull: <GitPullRequest />,
};

function wordsOf(offer: Offer): [name: string, about: string] {
  if ("insertion" in offer) return [offer.name, offer.about];
  if ("path" in offer) {
    const split = offer.path.lastIndexOf("/") + 1;
    return [offer.path.slice(split), offer.path.slice(0, split).replace(/\/$/u, "")];
  }
  if (offer.kind === "thread") {
    const age = offer.active === null ? "" : agoText(offer.active, Date.now());
    return [offer.title, [offer.about, age].filter(Boolean).join(" · ")];
  }
  return [offer.kind === "prompt" ? offer.name : `/${offer.name}`, offer.about];
}

function keyOf(offer: Offer) {
  const key =
    "path" in offer
      ? offer.path
      : "insertion" in offer
        ? (offer.transcript?.id ?? offer.insertion)
        : "id" in offer
          ? offer.id
          : offer.name;
  return offer.kind + "/" + key;
}

const kinds = {
  project: "Project folder",
  model: "Model",
  session: "Session",
  side: "Side chat",
  pull: "Pull request",
  folder: "Folder",
  file: "File",
  thread: "Thread",
  skill: "Skill",
  command: "Command",
  prompt: "Prompt",
};

function Row({ offer, text }: { offer: Offer; text: boolean }) {
  const [name, about] = wordsOf(offer);
  return (
    <>
      <span aria-hidden className="flex shrink-0 text-muted [&_svg]:size-4">
        {"transcript" in offer && offer.transcript ? <Paperclip /> : icons[offer.kind]}
      </span>
      {offer.kind === "file" && (
        <span aria-hidden className="text-small text-muted">
          File{" "}
        </span>
      )}
      {offer.kind === "thread" && <span className="text-small text-muted">Thread </span>}
      {("insertion" in offer || offer.kind === "folder") && (
        <span className="shrink-0 text-small text-muted">
          {"transcript" in offer && offer.transcript ? "Attach " : ""}
          {kinds[offer.kind]}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
        <span
          data-testid="offer-name"
          className={
            "insertion" in offer || offer.kind === "folder"
              ? "min-w-0 wrap-anywhere"
              : "max-w-[60%] shrink-0 truncate"
          }
        >
          <Revealed text={text && offer.kind === "skill" ? offer.name : name} />
        </span>
        {about && (
          <span
            title={about}
            className={
              "insertion" in offer || offer.kind === "folder"
                ? "min-w-0 text-small text-muted wrap-anywhere"
                : "min-w-0 truncate text-small text-muted"
            }
          >
            <Revealed text={about} />
          </span>
        )}
      </span>
    </>
  );
}

type Field = RefObject<HTMLTextAreaElement | null>;

type Known = {
  skills: AgentCommand[];
  commands: AgentCommand[];
  failure?: string;
  localFailure?: string;
};

function useCommands(
  open: boolean,
  attempt: number,
  { agent, target, reports }: { agent?: string; target: GitTarget | null; reports: boolean },
  name?: string,
  model?: string | null,
): Known | undefined {
  const source = useSource();
  const connection = useConnection();
  const lists = hasFeature(connection, skillsFeature);
  const [known, setKnown] = useState<Known>();
  const session = target?.session;
  const folder = useFromSource(
    (state) => session && state?.sessions.find((row) => row.id === session)?.project,
  );
  const project = target?.project ?? folder;
  useLayoutEffect(() => {
    const custom = agent?.startsWith("acp") && hasFeature(connection, "acp-offers");
    if (!open || (!session && !project && !custom)) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function load() {
      void Promise.all([
        lists && agent && !custom
          ? source.listSkills(agent, session ? { session } : { project: project! })
          : undefined,
        custom && agent
          ? source.acpOffers({
              agent,
              target: session ? { session } : project ? { project } : undefined,
              model,
            })
          : reports && session
            ? source.listCommands(session)
            : undefined,
      ]).then(
        ([skills, commands]) => {
          if (!current) return;
          const failed = [skills, commands].find((reply) => reply && !reply.ok);
          const codex = agent === "codex" && commands?.ok && commands.value.known;
          if (custom) timer = setTimeout(load, 1500);
          const reported = commands?.ok
            ? commands.value.commands.map((row) =>
                custom && name
                  ? {
                      ...row,
                      description: [name, row.description || row.hint].filter(Boolean).join(" · "),
                    }
                  : row,
              )
            : [];
          const listed = skills?.ok ? skills.value.skills : [];
          const readable = new Set(
            listed.filter((row) => row.canInsertText).map((row) => row.name),
          );
          const ordered = codex
            ? [...reported].sort((a, b) => a.name.localeCompare(b.name))
            : reported;
          setKnown({
            skills: codex
              ? ordered
                  .filter((row) => row.skill)
                  .map((row) => ({
                    ...row,
                    canInsertText: readable.has(row.name) ? true : undefined,
                  }))
              : listed,
            commands: ordered.map(({ canInsertText: _, ...command }) => command),
            localFailure: skills?.ok ? skills.value.localFailure : undefined,
            ...(failed && !failed.ok && { failure: failed.failure.message }),
          });
        },
        () => {
          if (current)
            setKnown({ skills: [], commands: [], failure: "Could not list skills. Try again." });
        },
      );
    }
    load();
    return () => {
      current = false;
      clearTimeout(timer);
      setKnown(undefined);
    };
  }, [source, connection, open, attempt, agent, session, project, lists, reports, name, model]);
  return known;
}

const noThreads: readonly NamedByTitle[] = [];
const nothing = () => () => {};

export function useSuggestions(
  field: Field,
  draft: Draft,
  value: string,
  change: (next: string, command?: string) => void,
  target: GitTarget | null,
  agent: string | undefined,
  /** Whether the agent reports commands of its own. */
  reports: boolean,
  takesFiles: boolean,
  /** Whether there can be skills or commands to list. */
  skilled: boolean,
  /** The threads that a message can name, in the chat of a project. */
  toName?: ThreadsToName,
  secret?: (start: number, end: number) => void,
  offerName?: string,
  offerModel?: string | null,
  defaults = false,
) {
  const id = useId();
  const source = useSource();
  const connection = useConnection();
  const pending = useRef<AbortController | null>(null);
  const [preparation, setPreparation] = useState<{ offer: Offer; failure?: string }>();
  const cancel = () => {
    pending.current?.abort();
    pending.current = null;
    setPreparation(undefined);
  };
  const prompts = useSavedPrompts();
  const [showSkills] = useSavedSetting("composer.showSkillsInSlash");
  const [attempt, setAttempt] = useState(0);
  const fromMenu = useRef<number | null>(null);
  const [caret, setCaret] = useState<number | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const skillText = useSkillText(field, draft, value, caret, target, agent, change, close);
  const readThreads = () => toName?.threads() ?? noThreads;
  const threads = useSyncExternalStore(toName?.subscribe ?? nothing, readThreads, readThreads);
  const [ages, setAges] = useState<ReadonlyMap<string, number>>(new Map());
  const begin = () => {
    skillText.cancel();
    setChosen(null);
    if (toName) setAges(new Map(threads.map(({ id, active }) => [id, active])));
  };
  const afterPick = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!target && !secret && !defaults) setCaret(null);
  }, [target, secret, defaults]);
  const found =
    caret !== null && (target || secret || defaults)
      ? (wordAt(value, caret) ?? titleAt(value, caret, threads))
      : null;
  const word =
    (!target && found?.sign !== "/") ||
    (found?.sign === "/" &&
      !skilled &&
      !prompts.length &&
      !(secret && "secret".startsWith(found.query))) ||
    (found?.sign === ":" && !skillText.supported)
      ? null
      : found;
  const slash = word?.sign === "/";
  const text = word?.sign === ":";
  const names = slash || text;
  const { choice } = skillText;
  const query = word?.sign === "@" || word?.sign === "#" ? word.query : undefined;
  const isTitle = query !== undefined && /\s/u.test(query);
  const tooLong = query !== undefined && Array.from(query).length > maxFindQueryLength;
  const noFiles = tooLong || isTitle;
  const known = useCommands(names, attempt, { agent, target, reports }, offerName, offerModel);
  const search = useReferenceSearch(
    target,
    !noFiles && !names && word ? word : undefined,
    attempt,
    draft,
  );
  const loading = preparation
    ? !preparation.failure
    : choice
      ? !choice.failure
      : names
        ? !known
        : !noFiles && (search?.loading ?? true);
  const warning = names || preparation ? undefined : search?.warning;
  const revision = draft.revision;
  useLayoutEffect(() => {
    setPreparation(undefined);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [source, connection, draft, revision, value, caret, target?.project, target?.session, agent]);
  const rows: Offer[] = [];
  let message: string | undefined;
  let retry: (() => void) | undefined;
  if (preparation) {
    message = preparation.failure ?? "Attaching conversation…";
    if (preparation.failure) retry = () => pick(preparation.offer);
  } else if (choice && word) {
    message = choice.failure ?? "Reading skill…";
    if (choice.failure) retry = () => void skillText.read(choice.name, word);
  } else if (names) {
    const mode = text
      ? "text"
      : showSkills || fromMenu.current === word.start
        ? "all"
        : "withoutSkills";
    if (known) rows.push(...offersOf(known.skills, prompts, known.commands, word.query, mode));
    if (
      slash &&
      secret &&
      !rows.some((row) => row.kind === "command" && row.name === "secret") &&
      (word.query || ((known || !target) && hasFeature(connection, messageSecretsFeature))) &&
      "secret".startsWith(word.query)
    )
      rows.push({ kind: "command", name: "secret", about: "Add secret" });
    const failure = known?.failure ?? (text ? known?.localFailure : undefined);
    // Most words with a slash in them are paths, so only a bare / says that there is nothing.
    if (loading) message = "Loading…";
    else if (!rows.length && (text || !word.query || failure)) {
      message =
        failure ??
        (text
          ? "No skills to insert."
          : mode === "withoutSkills"
            ? "No prompts or commands found."
            : "No skills found.");
      if (failure) retry = () => setAttempt((number) => number + 1);
    }
  } else if (word) {
    if (toName && word.sign === "@") rows.push(...threadOffers(threads, word.query, ages));
    if (!noFiles && search) rows.push(...search.rows);
    const none =
      word.sign === "#"
        ? "No pull request matches."
        : toName
          ? "Nothing fits."
          : word.query
            ? "No matches."
            : "No file matches.";
    if (search?.failure && !noFiles) {
      message = search.failure;
      retry = () => setAttempt((number) => number + 1);
    } else if (!rows.length) message = loading ? "Loading…" : (warning ?? none);
  }
  const shown = !!word && (rows.length > 0 || message !== undefined);
  const active = Math.max(
    rows.findIndex((row) => keyOf(row) === chosen),
    0,
  );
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
  function close() {
    cancel();
    skillText.cancel();
    fromMenu.current = null;
    setCaret(null);
  }
  const pick = (offer: Offer) => {
    if (!word) return;
    if (text && offer.kind === "skill") return void skillText.read(offer.name, word);
    if (secret && offer.kind === "command" && offer.name === "secret") {
      close();
      secret(word.start, word.end);
      return;
    }
    const next = put(value, word, offer);
    if ("insertion" in offer && offer.transcript) {
      const { excerpts, chips, command } = draft.read();
      const failure = lengthProblem(next.text, withNotes(excerpts, readyFiles(chips)), command);
      if (failure) return setPreparation({ offer, failure });
      if (!takesFiles) return setPreparation({ offer, failure: "The agent does not take files." });
      const controller = new AbortController();
      pending.current = controller;
      setPreparation({ offer });
      void conversationFile(source, draft, offer, controller.signal).then(
        (file) => {
          if (
            controller.signal.aborted ||
            draft.revision !== revision ||
            source.getConnection() !== connection
          )
            return;
          close();
          afterPick.current = next.caret;
          change(next.text);
          draft.update({ chips: [...draft.read().chips, ...uploaded([file])] });
          field.current?.focus();
        },
        (error: unknown) => {
          if (!controller.signal.aborted)
            setPreparation({
              offer,
              failure:
                error instanceof Error ? error.message : "Could not attach the conversation.",
            });
        },
      );
      return;
    }
    if (field.current && next.text.length > field.current.maxLength) return close();
    close();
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
    fromMenu.current = sign === "/" ? afterPick.current - 1 : null;
    setCaret(afterPick.current);
    begin();
    change(before + written + (/^\S/u.test(after) ? " " : "") + after);
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      shown &&
      event.key === "Enter" &&
      !event.shiftKey &&
      (loading || (retry && (names || preparation))) &&
      (!rows.length || event.ctrlKey || event.metaKey || event.altKey)
    ) {
      event.preventDefault();
      if (retry && !loading && !event.repeat) retry();
      return true;
    }
    if (!shown || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
    const row = rows[active];
    if (event.key === "Escape") close();
    else if (row && (event.key === "Enter" || event.key === "Tab")) {
      if (!event.repeat) pick(row);
    } else if (row && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const next = (active + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
      setChosen(keyOf(rows[next]!));
    } else return false;
    event.preventDefault();
    return true;
  };
  const move = (element: HTMLTextAreaElement) => {
    if (fromMenu.current !== null) {
      const next = wordAt(element.value, element.selectionStart);
      if (next?.sign !== "/" || next.start !== fromMenu.current) fromMenu.current = null;
    }
    setCaret(element.selectionStart === element.selectionEnd ? element.selectionStart : null);
    begin();
  };
  return {
    open: shown,
    threads,
    close,
    start,
    keyDown,
    props: {
      ...(shown && {
        role: "combobox",
        "aria-busy": loading,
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
        aria-label={
          names
            ? "Skills"
            : word.sign === "#"
              ? "Pull requests"
              : toName
                ? "Threads and files"
                : "Files"
        }
        aria-busy={loading}
        className="-mx-1.5 min-h-9 max-h-72 overflow-y-auto border-b border-line px-1.5 pb-1.5 text-ui"
        onMouseDown={(event) => event.preventDefault()}
      >
        {loading && rows.length > 0 && (
          <LoaderCircle aria-label="Loading" className="mx-2 size-4 animate-spin text-muted" />
        )}
        {message && (
          <div className="flex items-center gap-1 px-2 py-1.5 text-small">
            <span
              role="status"
              className={retry ? "flex-1 text-error wrap-anywhere" : "flex-1 text-muted"}
            >
              <Revealed text={message} />
            </span>
            {retry && (
              <Button size="small" onClick={retry}>
                Retry
              </Button>
            )}
            {(choice || retry || preparation) && (
              <Button size="small" variant="quiet" onClick={close}>
                Dismiss
              </Button>
            )}
          </div>
        )}
        {rows.map((offer, i) => (
          <div
            role="option"
            aria-description={kinds[offer.kind]}
            key={i}
            id={`${id}-${i}`}
            aria-selected={i === active}
            className="flex min-w-0 cursor-pointer items-center gap-2 rounded-mark px-2 py-1.5 hover:bg-hover aria-selected:bg-accent-soft aria-selected:outline-2 aria-selected:-outline-offset-2 aria-selected:outline-accent"
            onClick={() => pick(offer)}
          >
            <Row offer={offer} text={text} />
            {slash && skillText.supported && offer.kind === "skill" && offer.canInsertText && (
              <Button
                size="small"
                variant="quiet"
                className="ml-auto shrink-0 text-accent"
                aria-label={`Insert as text: ${offer.name}`}
                onClick={(event) => {
                  event.stopPropagation();
                  void skillText.read(offer.name, word);
                }}
              >
                Insert as text
              </Button>
            )}
          </div>
        ))}
        {rows.length > 0 && warning && (
          <div className="px-2 py-1.5 text-small text-muted">{warning}</div>
        )}
      </div>
    ),
  };
}
