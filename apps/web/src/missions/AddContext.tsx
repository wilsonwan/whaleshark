import { missionLimits } from "@whaleshark/protocol";
import { FileText, Files, Folder, FolderInput, Image, MessageSquare, Plus, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AddFolderDialog, ProjectIcon, useOffersRepositories } from "../projects";
import { FieldError } from "../schedules";
import { sessionTitle, useSource, type Project, type Session } from "../sessions";
import { cx } from "../ui/classes";
import { GitHubMark } from "../ui/GitHubMark";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { AnchoredPopover } from "../ui/Popover";
import { Line, Report, ReplaceQuestion } from "./AddingLine";
import { Button } from "../ui/Button";
import { ContextClone, type PendingClone } from "./ContextClone";
import { FolderChoice, RepositoryChoice } from "./ContextChoices";
import { FileInput } from "./FileInput";
import { FolderUse } from "./FolderUse";
import { useFormFiles, type FormFiles } from "./form-files";
import { FormFileRows } from "./FormFileRows";
import { ChooseSessions } from "./move-in/ChooseSessions";
import type { Moving } from "./move-in/mover";
import { useDialogDrop } from "./use-dialog-drop";

/** What a project gets to know its subject by. */
export interface Context {
  /** The ids of its folders as the app has them. */
  folders: readonly string[];
  /** The repositories whose folders are still to come. */
  clones: readonly PendingClone[];
  /** Whether the person read what a folder means, and went on. */
  isAgreed: boolean;
  /** The sessions that become its threads once it is there. */
  sessions: readonly Moving[];
}

export const noContext: Context = { folders: [], clones: [], isAgreed: false, sessions: [] };
export const filesTooOld =
  "The Whaleshark on this computer is too old to keep files. Take them out, or choose another computer.";

/** What agents get access to where it is. */
type Place = "folder" | "repository";
/** What is copied from the device of the person. */
type Copied = "files" | "copy";
type Kind = Place | Copied | "sessions";
type Layer = Place | "sessions" | "find" | "use";

interface Entry {
  kind: Kind;
  name: string;
  /** What it means, where the name alone does not say it. */
  detail?: string;
  icon: ReactNode;
}

const entries: readonly Entry[] = [
  {
    kind: "folder",
    name: "Folder",
    detail: "Threads work in it directly.",
    icon: <Folder />,
  },
  { kind: "repository", name: "Repository", icon: <GitHubMark /> },
  { kind: "files", name: "Files…", icon: <Files /> },
  {
    kind: "copy",
    name: "A copy of a folder…",
    detail: "Its files are copied into the project.",
    icon: <FolderInput />,
  },
  {
    kind: "sessions",
    name: "Sessions",
    detail: "They move in as threads.",
    icon: <MessageSquare />,
  },
];

const isPlace = (kind: Kind): kind is Place => kind === "folder" || kind === "repository";

export const withFolder = (context: Context, folder: string): Context =>
  context.folders.includes(folder)
    ? context
    : { ...context, folders: [...context.folders, folder] };

