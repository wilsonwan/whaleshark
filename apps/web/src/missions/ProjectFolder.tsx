import { missionLimits } from "@whaleshark/protocol";
import { Folder } from "lucide-react";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { composerOf } from "../composer";
import { useOrderedFolders } from "../folder-pins";
import { AddFolderDialog } from "../projects";
import {
  MissionError,
  type Missions,
  missionsOf,
  type Session,
  type SessionSource,
  SourceProvider,
  splitId,
  useSource,
} from "../sessions";
import { MenuItem } from "../ui/Menu";
import { AnchoredPopover } from "../ui/Popover";
import { beginMessage } from "./act";
import { FolderChoice } from "./ContextChoices";
import { ContextClone, type PendingClone } from "./ContextClone";
import { FolderUse } from "./FolderUse";
import { Failure } from "./rows";

const nothing = () => () => {};
const full = `A project has ${missionLimits.folders} folders at most.`;

/**
 * Lets the person give the whole project of a chat a folder. `item` is for the plus menu of the
 * message box and null where there is nothing to give, and `layers` belongs above the box.
 */
export function useProjectFolder({ id: chat, machine, mission, parent }: Session): {
  item: ReactNode;
  layers: ReactNode;
} {
  const root = useSource();
  const source = root.forMachine?.(machine) ?? root;
  const project = mission && mission.part === undefined && parent == null ? mission.id : undefined;
  const store = project === undefined ? undefined : missionsOf(source, machine);
  const data = useSyncExternalStore(
    store?.subscribe ?? nothing,
    () => store?.missions().rows.get(project!)?.data,
  );
  const [layer, setLayer] = useState<"use" | "folder" | "find">();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [clone, setClone] = useState<PendingClone>();
  if (!store || project === undefined || !data || data.archivedAt !== null || data.pausedAt)
    return { item: null, layers: null };

  const close = () => setLayer(undefined);
  async function take(folder: string, { isCloned = false } = {}) {
    close();
    setClone(undefined);
    setFailure("");
    setBusy(true);
    try {
      const own = source.forMachine ? splitId(folder)!.id : folder;
      await give(store!, project!, own);
      const row = source.getState()?.projects.find(({ id }) => id === folder);
      const active = document.activeElement;
      const isElsewhere = active && active !== document.body && active !== composerOf(chat);
      if (!isCloned || !isElsewhere)
        beginMessage(source, chat, `In the folder ${row?.name ?? "that I added"}: `);
    } catch (problem) {
      setFailure(problem instanceof Error ? problem.message : "The folder was not added.");
    } finally {
      setBusy(false);
    }
  }
  return {
    item: (
      <FolderItem
        store={store}
        project={project}
        isBusy={busy || clone !== undefined}
        onPress={() => {
          setFailure("");
          setLayer("use");
        }}
      />
    ),
    layers: (
      <>
        {failure && (
          <div className="px-3 pb-2">
            <Failure>{failure}</Failure>
          </div>
        )}
        <SourceProvider source={source}>
          {clone && (
            <ul className="pb-2">
              <ContextClone
                clone={clone}
                error={undefined}
                onChange={setClone}
                onFolder={(folder) => void take(folder, { isCloned: true })}
                onRemove={() => setClone(undefined)}
              />
            </ul>
          )}
          {layer && (
            <Layers
              layer={layer}
              setLayer={setLayer}
              source={source}
              machine={machine}
              taken={store.known(project)?.mission.folders ?? []}
              box={() => composerOf(chat)}
              onFolder={(folder) => void take(folder)}
              onClone={(id, label) => {
                setClone({ id, label, since: source.getClones().revision });
                close();
              }}
              onClose={close}
            />
          )}
        </SourceProvider>
      </>
    ),
  };
}

/** Adds a folder to those that the project has now. Another app may change them meanwhile. */
async function give(store: Missions, id: string, folder: string) {
  for (let tries = 1; ; tries++) {
    const { folders } = (await store.call("missions.get", { id })).mission;
    if (folders.includes(folder)) return;
    if (folders.length >= missionLimits.folders) throw new Error(full);
    try {
      await store.call("missions.update", {
        id,
        folders: [...folders, folder],
        ifUnchanged: { folders },
      });
      return;
    } catch (problem) {
      if (!(problem instanceof MissionError) || problem.code !== "conflict" || tries > 1)
        throw problem;
    }
  }
}

function FolderItem({
  store,
  project,
  isBusy,
  onPress,
}: {
  store: Missions;
  project: string;
  isBusy: boolean;
  onPress: () => void;
}) {
  useEffect(() => store.follow(project), [store, project]);
  const read = () => (store.known(project)?.mission.folders.length ?? 0) >= missionLimits.folders;
  const isFull = useSyncExternalStore(store.subscribe, read, read);
  const isOff = useSyncExternalStore(
    store.subscribe,
    () => store.snapshot().connection === undefined,
  );
  return (
    <MenuItem
      icon={<Folder />}
      disabled={isOff || isBusy}
      refusal={isFull ? full : undefined}
      onClick={onPress}
    >
      Work in a folder…
    </MenuItem>
  );
}

function Layers({
  layer,
  setLayer,
  source,
  machine,
  taken,
  box,
  onFolder,
  onClone,
  onClose,
}: {
  layer: "use" | "folder" | "find";
  setLayer: (layer: "folder" | "find") => void;
  source: SessionSource;
  machine: string;
  /** The folders that the project has, by the ids that its computer gives them. */
  taken: readonly string[];
  box: () => HTMLElement | null;
  onFolder: (folder: string) => void;
  onClone: (id: string, label: string) => void;
  onClose: () => void;
}) {
  const known = useOrderedFolders()?.projects ?? [];
  const whole = (id: string) => (source.forMachine ? `${machine}/${id}` : id);
  const has = new Set(taken.map(whole));
  const left = known.filter(
    (row) =>
      !row.withoutFolder && !has.has(row.id) && (!source.forMachine || row.machine === machine),
  );
  const toBox = () => box() ?? true;
  if (layer === "use")
    return <FolderUse finalFocus={toBox} onCancel={onClose} onChoose={() => setLayer("folder")} />;
  if (layer === "find")
    return (
      <AddFolderDialog onFolder={onFolder} onClone={onClone} onClose={onClose} finalFocus={toBox} />
    );
  return (
    <AnchoredPopover
      label="Choose a folder"
      anchor={box}
      size="list"
      finalFocus={toBox}
      onClose={onClose}
    >
      <FolderChoice projects={left} onFolder={onFolder} onFind={() => setLayer("find")} />
    </AnchoredPopover>
  );
}
