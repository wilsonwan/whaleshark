import type { ScheduleRun } from "@whaleshark/protocol";
import { ArrowLeft, Ellipsis, Server } from "lucide-react";
import { useRef, useState } from "react";
import { AgentMark } from "../agent-line";
import { useMachineName } from "../machines";
import { useAgentName, useModelName } from "../new-session";
import { modeName } from "../permissions";
import { ProjectIcon } from "../projects";
import {
  type Session,
  projectName,
  useMinuteClock,
  useSessionReference,
  useSource,
  useSourceState,
} from "../sessions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { DetailSection, ItemColumns } from "../ui/ItemColumns";
import { useListBeside } from "../ui/ListDetail";
import { Menu } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { Switch } from "../ui/Switch";
import { SessionLink, useDetail, whole } from "./Links";
import { MoreItems } from "./MoreItems";
import { Runs, when } from "./Runs";
import { firstLine, hidden, ScriptText } from "./Script";
import { oldScriptAdvice, type Detail, type Row, type Schedules } from "./source";
import { nextFull, whenText } from "./timing";
import { TooOld } from "../connection";

/** Prompts up to these sizes are shown whole. */
const shortPrompt = { characters: 700, lines: 10 };

function Prompt({ text }: { text: string }) {
  const [all, showAll] = useState(false);
  const long =
    text.length > shortPrompt.characters || text.split(/\r\n?|\n/).length > shortPrompt.lines;
  return (
    <section aria-label="Prompt" className="flex flex-col items-start gap-1">
      <p className={"whitespace-pre-wrap" + (long && !all ? " line-clamp-8" : "")}>
        <Revealed text={text} controls />
      </p>
      {long && (
        <Button
          size="small"
          variant="quiet"
          className="-ml-3"
          aria-expanded={all}
          onClick={() => showAll(!all)}
        >
          {all ? "Show less" : "Show all"}
        </Button>
      )}
    </section>
  );
}

function baseText({
  base,
  hint,
}: NonNullable<Extract<Detail["target"], { kind: "new" }>["worktree"]>) {
  const from =
    base.kind === "current"
      ? "From the current commit"
      : "From " + (base.kind === "local" ? base.branch : base.remote + "/" + base.branch);
  return hint ? `${from}, named after “${hint}”` : from;
}

function ScriptSection({ script }: { script: string }) {
  return (
    <DetailSection title="Script first">
      <Dialog
        title="Script first"
        description="It runs before the agent, as your user, and decides if there is work."
        size="large"
        trigger={
          <button
            type="button"
            aria-label="Show the script"
            className="max-w-full self-start truncate rounded-mark bg-control px-1.5 py-0.5 font-code text-code hover:bg-control-hover"
          >
            <Revealed text={firstLine(script) || "Show the script"} controls />
          </button>
        }
      >
        {hidden(script) && <p role="alert">Hidden characters are marked.</p>}
        <div className="overflow-auto rounded-row bg-fill px-3 py-2">
          <ScriptText text={script} />
        </div>
      </Dialog>
    </DetailSection>
  );
}

function Continues({
  target: { session, delivery },
}: {
  target: Extract<Detail["target"], { kind: "self" }>;
}) {
  const link = <SessionLink id={session} />;
  if (delivery === "fresh") return <>Starts fresh in {link} each time</>;
  if (delivery === "steer") return <>Goes on in {link} and joins the running turn</>;
  return <>Goes on in {link}</>;
}

function Facts({
  value,
  machine,
  session,
  project,
}: {
  value: Detail;
  machine: string;
  session?: Session;
  project?: string;
}) {
  const source = useSource();
  const state = useSourceState();
  const { target, createdBy, check } = value;
  const agent = target.kind === "new" ? target.agent : session?.agent;
  const model = target.kind === "new" ? target.model : session?.model;
  const level = target.kind === "new" ? target.thinkingLevel : undefined;
  const agentName = useAgentName(source, agent ?? "");
  const modelName = useModelName(source, agent ?? "", model ?? null, level ?? null);
  const mode =
    target.kind === "self"
      ? session?.mode && modeName(session.mode)
      : value.modeCap
        ? modeName(value.modeCap) + " at most"
        : target.mode
          ? modeName(target.mode)
          : "Default";
  const name = project && projectName(state, project);
  const line = "flex min-w-0 items-center gap-2 text-small";
  return (
    <>
      {project && name && (
        <DetailSection title="Folder">
          <span className={line}>
            <ProjectIcon own project={project} name={name} />
            <span className="min-w-0 truncate">
              <Revealed text={name} controls />
            </span>
          </span>
        </DetailSection>
      )}
      <DetailSection title="Runs as">
        <span className="text-small">
          {target.kind === "new" ? "A new session" : <Continues target={target} />}
        </span>
      </DetailSection>
      {agent && (
        <DetailSection title="Model">
          <span className={line}>
            <AgentMark agent={agent} size="size-4" />
            <span className="min-w-0 truncate" title={agentName}>
              <Revealed
                text={model ? modelName : [agentName, modelName].filter(Boolean).join(" · ")}
                controls
              />
            </span>
          </span>
        </DetailSection>
      )}
      {mode && (
        <DetailSection title="Permissions">
          <span className="text-small">{mode}</span>
        </DetailSection>
      )}
      {target.kind === "new" && target.worktree && (
        <DetailSection title="Worktree">
          <span className="text-small">
            <Revealed text={baseText(target.worktree)} controls />
          </span>
        </DetailSection>
      )}
      <DetailSection title="Runs on">
        <span className={line}>
          <Server aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
          <span className="min-w-0 truncate">{machine}</span>
        </span>
      </DetailSection>
      {createdBy.kind === "agent" && (
        <DetailSection title="Made by">
          <span className="text-small">
            An agent in <SessionLink id={createdBy.session} />
          </span>
        </DetailSection>
      )}
      {check && <ScriptSection script={check.script} />}
    </>
  );
}