export function AddContext({
  value,
  filledIn,
  projects,
  movable = [],
  error,
  cloneError,
  isOptional = true,
  files,
  takesFiles,
  isBusy,
  onDropped,
  onChange,
}: {
  value: Context;
  /** The folder that is there by itself, because it is the only one. It cannot be taken out. */
  filledIn?: string | undefined;
  /** The folders on its computer. */
  projects: readonly Project[];
  /** The sessions on its computer that can become threads. */
  movable?: readonly Session[];
  error: string | undefined;
  /** Stands at each repository that is not there yet. */
  cloneError: string | undefined;
  isOptional?: boolean;
  files: FormFiles;
  /** Whether its computer keeps files for projects. */
  takesFiles: boolean;
  /** Whether the project is being made, so that nothing can be dropped. */
  isBusy: boolean;
  /** Called when files were dropped on the form. */
  onDropped: () => void;
  onChange: (change: (before: Context) => Context) => void;
}) {
  const source = useSource();
  const heading = useId();
  const box = useRef<HTMLElement>(null);
  const reported = useRef<HTMLDivElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const filesDialog = useRef<HTMLInputElement>(null);
  const folderDialog = useRef<HTMLInputElement>(null);
  const isLeaving = useRef(false);
  const [isOpen, setOpen] = useState(false);
  const [layer, setLayer] = useState<Layer>();
  const [chosen, setChosen] = useState<Place>("folder");
  const { rows, isReading, question, report, said } = useFormFiles(files);
  const offersRepositories = useOffersRepositories();
  const { folders, clones, isAgreed, sessions } = value;
  const isFull = folders.length + clones.length >= missionLimits.folders;
  const left = projects.filter(({ id }) => !folders.includes(id));
  const toPlus = () => plus.current ?? true;
  const toPlusUnlessLeaving = () => (isLeaving.current ? false : toPlus());

  const takeOutFile = useCallback(
    (name: string) => {
      files.takeOut(name);
      plus.current?.focus();
    },
    [files],
  );
  const mayDrop = takesFiles && !isBusy && !isOpen && !layer && !question;
  const isTarget = useDialogDrop(box, mayDrop, (given) => {
    files.add(given);
    onDropped();
  });
  useEffect(() => {
    if (isTarget) box.current?.scrollIntoView?.({ block: "nearest" });
  }, [isTarget]);
  useEffect(() => {
    if (report) reported.current?.scrollIntoView?.({ block: "nearest" });
  }, [report]);

  function choose(kind: Kind) {
    if (kind === "files") return filesDialog.current?.click();
    if (kind === "copy") return folderDialog.current?.click();
    isLeaving.current = true;
    if (kind === "sessions") return setLayer(kind);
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
      ref={box}
      aria-labelledby={heading}
      data-field="folders"
      className={cx(
        "relative flex min-w-0 flex-col rounded-card border border-line py-1.5 pr-1.5 pl-3",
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
              disabled={isFull && !takesFiles && movable.length === 0}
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
            .filter(({ kind }) => {
              if (kind === "sessions") return movable.length > 0;
              if (isPlace(kind)) return kind === "folder" || offersRepositories;
              return takesFiles;
            })
            .map(({ kind, name, detail, icon }) => (
              <MenuItem
                key={kind}
                icon={icon}
                detail={(takesFiles || kind === "sessions") && detail}
                disabled={isFull && isPlace(kind)}
                onClick={() => choose(kind)}
              >
                {name}
              </MenuItem>
            ))}
        </Menu>
      </div>
      {folders.length + clones.length + rows.length + sessions.length > 0 ? (
        <ul
          aria-labelledby={heading}
          className="flex max-h-76 min-w-0 flex-col gap-1 overflow-y-auto pb-1"
        >
          {folders.map((id) => {
            const name = projects.find((project) => project.id === id)?.name ?? "Unknown folder";
            return (
              <li key={id} className="flex min-h-8.5 items-center gap-2.5">
                <ProjectIcon project={id} name={name} />
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {id !== filledIn && (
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
                )}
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
          <FormFileRows rows={rows} onTakeOut={takeOutFile} />
          {sessions.map(({ id, title: chosenTitle }) => {
            const now = movable.find((session) => session.id === id);
            const title = now ? sessionTitle(now) : chosenTitle;
            return (
              <li key={id} className="flex min-h-8.5 items-center gap-2.5">
                <MessageSquare aria-hidden className="size-4 shrink-0 stroke-[1.75] text-muted" />
                <span className="min-w-0 flex-1 truncate">{title}</span>
                <IconButton
                  label={`Take out ${title}`}
                  icon={<X />}
                  onClick={() => {
                    onChange((before) => ({
                      ...before,
                      sessions: before.sessions.filter((session) => session.id !== id),
                    }));
                    plus.current?.focus();
                  }}
                />
              </li>
            );
          })}
        </ul>
      ) : takesFiles ? (
        <Empty />
      ) : (
        <p className="pr-1.5 pb-1.5 text-small text-muted">
          Folders and repositories help the agents to know the subject.
        </p>
      )}
      {rows.length > 0 && !takesFiles && (
        <p
          data-field="files"
          tabIndex={-1}
          role="alert"
          className="pr-1.5 pb-1.5 text-small text-error"
        >
          {filesTooOld}
        </p>
      )}
      {isReading && (
        <div className="pr-1.5 pb-1.5">
          <Line words="Looking through what you chose…">
            <Button
              size="small"
              onClick={() => {
                files.stop();
                plus.current?.focus();
              }}
            >
              Stop
            </Button>
          </Line>
        </div>
      )}
      {report && (
        <div ref={reported} className="pr-1.5 pb-1.5">
          <Report
            report={report}
            isInForm
            onDismiss={() => {
              files.dismissReport();
              plus.current?.focus();
            }}
          />
        </div>
      )}
      <p role="status" className="sr-only">
        {said}
      </p>
      <FieldError error={error} />
      {takesFiles && (
        <>
          <FileInput ref={filesDialog} onChoose={(read) => files.add(read)} />
          <FileInput ref={folderDialog} isFolder onChoose={(read) => files.add(read)} />
        </>
      )}
      {isTarget && <Target />}
      {question && (
        <ReplaceQuestion {...question} isInForm opener={() => null} onAnswer={files.answer} />
      )}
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
      {layer === "sessions" && (
        <ChooseSessions
          sessions={movable.filter(({ id }) => !sessions.some((session) => session.id === id))}
          projects={projects}
          finalFocus={toPlus}
          onClose={close}
          onAdd={(added) => {
            onChange((before) => ({
              ...before,
              sessions: [
                ...before.sessions,
                ...added.map((session) => ({
                  id: session.id,
                  machine: session.machine,
                  title: sessionTitle(session),
                })),
              ],
            }));
            close();
          }}
        />
      )}
      {layer === "find" && (
        <AddFolderDialog onFolder={add} onClone={addClone} onClose={close} finalFocus={toPlus} />
      )}
    </section>
  );
}

/** What the box says while there is nothing in it, on a computer that keeps files. */
function Empty() {
  return (
    <div className="mt-1 mr-1.5 mb-1.5 rounded-row border border-dashed border-line-strong px-3.5 py-3 text-center text-small text-muted pointer-coarse:border-0 pointer-coarse:p-0 pointer-coarse:text-left">
      <p className="pointer-coarse:hidden">
        Drop files or folders here, or add them with the plus. They help the agents to know the
        subject.
      </p>
      <p className="hidden pointer-coarse:block">
        Folders, repositories and files help the agents to know the subject.
      </p>
    </div>
  );
}

/** Lies over the box while files are held over the form, so that nothing moves. */
function Target() {
  return (
    <div className="pointer-events-none absolute -inset-px z-10 flex items-center justify-center gap-3 rounded-card border-2 border-accent bg-accent-soft">
      <span
        aria-hidden
        className="flex shrink-0 gap-1.5 text-accent [&_svg]:size-5 [&_svg]:stroke-[1.5]"
      >
        <Image />
        <FileText />
        <Folder />
      </span>
      <p className="font-medium">Drop files here</p>
    </div>
  );
}
