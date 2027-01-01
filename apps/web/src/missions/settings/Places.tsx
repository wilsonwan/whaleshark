import { missionLimits } from "@whaleshark/protocol";
import { FolderX } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { folderAgentEnabled, openAgentSettings, states } from "../../agents";
import { firstCommit, insideRepository } from "../../git";
import { inSentence, useMachineName } from "../../machines";
import { useAgentList, useListAgentsWhenShown } from "../../new-session";
import { AddFolderDialog, ProjectIcon, RelocateFolder } from "../../projects";
import { type Project as Folder, splitId, useFromSource, useSource } from "../../sessions";
import { openSettings } from "../../shell";
import { Button } from "../../ui/Button";
import { Select } from "../../ui/SearchSelect";
import { Switch } from "../../ui/Switch";
import { defaultsChanged, needsFirstCommit, useBases } from "../../worktrees";
import { ContextClone, type PendingClone } from "../ContextClone";
import { FolderUse } from "../FolderUse";
import { Failure } from "../rows";
import { useSettings } from "./context";
import { type PlaceToWork, usePlaces } from "./missing-folders";
import type { ProjectSettingsPlace } from "./open";
import { Block } from "./Row";
import { saveMission, useChoice } from "./saving";

export function Places() {
  return (
    <>
      <Computer />
      <Folders />
    </>
  );
}

function Computer() {
  const { project, detail, locked } = useSettings();
  const name = useMachineName(project.machine);
  const source = useSource();
  const { list } = useAgentList(source);
  useListAgentsWhenShown(source, "project-settings");
  const settings = useFromSource((state) => state?.settings);
  const folder = useFromSource((state) =>
    state?.projects.find((row) => row.id === project.coordinator?.project),
  );
  const wanted = [detail.mission.coordinator.agent, detail.mission.worker.agent];
  const used = [...new Set(project.coordinator ? [project.coordinator.agent, wanted[1]!] : wanted)];
  const agents = list.status === "listed" ? list.agents : [];
  const troubles = used.flatMap((id) => {
    const agent = agents.find((one) => one.id === id);
    if (!agent) return [{ id, name: id, words: `${id} is not on this computer.` }];
    if (!folderAgentEnabled(settings, folder, id))
      return [{ id, name: agent.name, words: `${agent.name} is turned off.` }];
    if (agent.state !== "ready")
      return [{ id, name: agent.name, words: `${agent.name}: ${states[agent.state]}.` }];
    return agent.signInUnknown
      ? [
          {
            id,
            name: agent.name,
            words: `Whether anyone is signed in to ${agent.name} is not known.`,
          },
        ]
      : [];
  });
  return (
    <section aria-label="Computer" className="flex min-w-0 flex-col gap-2">
      <p className="text-ui">
        Works on <strong className="font-medium">{inSentence(name)}</strong>.
      </p>
      {locked === "away" ? (
        <Trouble words="It is not connected. Nothing new starts from this app until it is.">
          <Button size="small" onClick={() => openSettings("connections")}>
            Open the connections
          </Button>
        </Trouble>
      ) : list.status === "loading" ? (
        <p role="status" className="text-small text-muted">
          Looking whether its agents are ready…
        </p>
      ) : list.status === "failed" ? (
        <p className="text-small text-muted">Whether its agents are ready is not known.</p>
      ) : troubles.length ? (
        troubles.map(({ id, name: agent, words }) => (
          <Trouble key={id} words={words}>
            <Button size="small" onClick={() => openAgentSettings(id, project.machine)}>
              {`Open the settings of ${agent}`}
            </Button>
          </Trouble>
        ))
      ) : (
        <p className="text-small text-muted">It is connected, and its agents are ready.</p>
      )}
    </section>
  );
}

function Trouble({ words, children }: { words: string; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <p className="text-small text-appr-badge-fg wrap-anywhere">{words}</p>
      {children && <div className="flex flex-wrap gap-2">{children}</div>}
    </div>
  );
}

