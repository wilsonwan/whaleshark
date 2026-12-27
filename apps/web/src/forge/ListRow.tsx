import {
  memo,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { displayTitle, sinceText, useSourceState, type Project } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { useHoverCard } from "../ui/hover-card";
import { moveAmongRows, useListBeside } from "../ui/ListDetail";
import { Revealed } from "../ui/Revealed";
import { SectionHeading } from "../ui/SectionHeading";
import type { Grouped } from "./groups";
import { tabs, type ForgeView, type Row, type Tab } from "./navigation";
import { RowCard } from "./RowCard";
import { date, RowIcon } from "./Rows";
import { rowDescription, rowMarks, rowName, type Mark } from "./row-words";
import { isUnread, useSeen } from "./seen";

function Marks({ marks }: { marks: readonly Mark[] }) {
  return marks.map(({ Icon, words, color, text }) => (
    <span key={words} title={words} className={cx("flex shrink-0 items-center gap-0.75", color)}>
      <Icon role="img" aria-label={words} className="size-3.75" strokeWidth={1.75} />
      {text}
    </span>
  ));
}

export interface Listed {
  key: string;
  row: Row;
  project: Project;
  asked: boolean;
  id: string;
  view: ForgeView;
  open: () => void;
}

/** Told the items of a list in the order they stand, once all of them are known. */
export type OnListed = (views: readonly ForgeView[]) => void;

export function useListed(onListed: OnListed, groups: readonly Grouped<Listed>[], known: boolean) {
  const tell = useEffectEvent(() =>
    onListed(groups.flatMap(({ items }) => items.map(({ view }) => view))),
  );
  const order = groups.flatMap(({ items }) => items.map(({ key }) => key)).join("\n");
  useEffect(() => {
    if (known) tell();
  }, [order, known]);
}

/** Leads to the merged and closed items that do not stand below the open ones. */
export function MoreEnded({
  tab,
  groups,
  show,
}: {
  tab: Tab;
  groups: readonly Grouped<Listed>[];
  show: () => void;
}) {
  if (!groups.some(({ done, count }) => done && count !== undefined)) return null;
  return (
    <Button onClick={show}>
      {tab === "pullRequests" ? "Show all merged and closed" : "Show all closed"}
    </Button>
  );
}

/** Several runs are of one commit, so their workflow and branch tell them apart. */
function secondLine(row: Row, project: string) {
  const run = "workflow" in row ? [row.workflow, row.branch] : [];
  return ["#" + row.number, "author" in row && row.author?.login, project, ...run]
    .filter(Boolean)
    .join(" · ");
}

interface ForgeRowProps {
  itemKey: string;
  id: string;
  row: Row;
  project: Project;
  asked: boolean;
  unread: boolean;
  description: string;
  /** The one shown beside the list. */
  chosen: boolean;
  /** The one row in the tab order. */
  tabbable: boolean;
  /** The row last used, which takes the focus on the way back to the list. */
  current: boolean;
  onOpen: (key: string) => void;
  onUse: (key: string) => void;
}

const ForgeRow = memo(function ForgeRow({
  itemKey,
  id,
  row,
  project,
  asked,
  unread,
  description,
  chosen,
  tabbable,
  current,
  onOpen,
  onUse,
}: ForgeRowProps) {
  const time = "workflow" in row ? row.createdAt : row.updatedAt;
  return (
    <button
      type="button"
      data-row={id}
      data-card={itemKey}
      data-current={current ? "" : undefined}
      tabIndex={tabbable ? 0 : -1}
      aria-current={chosen || undefined}
      aria-label={rowName(row, { project: project.name, asked, unread })}
      aria-description={description}
      className={cx(
        "flex w-full min-w-0 cursor-default items-start gap-2.5 rounded-row px-2.5 py-2 text-left outline-offset-[-2px] transition-colors select-none",
        chosen ? "bg-chosen" : "hover:bg-hover",
      )}
      onFocus={() => onUse(itemKey)}
      onClick={() => onOpen(itemKey)}
    >
      <RowIcon row={row} asked={asked} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-h-5 items-center gap-1.5">
          <span
            className={cx(
              "line-clamp-2 min-w-0 flex-1 text-ui wrap-anywhere",
              unread && "font-semibold",
            )}
          >
            <Revealed controls text={row.title} />
          </span>
          {unread && (
            <span aria-hidden data-unread className="size-2 shrink-0 rounded-full bg-working" />
          )}
          <span className="shrink-0 text-meta text-muted" title={date(time)}>
            {sinceText(time, Date.now())}
          </span>
        </span>
        <span className="flex min-h-4.5 items-center gap-2 text-small text-muted">
          <span className="min-w-0 flex-1 wrap-anywhere">
            <Revealed controls text={secondLine(row, project.name)} />
          </span>
          {"status" in row && row.result === "needs-action" && (
            <span className="shrink-0 text-appr-badge-fg">Waits for your yes</span>
          )}
          <Marks marks={rowMarks(row, asked)} />
        </span>
      </span>
    </button>
  );
});

function GroupHeading({ group }: { group: Grouped<Listed> }) {
  const { Icon, title, count, items } = group;
  return (
    <SectionHeading level={3} end={<span className="tabular-nums">{count ?? items.length}</span>}>
      <span className="flex items-center gap-2.5">
        <Icon aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
        <span className="truncate">{title}</span>
      </span>
    </SectionHeading>
  );
}

function useSessionTitles() {
  const sessions = useSourceState()?.sessions;
  return useMemo(
    () => new Map(sessions?.map(({ id, title }) => [id, displayTitle(title)])),
    [sessions],
  );
}

export function RowList({
  tab,
  groups,
  count,
  listRef,
  chosen: opened,
  previewed,
  moreOpen,
  moreEnded,
}: {
  tab: Tab;
  groups: Grouped<Listed>[];
  count: number;
  listRef?: Ref<HTMLUListElement>;
  /** The key of the item shown beside the list. */
  chosen?: string;
  /** The key of the item that stands beside the list without being opened, where there is room. */
  previewed?: string;
  /** What follows the open items, and what follows those that ended. */
  moreOpen?: ReactNode;
  moreEnded?: ReactNode;
}) {
  const beside = useListBeside();
  const chosen = opened ?? (beside ? previewed : undefined);
  const [used, setUsed] = useState(chosen);
  const [before, setBefore] = useState(chosen);
  if (chosen !== before) {
    setBefore(chosen);
    if (chosen !== undefined) setUsed(chosen);
  }
  useSeen();
  const titles = useSessionTitles();
  const items = new Map(groups.flatMap((group) => group.items.map((item) => [item.key, item])));
  const latest = useRef(items);
  useLayoutEffect(() => {
    latest.current = items;
  });
  const [open] = useState(() => (key: string) => latest.current.get(key)?.open());
  const tabbable = used !== undefined && items.has(used) ? used : items.keys().next().value;
  const root = useRef<HTMLDivElement>(null);
  const { shown, stay, leave } = useHoverCard(root);
  const carded = shown && items.get(shown.id);
  return (
    <div ref={root}>
      <ul
        data-focus=""
        tabIndex={-1}
        ref={listRef}
        aria-label={`${tabs[tab]} (${count})`}
        className="flex flex-col outline-none"
        onKeyDown={moveAmongRows}
      >
        {groups.flatMap((group) => [
          group.done && moreOpen && (
            <li key="more" className="flex flex-col pt-1">
              {moreOpen}
            </li>
          ),
          <li key={"group:" + group.title} className="mt-2 first:mt-0">
            <GroupHeading group={group} />
          </li>,
          ...group.items.map(({ key, id, row, project, asked }) => (
            <li key={key}>
              <ForgeRow
                itemKey={key}
                id={id}
                row={row}
                project={project}
                asked={asked}
                unread={"unread" in row && isUnread(row, project.id)}
                description={rowDescription(
                  row,
                  "sessions" in row
                    ? row.sessions.map((id) => titles.get(id) ?? "not available here")
                    : [],
                )}
                chosen={key === chosen}
                tabbable={key === tabbable}
                current={key === used}
                onOpen={open}
                onUse={setUsed}
              />
            </li>
          )),
        ])}
      </ul>
      <div className="flex flex-col gap-2 pt-1 empty:hidden">
        {!groups.some(({ done }) => done) && moreOpen}
        {moreEnded}
      </div>
      {shown && carded && (
        <RowCard
          key={shown.id}
          shown={shown}
          row={carded.row}
          project={carded.project}
          asked={carded.asked}
          onStay={stay}
          onLeave={leave}
        />
      )}
    </div>
  );
}
