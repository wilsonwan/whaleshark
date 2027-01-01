import {
  folderCustomIconsFeature,
  gitInitFeature,
  projectChoicesFeature,
} from "@whaleshark/protocol";
import { folderAgentEnabled, isRemoved } from "../agents";
import { FolderAgents } from "./FolderAgents";
import { useId, useState } from "react";
import { directorySummary } from "../connection";
import { StartGit, firstCommit, insideRepository, plainText } from "../git";
import { ConnectionIcon } from "../machines";
import {
  ComposerPicker,
  startingChoice,
  useAgentName,
  useListAgentsWhenShown,
  useModelName,
  useModelsOf,
  useOfferedAgents,
  usePreset,
} from "../new-session";
import { isPermissionMode, modeName, type PermissionMode, permissionModes } from "../permissions";
import {
  changeable,
  type Computer,
  offers,
  TrustSelect,
  useChangeAll,
  useComputers,
} from "../projects";
import {
  type JoinedProject,
  failed,
  type Outcome,
  type Project,
  type ProjectChoices,
  SourceProvider,
  useConnection,
  hasFeature,
  useSource,
  useSourceState,
} from "../sessions";
import { DefaultSource, SettingsGroup, SettingsRow } from "../settings";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { useSelectAction } from "../ui/useSelectAction";
import { defaultsChanged, needsFirstCommit, useBases } from "../worktrees";

/** The computers of a project that are connected and keep what is chosen for it. */
export function useStartTargets(entry: JoinedProject) {
  const root = useSource();
  const machines = useSourceState()?.machines;
  const connection = useConnection();
  return changeable(root, machines, entry).filter(({ source }) =>
    offers(source === root ? connection : source.getConnection(), projectChoicesFeature),
  );
}

/** How new sessions of a project start. What counts for one computer stands here when it is the only one. */
export function StartRows({ entry, isAlone }: { entry: JoinedProject; isAlone: boolean }) {
  const root = useSource();
  const machines = useSourceState()?.machines;
  const [first] = changeable(root, machines, entry);
  const [chooser] = useStartTargets(entry);
  if (!first) return null;
  return (
    <SettingsGroup title="New sessions here">
      {chooser && (
        <SourceProvider source={chooser.source}>
          <AgentRow entry={entry} project={chooser.project} isAlone={isAlone} />
        </SourceProvider>
      )}
      <SourceProvider source={first.source}>
        {isAlone && chooser && <ModeRow project={chooser.project} />}
        <DefaultSource project={first.project} />
        <PlaceRow entry={entry} project={first.project} />
        {isAlone && <TrustRow project={first.project} />}
      </SourceProvider>
    </SettingsGroup>
  );
}

/** Says that a computer cannot offer what is chosen, and what a new session there starts with. */
function FallbackLine({
  project,
  wanted,
  place,
}: {
  project: Project;
  wanted: string;
  place: string;
}) {
  const source = useSource();
  useListAgentsWhenShown(source, "project");
  const { list } = useOfferedAgents(source, project.startAgent?.agent, project.id);
  const agents = list.status === "listed" ? list.agents : null;
  const preset = usePreset(source, agents, project.startAgent);
  const used = startingChoice(agents ?? [], undefined, preset);
  const agent = agents?.find((one) => one.id === used?.agent);
  const { startAgent } = project;
  const settings = useSourceState()?.settings;
  if (!startAgent) return null;
  if (
    list.status === "listed" &&
    list.folder &&
    !isRemoved(settings, startAgent.agent) &&
    !folderAgentEnabled(settings, project, startAgent.agent)
  )
    return (
      <span role="status" className="block wrap-anywhere">
        {`The preferred agent is turned off for this folder on ${place}.`}
        {agent && ` New sessions start with ${plainText(agent.name)}.`}
      </span>
    );
  if (!agent) return null;
  if (used?.agent === startAgent.agent && used.model === startAgent.model) return null;
  return (
    <span role="status" className="block wrap-anywhere">
      {`${wanted} is not on ${place}, which starts with ${plainText(agent.name)}.`}
    </span>
  );
}

