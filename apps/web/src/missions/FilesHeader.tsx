import {
  ArrowDownWideNarrow,
  ArchiveRestore,
  ChevronRight,
  FolderInput,
  FolderPlus,
  FolderUp,
  ListFilter,
  MoreHorizontal,
  Plus,
  Upload,
} from "lucide-react";
import { Fragment, useRef, type ReactNode, type Ref } from "react";
import { IconButton } from "../ui/IconButton";
import { Mark } from "../ui/Mark";
import { Menu, MenuChoice, MenuGroup, MenuItem, MenuSeparator } from "../ui/Menu";
import { Isolated } from "./FileRow";
import { fileSorts } from "./files-view";
import { fileKinds, nameOf, type FileSort, type LibraryView, type ShownKind } from "./library-view";
import { ProjectSearch } from "./ProjectSearch";

const allFiles = "All files";

/** The line that stays above the list: where one is, and what to do there. */
export function FilesHeader({ path, children }: { path: ReactNode; children?: ReactNode }) {
  return (
    <div className="sticky top-0 z-10 -mx-4 -mt-2 flex min-h-11 min-w-0 items-center gap-1 bg-sheet px-4 pt-2 pb-1">
      {path}
      {children}
    </div>
  );
}

const Separator = () => <ChevronRight aria-hidden className="size-3.5 shrink-0 text-subtle" />;

const crumb =
  "-mx-1 min-w-0 truncate rounded-mark px-1 text-muted transition-colors hover:text-primary";

/** The way to the open folder, or to the removed files. Each name but the last leads back. */
export function FolderPath({
  folder,
  last,
  className,
  onOpen,
}: {
  folder: string;
  /** What stands at the end in the place of a folder. */
  last?: string;
  className?: string;
  onOpen: (folder: string) => void;
}) {
  const names = folder ? folder.split("/") : [];
  const above = names.slice(0, -1).map((_, index) => names.slice(0, index + 1).join("/"));
  const here = last ?? names.at(-1);
  const current = (words: string) => (
    <span aria-current="location" className="flex min-w-0 text-primary">
      <Isolated>{words}</Isolated>
    </span>
  );
  return (
    <nav
      aria-label="Folder"
      className={`flex min-w-0 flex-1 items-center gap-1 text-ui ${className ?? ""}`}
    >
      {here === undefined ? (
        current(allFiles)
      ) : (
        <button type="button" className={`${crumb} shrink-0`} onClick={() => onOpen("")}>
          {allFiles}
        </button>
      )}
      {above.length > 0 && (
        <span className="flex shrink-0 items-center gap-1 @lg:hidden">
          <Separator />
          <Menu
            trigger={
              <IconButton
                label="Folders on the way"
                icon={<MoreHorizontal />}
                className="[--icon-button-size:1.5rem]"
              />
            }
          >
            {above.map((path) => (
              <MenuItem key={path} onClick={() => onOpen(path)}>
                <Isolated>{nameOf(path)}</Isolated>
              </MenuItem>
            ))}
          </Menu>
        </span>
      )}
      {above.map((path) => (
        <Fragment key={path}>
          <span className="hidden min-w-0 items-center gap-1 @lg:flex">
            <Separator />
            <button type="button" className={crumb} onClick={() => onOpen(path)}>
              <Isolated>{nameOf(path)}</Isolated>
            </button>
          </span>
        </Fragment>
      ))}
      {here !== undefined && (
        <>
          <Separator />
          {current(here)}
        </>
      )}
    </nav>
  );
}

export function AddMenu({
  ref,
  onFiles,
  onFolder,
  onNewFolder,
  onFoldersOfProject,
}: {
  ref: Ref<HTMLButtonElement>;
  onFiles: () => void;
  onFolder: () => void;
  onNewFolder: () => void;
  onFoldersOfProject: () => void;
}) {
  const isElsewhere = useRef(false);
  /** Does what takes the focus itself, so that the closing menu leaves it alone. */
  const leaveTo = (next: () => void) => () => {
    isElsewhere.current = true;
    next();
  };
  return (
    <Menu
      align="end"
      wide
      trigger={<IconButton ref={ref} label="Add files" icon={<Plus />} />}
      onOpenChange={(open) => {
        if (open) isElsewhere.current = false;
      }}
      finalFocus={() => !isElsewhere.current}
    >
      <MenuItem icon={<Upload />} onClick={onFiles}>
        Files…
      </MenuItem>
      <MenuItem icon={<FolderUp />} onClick={onFolder}>
        A folder…
      </MenuItem>
      <MenuItem icon={<FolderPlus />} onClick={leaveTo(onNewFolder)}>
        New folder
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        icon={<FolderInput />}
        detail="Threads work in them directly. Nothing is copied."
        onClick={leaveTo(onFoldersOfProject)}
      >
        Folders of the project…
      </MenuItem>
    </Menu>
  );
}

export function FileSearch(
  props: Omit<Parameters<typeof ProjectSearch>[0], "label" | "className">,
) {
  return <ProjectSearch {...props} label="Search files" className="min-w-0 flex-1 @lg:max-w-64" />;
}

export function FilesViewMenu({
  counts,
  kind,
  setKind,
  sort,
  sortBy,
  onRemoved,
}: {
  counts: LibraryView["counts"];
  kind: ShownKind;
  setKind: (kind: ShownKind) => void;
  sort: FileSort;
  sortBy: (sort: FileSort) => void;
  onRemoved: () => void;
}) {
  const chosen = kind === "all" ? "" : fileKinds.find(({ value }) => value === kind)!.label;
  return (
    <Menu
      align="end"
      trigger={
        <IconButton
          label={chosen ? `View of the files, only ${chosen}` : "View of the files"}
          icon={
            <span className="relative flex">
              <ListFilter />
              {chosen && (
                <Mark tone="accent" className="absolute -top-1 -right-1 ring-2 ring-sheet" />
              )}
            </span>
          }
        />
      }
    >
      <MenuGroup label="Kind">
        <MenuChoice
          label="Kind"
          value={kind}
          onChange={setKind}
          options={fileKinds.map(({ value, label }) => ({
            value,
            label,
            end: String(counts[value]),
            disabled: counts[value] === 0 && value !== kind && value !== "all",
          }))}
        />
      </MenuGroup>
      <MenuSeparator />
      <MenuGroup label="Sort by">
        <MenuChoice label="Sort by" value={sort} onChange={sortBy} options={fileSorts} />
      </MenuGroup>
      <MenuSeparator />
      <MenuItem icon={<ArchiveRestore />} onClick={onRemoved}>
        Removed files
      </MenuItem>
    </Menu>
  );
}

/** What the list is sorted by, as two buttons above it. */
export function ListHead({ sort, sortBy }: { sort: FileSort; sortBy: (sort: FileSort) => void }) {
  const button = (value: FileSort, label: string) => (
    <button
      type="button"
      aria-pressed={sort === value}
      aria-label={`Sort by ${value === "name" ? "name" : "date added"}`}
      className="-mx-1 flex h-7 items-center gap-1 rounded-mark px-1 text-small text-muted transition-colors hover:text-primary aria-pressed:text-primary"
      onClick={() => sortBy(value)}
    >
      {label}
      {sort === value && (
        <ArrowDownWideNarrow
          aria-hidden
          className={value === "name" ? "size-3.5 -scale-y-100" : "size-3.5"}
        />
      )}
    </button>
  );
  return (
    <div className="flex items-center justify-between">
      {button("name", "Name")}
      {button("added", "Added")}
    </div>
  );
}
