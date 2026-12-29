import { missionLimits } from "@whaleshark/protocol";
import { Folder, Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AddFolderDialog, ProjectIcon, useOffersRepositories } from "../projects";
import { FieldError } from "../schedules";
import { useSource, type Project } from "../sessions";
import { cx } from "../ui/classes";
import { GitHubMark } from "../ui/GitHubMark";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { AnchoredPopover } from "../ui/Popover";
import { ContextClone, type PendingClone } from "./ContextClone";
import { FolderChoice, RepositoryChoice } from "./ContextChoices";
import { FolderUse } from "./FolderUse";

/** What a project gets to know its subject by. */
export interface Context {
  /** The ids of its folders as the app has them. */
  folders: readonly string[];
  /** The repositories whose folders are still to come. */
  clones: readonly PendingClone[];
  /** Whether the person read what a folder means, and went on. */
  isAgreed: boolean;
}

export const noContext: Context = { folders: [], clones: [], isAgreed: false };

type Kind = "folder" | "repository";
type Layer = Kind | "find" | "use";

interface Entry {
  kind: Kind;
  name: string;
  icon: ReactNode;
}

const entries: readonly Entry[] = [
  { kind: "folder", name: "Folder", icon: <Folder /> },
  { kind: "repository", name: "Repository", icon: <GitHubMark /> },
];

export const withFolder = (context: Context, folder: string): Context =>
  context.folders.includes(folder)
    ? context
    : { ...context, folders: [...context.folders, folder] };

export function AddContext({
  value,
  projects,
  error,
  cloneError,
  isOptional = true,
  beginsOpen = false,
  onChange,
}: {
  value: Context;
  /** The folders on its computer. */
  projects: readonly Project[];
  error: string | undefined;
  /** Stands at each repository that is not there yet. */
  cloneError: string | undefined;
  isOptional?: boolean;
  /** Opens the menu of what can be added with the form. */
  beginsOpen?: boolean;
  onChange: (change: (before: Context) => Context) => void;
}) {
  const source = useSource();
  const heading = useId();
  const plus = useRef<HTMLButtonElement>(null);
  const isLeaving = useRef(false);
  const [isOpen, setOpen] = useState(false);
  const [layer, setLayer] = useState<Layer>();
  const [chosen, setChosen] = useState<Kind>("folder");
  const offersRepositories = useOffersRepositories();
  const { folders, clones, isAgreed } = value;
  const isFull = folders.length + clones.length >= missionLimits.folders;
  const left = projects.filter(({ id }) => !folders.includes(id));
  const toPlus = () => plus.current ?? true;
  const toPlusUnlessLeaving = () => (isLeaving.current ? false : toPlus());

  useEffect(() => {
    if (!beginsOpen) return;
    const frame = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(frame);
  }, [beginsOpen]);

  function choose(kind: Kind) {
    isLeaving.current = true;
    setChosen(kind);
    setLayer(isAgreed ? kind : "use");
  }
  const close = () => {
    isLeaving.current = false;
    setLayer(undefined);
  };
  const add = (folder: string) => {
    onChange((before) => withFolder(before, folder));
    close();
  };
  const addClone = (id: string, label: string) => {
    const since = source.getClones().revision;
    onChange((before) => ({ ...before, clones: [...before.clones, { id, label, since }] }));
    close();
  };
  const withoutClone = (before: Context, id: string): Context => ({
    ...before,
    clones: before.clones.filter((clone) => clone.id !== id),
  });

  return (
    <section
      aria-labelledby={heading}
      data-field="folders"
      className={cx(
        "flex min-w-0 flex-col rounded-card border border-line py-1.5 pr-1.5 pl-3",
        error && "border-error",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 id={heading} className="font-medium">
          Context
          {isOptional && <span className="font-normal text-muted"> (optional)</span>}
        </h3>
        <Menu
          open={isOpen}
          align="end"
          trigger={
            <IconButton
              ref={plus}
              label="Add context"
              icon={<Plus />}
              disabled={isFull}
              focusableWhenDisabled
            />
          }
          finalFocus={() => !isLeaving.current}
          onOpenChange={(next) => {
            setOpen(next);
            if (next) isLeaving.current = false;
          }}
        >
          {entries
            .filter(({ kind }) => kind !== "repository" || offersRepositories)
            .map(({ kind, name, icon }) => (
              <MenuItem key={kind} icon={icon} onClick={() => choose(kind)}>
                {name}
              </MenuItem>
            ))}
        </Menu>
      </div>
      {folders.length + clones.length > 0 ? (
        <ul aria-labelledby={heading} className="flex min-w-0 flex-col gap-1 pb-1">
          {folders.map((id) => {
            const name = projects.find((project) => project.id === id)?.name ?? "Unknown folder";
            return (
              <li key={id} className="flex min-h-8.5 items-center gap-2.5">
                <ProjectIcon project={id} name={name} />
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <IconButton
                  label={`Take out ${name}`}
                  icon={<X />}
                  onClick={() => {
                    onChange((before) => ({
                      ...before,
                      folders: before.folders.filter((folder) => folder !== id),
                    }));
                    plus.current?.focus();
                  }}
                />
              </li>
            );
          })}
          {clones.map((clone) => (
            <ContextClone
              key={clone.id}
              clone={clone}
              error={cloneError}
              onChange={(next) =>
                onChange((before) => ({
                  ...before,
                  clones: before.clones.map((one) => (one.id === clone.id ? next : one)),
                }))
              }
              onFolder={(folder) =>
                onChange((before) => withFolder(withoutClone(before, clone.id), folder))
              }
              onRemove={() => onChange((before) => withoutClone(before, clone.id))}
            />
          ))}
        </ul>
      ) : (
        <p className="pr-1.5 pb-1.5 text-small text-muted">
          Folders and repositories help the agents to know the subject.
        </p>
      )}
      <FieldError error={error} />
      {layer === "use" && (
        <FolderUse
          finalFocus={toPlusUnlessLeaving}
          onCancel={close}
          onChoose={() => {
            onChange((before) => ({ ...before, isAgreed: true }));
            isLeaving.current = true;
            setLayer(chosen);
          }}
        />
      )}
      {(layer === "folder" || layer === "repository") && (
        <AnchoredPopover
          label={layer === "folder" ? "Add a folder" : "Add a repository"}
          anchor={() => plus.current}
          size="list"
          align="end"
          finalFocus={toPlusUnlessLeaving}
          onClose={close}
        >
          {layer === "folder" ? (
            <FolderChoice
              projects={left}
              onFolder={add}
              onFind={() => {
                isLeaving.current = true;
                setLayer("find");
              }}
            />
          ) : (
            <RepositoryChoice
              taken={folders}
              cloning={clones.map(({ label }) => label.toLowerCase())}
              onFolder={add}
              onClone={addClone}
            />
          )}
        </AnchoredPopover>
      )}
      {layer === "find" && (
        <AddFolderDialog onFolder={add} onClone={addClone} onClose={close} finalFocus={toPlus} />
      )}
    </section>
  );
}
