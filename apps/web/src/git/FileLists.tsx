import { openFile, workingPath } from "../files";
import { FileDiff, FileText, Minus, Plus } from "lucide-react";
import { showInChanges } from "../changes";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Badge } from "../ui/Badge";
import { Tooltip } from "../ui/Tooltip";
import { ActionButton } from "./ActionButton";
import { focusTarget } from "./focus";
import {
  bulkStageAvailability,
  fileLists,
  listCount,
  listHasFiles,
  listLabel,
  listNames,
  listTitles,
  rowKey,
  rowName,
  writeAvailability,
  type FileRow,
  type Letter,
  type ListName,
  type Moment,
} from "./model";
import { plainText, splitPath } from "./paths";
import { PathText } from "./PathText";
import type { GitRepository } from "./source";
import type { GitSnapshot, GitStore } from "./store";

const letterColours: Record<Letter, string> = {
  A: "text-diff-add-fg",
  M: "text-muted",
  D: "text-diff-del-fg",
  R: "text-muted",
  C: "text-muted",
  T: "text-muted",
  U: "text-diff-add-fg",
  "!": "text-error",
};

type FocusCandidate = { row: string } | { firstOf: ListName } | "commit";

type Gone = { row: string } | { list: ListName };

interface Wanted {
  gone: Gone;
  candidates: readonly FocusCandidate[];
}

function rowElements(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>("[data-row-key]")];
}

function findCandidate(root: HTMLElement, candidate: FocusCandidate): HTMLElement | null {
  if (candidate === "commit") return focusTarget("commit");
  const rows = rowElements(root);
  if ("row" in candidate) {
    return rows.find((element) => element.dataset.rowKey === candidate.row) ?? null;
  }
  return (
    rows.find(
      (element) => element.closest("[data-list]")?.getAttribute("data-list") === candidate.firstOf,
    ) ?? null
  );
}

function isGone(root: HTMLElement, gone: Gone): boolean {
  return "row" in gone
    ? !rowElements(root).some((element) => element.dataset.rowKey === gone.row)
    : root.querySelector(`[data-list="${gone.list}"] [data-row-key]`) === null;
}

function Row({
  row,
  path,
  chosen,
  tabbable,
  availability,
  onChoose,
  onFocus,
  onAct,
}: {
  row: FileRow;
  path?: string;
  chosen: boolean;
  tabbable: boolean;
  availability: ReturnType<typeof writeAvailability>;
  onChoose: () => void;
  onFocus: () => void;
  onAct: () => void;
}) {
  const { name, folder } = splitPath(row.path);
  const staged = row.list === "staged";
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const rows = rowElements(event.currentTarget.closest("ul")!);
    const at = rows.indexOf(event.currentTarget);
    const target =
      event.key === "ArrowDown"
        ? rows[at + 1]
        : event.key === "ArrowUp"
          ? rows[at - 1]
          : event.key === "Home"
            ? rows[0]
            : event.key === "End"
              ? rows.at(-1)
              : undefined;
    if (target) {
      event.preventDefault();
      target.focus();
    } else if (event.key === " ") {
      event.preventDefault();
      if (!event.repeat) onAct();
    }
  };
  const button = (
    <button
      type="button"
      data-row-key={row.key}
      aria-label={rowName(row)}
      aria-current={chosen ? "true" : undefined}
      tabIndex={tabbable ? 0 : -1}
      onClick={onChoose}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      // Browsers click a button when Space is released, which would choose the row just staged.
      onKeyUp={(event) => {
        if (event.key === " ") event.preventDefault();
      }}
      className={cx(
        "flex h-7 min-w-0 flex-1 items-center gap-2 rounded-row px-2 text-left text-small",
        "hover:bg-hover",
        chosen && "bg-chosen",
      )}
    >
      <span
        aria-hidden
        className={cx("w-4 shrink-0 text-center font-code", letterColours[row.letter])}
      >
        {row.letter}
      </span>
      <span className="min-w-0 truncate">
        <PathText text={name} />
      </span>
      {folder ? (
        <span className="min-w-0 shrink-[3] truncate text-muted">
          <PathText text={folder} />
        </span>
      ) : null}
      {row.oldPath === undefined ? null : (
        <span className="min-w-0 shrink-[3] truncate text-muted">
          <span aria-hidden>from </span>
          <PathText text={row.oldPath} />
        </span>
      )}
    </button>
  );
  const verb = staged ? "Unstage" : "Stage";
  return (
    <li className="action-row flex items-center gap-0.5 rounded-row pr-1 hover:bg-hover">
      {row.tooltip === undefined ? button : <Tooltip content={row.tooltip}>{button}</Tooltip>}
      <IconButton
        className="row-action"
        label={"Show " + (staged ? "staged " : "") + plainText(row.path) + " in Changes"}
        icon={<FileDiff />}
        onClick={() => showInChanges(row.path, "uncommitted")}
      />
      {path ? (
        <IconButton
          className="row-action"
          label="Open file"
          icon={<FileText />}
          onClick={() => openFile(path)}
        />
      ) : null}
      <IconButton
        label={`${verb} ${plainText(row.path)}`}
        icon={staged ? <Minus /> : <Plus />}
        tabIndex={-1}
        disabled={!availability.enabled}
        focusableWhenDisabled
        onClick={onAct}
      />
    </li>
  );
}