function Folders() {
  const { project, detail, locked } = useSettings();
  const source = useSource();
  const { mission } = detail;
  const { places, others } = usePlaces(project.machine, mission);
  const [failure, setFailure] = useState("");
  const [isBusy, setBusy] = useState(false);
  const [isAgreed, setAgreed] = useState(false);
  const [asked, setAsked] = useState<() => void>();
  const [isFinding, setFinding] = useState(false);
  const [clones, setClones] = useState<readonly PendingClone[]>([]);
  const block = useRef<HTMLDivElement>(null);
  const find = useRef<HTMLButtonElement>(null);
  const opensNext = useRef(false);
  const toFind = () => find.current ?? true;
  const without = (id: string) => (before: readonly PendingClone[]) =>
    before.filter((clone) => clone.id !== id);
  const gone = mission.goneFolders ?? [];
  const chief = project.coordinator?.project;
  const isOff = locked !== undefined || isBusy;
  const shortId = (id: string) => (source.forMachine ? splitId(id)!.id : id);

  async function save(folders: readonly string[]) {
    const { folders: before } = mission;
    setBusy(true);
    setFailure("");
    const outcome = await saveMission(
      project,
      { folders: [...folders] },
      before.length ? { folders: before } : undefined,
    );
    setBusy(false);
    setFailure(
      outcome === "stale"
        ? "The folders changed on another device. Look at them and try again."
        : (outcome?.failure ?? ""),
    );
    const { activeElement: active } = document;
    if (!active || active === document.body)
      block.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }
  const put = (id: string) => void save([...mission.folders, shortId(id)]);
  /** Says what a folder means before a project gets its first one. */
  const first = (next: () => void) => {
    if (places.length || gone.length || isAgreed) next();
    else {
      opensNext.current = false;
      setAsked(() => next);
    }
  };
  const openFinding = () => {
    opensNext.current = true;
    setFinding(true);
  };
  const isFull = mission.folders.length + clones.length >= missionLimits.folders;
  const sorted = [...places].sort((a, b) => Number(b.whole === chief) - Number(a.whole === chief));
  return (
    <div ref={block} className="flex min-w-0 flex-col gap-3">
      <Block
        title="Folders"
        note="The coordinator chooses one of them for each thread. Taking a folder out leaves it, and all in it, as it is."
      >
        {!places.length && !gone.length && (
          <p className="text-small text-muted">This project works in a folder of its own.</p>
        )}
        <ul className="flex min-w-0 flex-col divide-y divide-line">
          {sorted.map((place) => (
            <FolderRow
              key={place.id}
              place={place}
              isChief={place.whole === chief}
              isOff={isOff}
              onRemove={
                mission.folders.length > 1
                  ? () => void save(mission.folders.filter((id) => id !== place.id))
                  : undefined
              }
            />
          ))}
          {gone.map(({ id, name, path }) => (
            <li key={id} className="flex min-w-0 flex-col gap-1.5 py-2.5">
              <FolderName name={name} path={path} icon={<FolderX aria-hidden />} />
              <p className="text-small text-appr-badge-fg">
                This folder was removed from Whaleshark. No thread starts there.
              </p>
            </li>
          ))}
        </ul>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {!isFull && (
            <>
              <FolderSelect
                label={gone.length ? "Choose another folder" : "Add a folder"}
                part={others.length ? "folders" : undefined}
                folders={others}
                isOff={isOff}
                onChoose={(id) => first(() => put(id))}
              />
              <Button
                ref={find}
                data-part={others.length ? undefined : "folders"}
                disabled={isOff}
                focusableWhenDisabled
                onClick={() => first(openFinding)}
              >
                Find, make or clone one…
              </Button>
            </>
          )}
          {gone.length > 0 && mission.folders.length > 0 && (
            <Button
              disabled={isOff}
              focusableWhenDisabled
              aria-label={gone.length > 1 ? undefined : `Remove ${gone[0]!.name}`}
              onClick={() => void save(mission.folders)}
            >
              {gone.length > 1 ? `Remove these ${gone.length}` : "Remove"}
            </Button>
          )}
        </div>
        {(gone.length > 0 || isFull) && (
          <p className="text-small text-muted">
            {gone.length > 1
              ? "Any change of the folders takes all of these out of the project."
              : gone.length
                ? "Any change of the folders takes this one out of the project."
                : `A project has ${missionLimits.folders} folders at most.`}
          </p>
        )}
        {clones.length > 0 && (
          <ul aria-label="Repositories on their way" className="flex min-w-0 flex-col gap-1.5">
            {clones.map((clone) => (
              <ContextClone
                key={clone.id}
                clone={clone}
                error={undefined}
                onChange={(next) =>
                  setClones((before) => before.map((one) => (one.id === clone.id ? next : one)))
                }
                onFolder={(folder) => {
                  setClones(without(clone.id));
                  put(folder);
                }}
                onRemove={() => setClones(without(clone.id))}
              />
            ))}
          </ul>
        )}
        <Failure>{failure}</Failure>
      </Block>
      {asked && (
        <FolderUse
          finalFocus={() => (opensNext.current ? false : toFind())}
          onCancel={() => setAsked(undefined)}
          onChoose={() => {
            setAgreed(true);
            setAsked(undefined);
            asked();
          }}
        />
      )}
      {isFinding && (
        <AddFolderDialog
          finalFocus={toFind}
          onFolder={(folder) => {
            setFinding(false);
            put(folder);
          }}
          onClone={(id, label) => {
            setFinding(false);
            const since = source.getClones().revision;
            setClones((before) => [...before, { id, label, since }]);
          }}
          onClose={() => setFinding(false)}
        />
      )}
    </div>
  );
}