/** Makes a choice that counts for all on each connected computer that keeps such choices. */
export function useChooseAll(entry: JoinedProject) {
  const targets = useStartTargets(entry);
  const computers = useComputers();
  const chooseAll = async (
    change: Pick<ProjectChoices, "startAgent" | "icon" | "folderMark">,
  ): Promise<Outcome<void>> => {
    if (!targets.length) return failed("None of its computers is connected.");
    if (
      change.folderMark &&
      !targets.every(({ source }) => offers(source.getConnection(), folderCustomIconsFeature))
    )
      return failed("Update each connected computer to save a custom folder icon.");
    const outcomes = await Promise.all(
      targets.map(({ project, source }) => source.setProjectChoices(project.id, change)),
    );
    if (change.icon !== undefined && targets.length > 1) {
      const failures = outcomes.flatMap((outcome, index) => {
        if (outcome.ok) return [];
        const id = targets[index]!.project.machine;
        const name = computers.find((computer) => computer.id === id)?.name ?? id;
        return [`${name} did not change. ${outcome.failure.message}`];
      });
      if (failures.length) return failed(failures.join("\n"));
    }
    return outcomes.find(({ ok }) => !ok) ?? outcomes[0]!;
  };
  return { targets, chooseAll };
}

function AgentRow({
  entry,
  project,
  isAlone,
}: {
  entry: JoinedProject;
  project: Project;
  isAlone: boolean;
}) {
  const source = useSource();
  const { targets, chooseAll } = useChooseAll(entry);
  useListAgentsWhenShown(source, "project");
  const { list, reload } = useOfferedAgents(source, project.startAgent?.agent, project.id);
  const agents = list.status === "listed" ? list.agents : null;
  const preset = usePreset(source, agents, project.startAgent);
  const shown = startingChoice(agents ?? [], undefined, preset);
  const agent = agents?.find((one) => one.id === shown?.agent);
  const { list: models, reload: reloadModels } = useModelsOf(source, agent, preset);
  const [failure, setFailure] = useState<string | null>(null);
  const { busy, run } = useSelectAction();
  const model = shown?.model ?? null;
  const computers = useComputers();
  const { startAgent } = project;
  const wanted = useModelName(source, startAgent?.agent ?? "", startAgent?.model ?? null, null);
  const agentName = useAgentName(source, startAgent?.agent ?? "");
  const choose = (next: NonNullable<Project["startAgent"]> | null) => {
    setFailure(null);
    void run(() => chooseAll({ startAgent: next })).then((outcome) => {
      if (!outcome.ok) setFailure(outcome.failure.message);
    });
  };
  return (
    <SettingsRow
      name="Agent and model"
      description={
        startAgent &&
        targets.map((target) => (
          <SourceProvider key={target.project.id} source={target.source}>
            <FallbackLine
              project={target.project}
              wanted={startAgent.model === null ? agentName : wanted}
              place={
                isAlone
                  ? "this computer"
                  : (computers.find(({ id }) => id === target.project.machine)?.name ??
                    target.project.machine)
              }
            />
          </SourceProvider>
        ))
      }
      failure={failure}
      control={() => (
        <div className="flex min-w-0 items-center gap-2">
          {startAgent && (
            <Button disabled={busy} onClick={() => choose(null)}>
              Use default
            </Button>
          )}
          <ComposerPicker
            list={list}
            agent={agent}
            chosen={shown?.agent}
            models={models}
            model={model}
            level={shown?.level ?? null}
            fast={!!shown?.fast}
            mode={null}
            automatic={!startAgent}
            arrow
            filled
            disabled={busy}
            onPick={({ agent: id, model, level, fast }) =>
              choose({ agent: id, model, thinkingLevel: level, fast })
            }
            retryAgents={reload}
            retryModels={reloadModels}
          />
        </div>
      )}
    />
  );
}

/** Stands for the permissions that the computer gives every new session. */
const asComputer = "computer";

function ModeSelect({
  project,
  nameId,
  onFailure,
}: {
  project: Project;
  nameId: string;
  onFailure: (message: string | null) => void;
}) {
  const source = useSource();
  const usual = useSourceState()?.settings?.defaultPermissionMode;
  const { busy, wrapper, run } = useSelectAction();
  const { startMode } = project;
  const items = [
    ...(usual === undefined ? [] : [{ value: asComputer, label: `${modeName(usual)} (default)` }]),
    ...permissionModes.map((mode) => ({ value: mode as string, label: modeName(mode) })),
    ...(startMode !== undefined && !isPermissionMode(startMode)
      ? [{ value: startMode, label: startMode, disabled: true }]
      : []),
  ];
  return (
    <div ref={wrapper} className="@container w-52 shrink-0">
      <Select
        aria-label="Permissions"
        aria-describedby={nameId}
        aria-busy={busy || undefined}
        items={items}
        value={startMode ?? asComputer}
        disabled={busy}
        onValueChange={(next) => {
          onFailure(null);
          const mode = next === asComputer ? null : (next as PermissionMode);
          void run(() => source.setProjectChoices(project.id, { startMode: mode })).then(
            (outcome) => {
              if (!outcome.ok) onFailure(outcome.failure.message);
            },
          );
        }}
      />
    </div>
  );
}