function FileList({
  list,
  rows,
  folder,
  repository,
  chosen,
  availability,
  heading,
  onChoose,
  onAct,
}: {
  list: ListName;
  rows: readonly FileRow[];
  folder: string | undefined;
  repository: GitRepository;
  chosen: string | null;
  availability: ReturnType<typeof writeAvailability>;
  heading: ReactNode;
  onChoose: (row: FileRow) => void;
  onAct: (row: FileRow) => void;
}) {
  const [active, setActive] = useState<string | null>(null);
  const tabbable = rows.some((row) => row.key === active) ? active : rows[0]?.key;
  return (
    <div data-list={list} className="flex flex-col pb-2">
      <div className="flex h-8 items-center gap-2 px-3">
        <h3 className="flex min-w-0 items-center gap-1.5 text-small font-semibold">
          {listTitles[list]}
          <Badge>{listCount(repository, list)}</Badge>
        </h3>
        <div className="flex-1" />
        {heading}
      </div>
      <ul aria-label={listLabel(repository, list)} className="flex flex-col px-2">
        {rows.map((row) => (
          <Row
            key={row.key}
            row={row}
            path={folder ? workingPath(repository.root, folder, row.entry) : undefined}
            chosen={row.key === chosen}
            tabbable={row.key === tabbable}
            availability={availability}
            onChoose={() => onChoose(row)}
            onFocus={() => setActive(row.key)}
            onAct={() => onAct(row)}
          />
        ))}
      </ul>
    </div>
  );
}

export function FileLists({
  store,
  snapshot,
  repository,
  moment,
}: {
  store: GitStore;
  snapshot: GitSnapshot;
  repository: GitRepository;
  moment: Moment;
}): ReactElement {
  const { status } = snapshot;
  const folder =
    status.kind === "shown"
      ? status.status.folder
      : status.kind === "failed"
        ? status.lastShown?.folder
        : undefined;
  const lists = useMemo(() => fileLists(repository), [repository]);
  const root = useRef<HTMLDivElement>(null);
  const [wanted, setWanted] = useState<Wanted | null>(null);
  const availability = writeAvailability(moment);
  useEffect(() => {
    if (wanted === null || !root.current) return;
    setWanted(null);
    if (document.activeElement !== document.body) return;
    if (!isGone(root.current, wanted.gone)) return;
    for (const candidate of wanted.candidates) {
      const element = findCandidate(root.current, candidate);
      if (element) {
        element.focus();
        return;
      }
    }
  }, [wanted]);

  const actOnRow = (row: FileRow) => {
    const rows = lists[row.list];
    const at = rows.findIndex((candidate) => candidate.key === row.key);
    const there = row.list === "staged" ? "changes" : "staged";
    const candidates: FocusCandidate[] = [
      ...[rows[at + 1], rows[at - 1]].flatMap((neighbour) =>
        neighbour ? [{ row: neighbour.key }] : [],
      ),
      { row: rowKey(there, row.path) },
      "commit",
    ];
    const done = row.list === "staged" ? store.unstage(row) : store.stage(row);
    void done.then(() => setWanted({ gone: { row: row.key }, candidates }));
  };
  const actOnList = (list: "staged" | "changes") => {
    const candidates: FocusCandidate[] =
      list === "changes" ? ["commit"] : [{ firstOf: "changes" }, "commit"];
    const done = list === "staged" ? store.unstageAll() : store.stageAll();
    void done.then(() => setWanted({ gone: { list }, candidates }));
  };
  const bulk = (list: "staged" | "changes") => (
    <ActionButton
      label={list === "staged" ? "Unstage all" : "Stage all"}
      tooltip={
        list === "staged" ? "Unstage every staged file" : "Stage every changed file, listed or not"
      }
      icon={list === "staged" ? <Minus /> : <Plus />}
      availability={bulkStageAvailability(repository, moment)}
      busy={snapshot.running === (list === "staged" ? "unstage" : "stage")}
      onClick={() => actOnList(list)}
    />
  );

  return (
    <div ref={root} className="[contain:inline-size]">
      {listNames.map((list) =>
        lists[list].length === 0 && !listHasFiles(repository, list) ? null : (
          <FileList
            key={list}
            list={list}
            rows={lists[list]}
            folder={folder}
            repository={repository}
            chosen={snapshot.chosen?.key ?? null}
            availability={availability}
            heading={list === "conflicts" ? null : bulk(list)}
            onChoose={store.choose}
            onAct={actOnRow}
          />
        ),
      )}
    </div>
  );
}