function FolderSelect({
  label,
  folders,
  isOff,
  part,
  onChoose,
}: {
  label: string;
  part?: ProjectSettingsPlace["part"] | undefined;
  folders: readonly Folder[];
  isOff: boolean;
  onChoose: (id: string) => void;
}) {
  const { isWide } = useSettings();
  return (
    <Select
      data-part={part}
      aria-label={label}
      placeholder={label}
      className={isWide ? "w-64!" : undefined}
      disabled={isOff || !folders.length}
      items={folders.map(({ id, name }) => ({
        value: id,
        label: name,
        icon: <ProjectIcon own project={id} name={name} />,
      }))}
      value={null}
      onValueChange={onChoose}
    />
  );
}

function FolderName({ name, path, icon }: { name: string; path: string; icon: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5 [&_svg]:size-4 [&_svg]:shrink-0">
      {icon}
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-ui">{name}</span>
        <span className="text-small text-muted wrap-anywhere">{path}</span>
      </div>
    </div>
  );
}

function FolderRow({
  place: { whole, row },
  isChief,
  isOff,
  onRemove,
}: {
  place: PlaceToWork;
  isChief: boolean;
  isOff: boolean;
  /** Undefined for the only folder, which has to stay. */
  onRemove: (() => void) | undefined;
}) {
  const { missing, lookAgain } = useSettings();
  const isMissing = missing.has(whole);
  const name = row?.name ?? "Unknown folder";
  return (
    <li className="flex min-w-0 flex-col gap-1.5 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <FolderName
          name={name}
          path={row?.path ?? ""}
          icon={<ProjectIcon own project={whole} name={name} />}
        />
        {isChief ? (
          <span className="shrink-0 text-small text-muted">The coordinator works here</span>
        ) : (
          onRemove && (
            <Button
              size="small"
              variant="quiet"
              aria-label={`Remove ${name}`}
              disabled={isOff}
              focusableWhenDisabled
              onClick={onRemove}
            >
              Remove
            </Button>
          )
        )}
      </div>
      {isMissing ? (
        <Trouble words="This folder is not at its place any more. No thread starts there.">
          {!isOff && <RelocateFolder project={whole} missing refresh={lookAgain} />}
        </Trouble>
      ) : (
        row && <CopySwitch folder={whole} name={name} />
      )}
    </li>
  );
}

/** Whether new sessions in a folder get a worktree of their own, which belongs to the folder. */
function CopySwitch({ folder, name }: { folder: string; name: string }) {
  const { locked } = useSettings();
  const source = useSource();
  const { bases, failure: unread } = useBases(folder, "settings");
  const id = useId();
  const { value, failure, choose } = useChoice(
    bases?.defaults.worktreeByDefault ?? false,
    async (worktreeByDefault) => {
      const outcome = await source.setWorktreeSettings(folder, { worktreeByDefault });
      if (!outcome.ok) return { failure: outcome.failure.message };
      defaultsChanged(source, folder, { worktreeByDefault });
      return undefined;
    },
  );
  if (!bases) {
    if (!unread) return null;
    const isPlain = unread.code === "not_a_repository";
    return (
      <p className="ps-6.5 text-small text-muted wrap-anywhere">
        {isPlain ? "No Git" : unread.message}
      </p>
    );
  }
  if (bases.insideRepository)
    return <p className="ps-6.5 text-small text-muted">{insideRepository}</p>;
  if (needsFirstCommit(bases)) return <p className="ps-6.5 text-small text-muted">{firstCommit}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-1 ps-6.5">
      <div className="flex min-w-0 items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col">
          <span id={id} className="text-small font-medium">
            A copy for each thread
          </span>
          <span id={`${id}-hint`} className="text-small text-muted">
            New sessions in this folder get a worktree of their own, also outside this project.
          </span>
        </div>
        <Switch
          aria-label={`A copy for each thread, ${name}`}
          aria-describedby={`${id}-hint`}
          checked={value}
          disabled={locked !== undefined}
          onCheckedChange={choose}
        />
      </div>
      <Failure>{failure}</Failure>
    </div>
  );
}