export interface ItemActions {
  back: () => void;
  toggle: (row: Row, enabled: boolean) => void;
  run: (row: Row) => void;
  edit: (row: Row) => void;
  duplicate: (row: Row, trigger: HTMLElement | null) => void;
  remove: (row: Row, trigger: HTMLElement | null) => void;
}

export function Automation({
  store,
  row,
  machine,
  offline,
  busy,
  starting,
  manual,
  actions,
}: {
  store: Schedules;
  row: Row;
  machine: string;
  /** Shows what was last read, and changes nothing. */
  offline: boolean;
  busy: boolean;
  starting: boolean;
  manual?: ScheduleRun;
  actions: ItemActions;
}) {
  const beside = useListBeside();
  const now = useMinuteClock();
  const read = useDetail(store, offline ? undefined : row);
  const value = read.value ?? store.known(row.id);
  const source = useSource();
  const target = value?.target;
  const continued = target?.kind === "self" ? whole(source, target.session) : undefined;
  const { state } = useSessionReference(continued);
  const session = continued ? state?.sessions.find((s) => s.id === continued) : undefined;
  const project = target?.kind === "new" ? whole(source, target.project) : session?.project;
  const computer = useMachineName(machine) ?? machine;
  const more = useRef<HTMLButtonElement>(null);
  const { enabled, nextDueAt } = row.data;
  const time = value?.trigger.time;
  return (
    <div className="@container mx-auto flex w-full max-w-210 grow flex-col gap-5 p-4">
      <header className="flex flex-wrap items-start gap-x-2 gap-y-2">
        {!beside && (
          <IconButton
            label="Show list"
            tooltip="Back to the list"
            icon={<ArrowLeft />}
            className="mt-0.5"
            onClick={actions.back}
          />
        )}
        <div className="min-w-0 flex-1 basis-0">
          <h2
            data-focus=""
            tabIndex={-1}
            className="w-fit max-w-full text-title font-semibold @lg:text-heading"
          >
            {value ? (
              <Revealed text={value.name} controls />
            ) : read.error ? (
              "Automation unavailable"
            ) : offline ? (
              "An automation"
            ) : (
              "Loading…"
            )}
          </h2>
          {time && (
            <p className="mt-1 text-small text-muted">
              {whenText(time, now)}
              {!enabled
                ? " · off"
                : nextDueAt !== null &&
                  time.kind !== "once" && (
                    <>
                      {" · next "}
                      <time dateTime={new Date(nextDueAt).toISOString()} title={when(nextDueAt)}>
                        {nextFull(nextDueAt, now)}
                      </time>
                    </>
                  )}
            </p>
          )}
        </div>
        {value && !offline && (
          <div className="flex basis-full flex-wrap items-center gap-2 @lg:ml-auto @lg:shrink-0 @lg:basis-auto">
            <Switch
              className="mr-1"
              aria-label={"Run " + value.name + " on schedule"}
              checked={enabled}
              disabled={busy}
              onCheckedChange={(next) => actions.toggle(row, next)}
            />
            <Button disabled={busy || starting} onClick={() => actions.run(row)}>
              Run now
            </Button>
            <Button disabled={busy} onClick={() => actions.edit(row)}>
              Edit
            </Button>
            <Menu
              align="end"
              trigger={<IconButton ref={more} label="More actions" icon={<Ellipsis />} />}
            >
              <MoreItems
                waiting={value.waiting}
                disabled={busy}
                duplicate={() => actions.duplicate(row, more.current)}
                remove={() => actions.remove(row, more.current)}
              />
            </Menu>
          </div>
        )}
      </header>
      {value ? (
        <>
          {value.disabledReason && (
            <p>
              Turned off: <Revealed text={value.disabledReason} controls />
            </p>
          )}
          {value.waiting && <TooOld machine={machine}>{oldScriptAdvice}</TooOld>}
        </>
      ) : read.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <Revealed text={read.error.message} controls />
          <Button onClick={read.retry}>Retry</Button>
        </div>
      ) : (
        offline && <p className="text-muted">Its details were not read.</p>
      )}
      <ItemColumns
        main={
          <>
            {value && <Prompt key={value.prompt} text={value.prompt} />}
            <div className="-mx-2.5">
              <Runs project={project} store={store} row={row} offline={offline} manual={manual} />
            </div>
          </>
        }
        aside={
          value && <Facts session={session} project={project} value={value} machine={computer} />
        }
      />
    </div>
  );
}