function ModeRow({ project }: { project: Project }) {
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <SettingsRow
      name="Permissions"
      failure={failure}
      control={(id) => <ModeSelect project={project} nameId={id} onFailure={setFailure} />}
    />
  );
}

const places = [
  { value: "folder", label: "The folder" },
  { value: "worktree", label: "A new worktree" },
] as const;

function PlaceRow({ entry, project }: { entry: JoinedProject; project: Project }) {
  const changeAll = useChangeAll(entry);
  const { bases, failure: problem, reload } = useBases(project.id, "settings");
  const connection = useConnection();
  const [failure, setFailure] = useState<string | null>(null);
  const { busy, wrapper, run } = useSelectAction();
  if (!bases)
    return problem?.code === "not_a_repository" && hasFeature(connection, gitInitFeature) ? (
      <SettingsRow
        name="Git"
        description={connection.source === "server" ? connection.machine : undefined}
        control={() => <StartGit target={{ project: project.id }} reload={reload} />}
      />
    ) : null;
  const note = bases.insideRepository ? insideRepository : undefined;
  if (needsFirstCommit(bases))
    return (
      <SettingsRow
        name="Work in"
        description={note}
        note={firstCommit}
        control={() => <span>The folder</span>}
      />
    );
  return (
    <SettingsRow
      name="Work in"
      description={note}
      failure={failure}
      control={(id) => (
        <div ref={wrapper} className="@container w-52 shrink-0">
          <DefaultSource project={project} defaults={bases.defaults} />
          <Select
            aria-labelledby={id}
            aria-busy={busy || undefined}
            items={places}
            value={bases.defaults.worktreeByDefault ? "worktree" : "folder"}
            disabled={busy}
            onValueChange={(place) => {
              setFailure(null);
              const change = { worktreeByDefault: place === "worktree" };
              void run(() =>
                changeAll(async (target) => {
                  const outcome = await target.source.setWorktreeSettings(
                    target.project.id,
                    change,
                  );
                  if (outcome.ok) defaultsChanged(target.source, target.project.id, change);
                  return outcome;
                }),
              ).then((outcome) => {
                if (!outcome.ok) setFailure(outcome.failure.message);
              });
            }}
          />
        </div>
      )}
    />
  );
}

const trustItems = [
  { value: "ask", label: "Ask first" },
  { value: "trusted", label: "Allowed" },
  { value: "untrusted", label: "Not allowed" },
] as const;

const trustName = "Its own settings and hooks";

function TrustRow({ project }: { project: Project }) {
  const [failure, setFailure] = useState<string | null>(null);
  if (project.trust === null) return null;
  const { trust } = project;
  return (
    <SettingsRow
      name={trustName}
      failure={failure}
      control={() => (
        <TrustSelect
          project={project.id}
          trust={trust}
          items={trustItems}
          label={trustName}
          nameId={undefined}
          onFailure={setFailure}
        />
      )}
    />
  );
}

/** A computer that has the project, with what is chosen for that computer alone. */
export function OnComputer({
  project,
  computer: { id, name, isReady, source },
}: {
  project: Project;
  computer: Computer;
}) {
  const machine = useSourceState()?.machines.find((row) => row.id === id);
  const nameId = useId();
  const [failure, setFailure] = useState<string | null>(null);
  const keepsMode = isReady && offers(source.getConnection(), projectChoicesFeature);
  return (
    <div className="flex flex-col">
      <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-1.5">
        <ConnectionIcon machine={id} className="size-4 text-muted" />
        <div className="flex min-w-40 flex-1 flex-col">
          <span id={nameId} className="truncate text-ui">
            {name}
          </span>
          <span className="truncate text-small text-muted">
            {isReady || !machine ? project.path : directorySummary(machine).text}
          </span>
        </div>
        {keepsMode && <ModeSelect project={project} nameId={nameId} onFailure={setFailure} />}
      </div>
      {isReady && (
        <div className="ps-8">
          <TrustRow project={project} />
          <FolderAgents project={project} />
        </div>
      )}
      {failure !== null && (
        <p role="alert" className="px-3.5 pb-2.5 text-small text-error wrap-anywhere">
          {failure}
        </p>
      )}
    </div>
  );
}
