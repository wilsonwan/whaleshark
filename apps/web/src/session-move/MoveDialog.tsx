import {
  maxSessionMoveBytes,
  moveProposalsFeature,
  moveHistoryFeature,
  moveSettingsFeature,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import { useEffect, useState, useSyncExternalStore, useEffectEvent } from "react";
import { folderAgentEnabled, openAgentSettings, states } from "../agents";
import { draftFor, sizeText } from "../composer";
import { formatSize } from "../dictation";
import { useLinked } from "../hub";
import { useMachinesStore } from "../machines";
import { isPermissionMode } from "../permissions";
import {
  useSource,
  hasFeature,
  type Agent,
  type SourceState,
  type SessionSource,
  type Session,
  splitId,
} from "../sessions";
import { openAddProject, openSettings } from "../shell";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Dialog, DialogClose } from "../ui/Dialog";
import { RadioGroup } from "../ui/RadioGroup";
import { Select } from "../ui/Select";
import { draftSummary } from "./draft";
import type { Preparation } from "./prepare";
import { beginMove, destination, otherMachines, type Inspection } from "./move";

const nothing = () => undefined;
const idle = () => nothing;
const count = (n: number, what: string) => n + " " + what + (n === 1 ? "" : "s");
export const moveSize = (bytes: number) => (bytes < 1e6 ? sizeText(bytes) : formatSize(bytes));
function Summary({
  inspection,
  proposal,
  code,
  bytes,
}: {
  inspection: Inspection;
  proposal: boolean;
  code: boolean;
  bytes: number;
}) {
  const { repository: repo, stays } = inspection;
  const changes =
    code && repo
      ? [
          count(repo.commits, "commit") + " not pushed",
          count(repo.changed + repo.untracked, "changed file"),
        ]
      : [];
  const left = [
    repo &&
      repo.ignored !== 0 &&
      (repo.ignored === null ? "ignored files" : count(repo.ignored, "ignored file")),
    stays.branches &&
      stays.branches + " independent child " + (stays.branches === 1 ? "branch" : "branches"),
    stays.terminals && count(stays.terminals, "terminal"),
    stays.previews && count(stays.previews, "preview"),
    stays.background && count(stays.background, "background task"),
    stays.sideChats && count(stays.sideChats, "side chat"),
    stays.guestLinks && count(stays.guestLinks, "guest link"),
    stays.automations && count(stays.automations, "automation"),
  ].filter(Boolean);
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <p aria-live="polite">
        <strong>{code ? "The conversation and your code" : "The conversation"}</strong>
        {code ? <br /> : " · "}
        {changes.length > 0 && changes.join(", ") + ", "}
        <span className="whitespace-nowrap">{moveSize(bytes)}</span>
      </p>
      <p className="text-muted">
        {repo &&
          (code
            ? "Your code arrives in a new worktree. "
            : "You start in a new worktree from the default branch. ")}
        The original session is archived here. Go back stops at the move.
      </p>
      {!!left.length && <p className="text-muted">Staying here · {left.join(", ")}</p>}
      <p className="text-muted">
        {proposal
          ? "The agent will continue there with a summary and the completed answer."
          : "The agent’s memory stays here. It gets a summary with your next message."}
      </p>
    </div>
  );
}

function Agents({
  source,
  report,
}: {
  source: SessionSource;
  report: (agents: readonly Agent[]) => void;
}) {
  const listed = useEffectEvent(report);
  useEffect(() => {
    let current = true;
    void source.listAgents().then((result) => {
      if (current) listed(result.ok ? result.value : []);
    });
    return () => {
      current = false;
    };
  }, [source]);
  return null;
}

type Offer = Params<"sessions.expectMove">;
type Invitation = Extract<Result<"sessions.expectMove">, { state: "ready" }>;

function useInvitation(
  receiver: SessionSource | undefined,
  destination: string | undefined,
  params: Offer | undefined,
  ahead: number,
) {
  const key = JSON.stringify([destination, params, ahead]);
  const [request, setRequest] = useState({ key, receiver, params, ahead });
  const [reply, setReply] = useState<Invitation | string>();
  function refresh() {
    setReply(undefined);
    setRequest({ key, receiver, params, ahead });
  }
  if (request.key !== key || request.receiver !== receiver) refresh();
  useEffect(() => {
    if (!request.receiver || !request.params) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    void request.receiver.expectMove(request.params).then((result) => {
      if (!current) return;
      const reply = !result.ok
        ? result.failure.message
        : result.value.state === "refused"
          ? result.value.message
          : result.value;
      setReply(reply);
      if (typeof reply !== "string")
        timer = setTimeout(
          () => {
            setReply(undefined);
            setRequest({ ...request });
          },
          reply.expires - Date.now() - request.ahead,
        );
    });
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [request]);
  return { reply, refresh };
}

export interface MoveChoices {
  computer: string;
  folder?: string;
  agent?: string;
  code: boolean;
}

export function MoveDialog({
  initial,
  session,
  state,
  close,
  submit,
  prepare,
  focus,
}: {
  session: Session;
  state: SourceState;
  close: () => void;
  initial?: MoveChoices;
  prepare: (selection: MoveChoices, plan: Preparation) => void;
  submit: (choices: MoveChoices, run: () => Promise<string | undefined>) => void;
  focus: () => HTMLElement | null;
}) {
  const source = useSource();
  const linked = useLinked();
  const links = useSyncExternalStore(linked?.subscribe ?? idle, linked?.picture ?? nothing);
  const sample = !!useMachinesStore()?.sample;
  const [inspection, setInspection] = useState<Inspection | string>();
  const proposal = session.moveProposal;
  const [choice, choose] = useState(initial?.computer ?? proposal?.computer);
  const [cloning, setCloning] = useState(false);
  const [folder, setFolder] = useState(initial?.folder);
  const [agent, setAgent] = useState(initial?.agent);
  const [include, setInclude] = useState(initial?.code ?? true);
  const [lists, setLists] = useState(new Map<SessionSource, readonly Agent[]>());
  const { id, model, thinkingLevel, mode } = session;
  const draft = draftFor(id, session.machine);
  const unsent = [session.queue.count > 0 && "Waiting messages move on hold."]
    .filter(Boolean)
    .join(" ");
  const here = state.machines.find((m) => m.id === session.machine);
  const origin = here?.serverId;
  const compare =
    here &&
    hasFeature(here.connection, moveHistoryFeature) &&
    typeof inspection === "object" &&
    !!inspection.repository;
  const project = state.projects.find((p) => p.id === session.project);
  const local = splitId(id)?.id;
  useEffect(() => {
    let current = true;
    void source.inspectMove(id).then((result) => {
      if (current)
        setInspection(
          !result.ok
            ? result.failure.message
            : result.value.state === "refused"
              ? result.value.message
              : result.value,
        );
    });
    return () => {
      current = false;
    };
  }, [source, id]);
  const options = otherMachines(state, session).map((machine) => {
    const target = source.forMachine?.(machine.id);
    const match =
      origin && project
        ? destination(origin, machine, project, state.projects, links?.states, sample, compare)
        : { reason: "Not connected" };
    const settings = target?.getState()?.settings;
    const destinations = match.folders ?? [];
    const all =
      target &&
      lists
        .get(target)
        ?.filter(
          (a) =>
            !destinations.length || destinations.some((p) => folderAgentEnabled(settings, p, a.id)),
        );
    const agents = all?.filter((a) => a.state === "ready");
    const blocked =
      !match.reason && !agents?.length
        ? (all?.find((a) => a.state === "signed-out") ??
          all?.find((a) => a.id === session.agent) ??
          all?.[0])
        : undefined;
    const problem =
      blocked &&
      (blocked.state === "unknown"
        ? blocked.message || blocked.name + " · Unknown"
        : blocked.name +
          (blocked.state === "outdated" ? " " : " is ") +
          states[blocked.state].toLowerCase());
    const reason =
      (proposal &&
      (!here ||
        !hasFeature(here.connection, moveProposalsFeature) ||
        !hasFeature(machine.connection, moveProposalsFeature))
        ? "Update both computers to continue automatically"
        : proposal?.state === "accepted" && proposal.computer !== machine.serverId
          ? "Cancel the accepted move to change computers"
          : undefined) ??
      match.reason ??
      (!agents ? "Checking agents…" : !agents.length ? (problem ?? "No agent ready") : undefined);
    return { machine, target, blocked, agents, ...match, reason };
  });
  const selected = choice
    ? options.find((o) => o.machine.serverId === choice && !o.reason)
    : (options.find((o) => !o.reason && o.agents?.some((a) => a.id === session.agent)) ??
      options.find((o) => !o.reason));
  const computer = selected?.machine.serverId;
  if (!choice && computer) choose(computer);
  const folders = selected?.folders ?? [];
  const place = folder
    ? folders.find((p) => p.id === folder)?.id
    : !selected?.manual && folders.length === 1
      ? folders[0]?.id
      : undefined;
  const destinationFolder = folders.find((item) => item.id === place);
  const agents =
    selected?.agents?.filter(
      (a) =>
        !destinationFolder ||
        folderAgentEnabled(selected.target?.getState()?.settings, destinationFolder, a.id),
    ) ?? [];
  const same = agents.some((a) => a.id === session.agent);
  const chosen = same ? session.agent : agents.find((a) => a.id === agent)?.id;
  const info = typeof inspection === "object" ? inspection : undefined;
  const repo = info?.repository;
  const code = !!repo && !repo.problem && include;
  const bytes = (info?.bytes ?? 0) + (code ? repo.bytes : 0);
  const over = (info?.bytes ?? 0) > maxSessionMoveBytes;
  const receiver = selected?.target;
  const connection = selected?.machine.connection;
  const settings = connection && hasFeature(connection, moveSettingsFeature);
  const fast = session.agent === "codex" ? info?.fast : session.fast;
  const ahead =
    connection?.source === "server" && connection.state.state === "connected"
      ? (connection.state.clockAhead ?? 0)
      : 0;
  const params: Offer | undefined =
    info && !over && (place || selected?.clone) && chosen && origin && computer && local
      ? {
          session: local,
          computer: origin,
          project: place ?? "",
          ...(proposal && { resume: true as const }),
          code,
          bytes: info.bytes,
          ...(settings && info.children && { children: info.children }),
          wanted: {
            agent: chosen,
            mode: mode && isPermissionMode(mode) ? mode : "ask",
            model: same ? model : null,
            thinkingLevel: same ? thinkingLevel : null,
            ...(settings && same && fast && { fast: true }),
            ...(settings && same && session.ultracode && { ultracode: true }),
          },
        }
      : undefined;
  const clone = !place && (cloning || !folders.length) ? selected?.clone : undefined;
  const { reply, refresh } = useInvitation(receiver, computer, place ? params : undefined, ahead);
  const invitation = typeof reply === "object" ? reply : undefined;
  const accepted = new Map(invitation?.children?.map((child) => [child.id, child]));
  function move() {
    if (!params || !computer || !receiver) return;
    if (clone || (proposal && invitation)) {
      prepare(
        { computer, folder: place, agent: params.wanted.agent, code },
        {
          receiver,
          session,
          computer,
          offer: params,
          invitation,
          address: clone,
          manual: !!place && selected?.manual,
        },
      );
      return;
    }
    if (!invitation) return;
    const current = source.getState()?.sessions.find((row) => row.id === id);
    if (
      !current ||
      current.fast !== session.fast ||
      current.ultracode !== session.ultracode ||
      Date.now() + ahead >= invitation.expires
    )
      return refresh();
    submit({ computer, folder, agent: params.wanted.agent, code }, () =>
      beginMove(source, session, computer, params, invitation.ticket, selected?.manual),
    );
  }
  return (
    <Dialog
      open
      title="Move to another computer"
      finalFocus={() => focus() ?? true}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button variant="primary" disabled={!invitation && !(params && clone)} onClick={move}>
            {clone ? "Clone and move" : "Move"}
          </Button>
        </>
      }
    >
      {!options.length ? (
        <>
          <p>
            Add another computer to move this session. The original stays here until the move
            finishes.
          </p>
          <Button
            onClick={() => {
              close();
              openSettings("hub-computers");
            }}
          >
            Computer settings
          </Button>
        </>
      ) : !inspection ? (
        <p role="status">Checking the session…</p>
      ) : typeof inspection === "string" ? (
        <p role="alert">{inspection}</p>
      ) : (
        <>
          <h3 className="font-medium">Computer</h3>
          <RadioGroup
            aria-label="Computer"
            value={selected?.machine.id ?? null}
            onValueChange={(value) => {
              choose(options.find((o) => o.machine.id === value)?.machine.serverId);
              setFolder(undefined);
              setCloning(false);
              setAgent(undefined);
            }}
            options={options.map(({ machine, reason }) => ({
              value: machine.id,
              label: machine.name,
              description: reason ?? null,
              disabled: !!reason,
            }))}
          />
          {options.map(({ target, machine, folders, action, blocked }) => {
            if (folders && target && !lists.has(target))
              return (
                <Agents
                  key={machine.id}
                  source={target}
                  report={(agents) => setLists((before) => new Map(before).set(target, agents))}
                />
              );
            if (!action && !blocked) return null;
            return (
              <button
                key={machine.id}
                type="button"
                className="self-start text-accent hover:underline"
                onClick={() => {
                  close();
                  if (blocked) openAgentSettings(blocked.id, machine.id);
                  else if (action === "link") openSettings("hub-computers");
                  else openAddProject("elsewhere", machine.id);
                }}
              >
                {blocked ? "Open Agents" : action === "link" ? "Link them" : "Add the folder there"}{" "}
                · {machine.name}
              </button>
            );
          })}
          {selected?.clone && (
            <div className="wrap-anywhere">
              <p>
                Clone {selected.clone} on {selected.machine.name}
              </p>
              {folders.length > 0 && !clone && (
                <Button
                  onClick={() => {
                    setFolder(undefined);
                    setCloning(true);
                  }}
                >
                  Clone and move…
                </Button>
              )}
              <Button
                onClick={() => {
                  close();
                  openAddProject("elsewhere", selected.machine.id);
                }}
              >
                Add the folder there · {selected.machine.name}
              </Button>
            </div>
          )}
          {!clone && selected?.manual && <p>We’ll compare Git histories first.</p>}
          {(selected?.manual || folders.length > 1 || (folders.length === 1 && !place)) && (
            <Select
              aria-label="Folder"
              placeholder="Choose a folder"
              value={place ?? null}
              onValueChange={(value) => {
                setFolder(value);
                setCloning(false);
              }}
              items={folders.map((p) => ({ value: p.id, label: p.path }))}
            />
          )}
          {selected && !same && (
            <Select
              aria-label="Agent"
              placeholder="Choose an agent"
              value={chosen ?? null}
              onValueChange={setAgent}
              items={agents.map((a) => ({ value: a.id, label: a.name }))}
            />
          )}
          {params && (place || clone) && (
            <div aria-live="polite" className="wrap-anywhere">
              {clone ? (
                <p>
                  {params.wanted.model ?? "Default model"} ·{" "}
                  {params.wanted.thinkingLevel ?? "Default thinking"} · {params.wanted.mode}. You’ll
                  review any changes after cloning.
                </p>
              ) : invitation ? (
                <>
                  <p>
                    {invitation.chosen.model ?? "Default model"} ·{" "}
                    {invitation.chosen.thinkingLevel ?? "Default thinking"}
                  </p>
                  <p>Permissions · {invitation.chosen.mode}</p>
                  {here &&
                    !hasFeature(
                      source.forMachine?.(session.machine)?.getConnection() ?? here.connection,
                      moveSettingsFeature,
                    ) && (
                      <p>
                        Fast mode and Ultracode may turn off, including in child sessions. This
                        computer can’t check them.
                      </p>
                    )}
                  {fast && !invitation.chosen.fast && <p>Fast mode will be off.</p>}
                  {session.ultracode && !invitation.chosen.ultracode && (
                    <p>Ultracode will be off.</p>
                  )}
                  {info?.children?.some((child) => child.fast && !accepted.get(child.id)?.fast) && (
                    <p>Some child sessions will lose Fast mode.</p>
                  )}
                  {info?.children?.some(
                    (child) => child.ultracode && !accepted.get(child.id)?.ultracode,
                  ) && <p>Some child sessions will lose Ultracode.</p>}
                </>
              ) : typeof reply === "string" ? (
                <>
                  <p role="alert">{reply}</p>
                  <Button onClick={refresh}>Try again</Button>
                </>
              ) : (
                "Checking the destination…"
              )}
            </div>
          )}
          {repo && (
            <Checkbox
              className="mt-2"
              label="Include my code"
              disabled={!!repo.problem}
              description={repo.problem}
              checked={code}
              onCheckedChange={setInclude}
            />
          )}
          {unsent && <p className="text-muted">{unsent}</p>}
          <p className="text-muted">
            {draftSummary(
              draft,
              id,
              !!(
                here &&
                connection &&
                hasFeature(here.connection, moveProposalsFeature) &&
                hasFeature(connection, moveProposalsFeature)
              ),
            )}
          </p>
          <Summary proposal={!!proposal} inspection={inspection} code={code} bytes={bytes} />
          {over && (
            <p role="alert" className="text-error">
              The conversation is too large to move. The limit is 1 GB.
            </p>
          )}
          {!over && bytes > maxSessionMoveBytes && (
            <p>
              The estimate is over 1 GB. The computers will check the actual size before sending.
            </p>
          )}
        </>
      )}
    </Dialog>
  );
}
