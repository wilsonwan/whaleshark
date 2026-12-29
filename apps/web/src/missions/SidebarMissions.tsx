import { Button } from "@base-ui/react/button";
import { ChevronRight, Plus, Waypoints } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { commandById, runCommand } from "../commands";
import { showView, type View } from "../history";
import { useSavedSetting } from "../saved-settings";
import { families, forwarding, ownerOf, useSourceState } from "../sessions";
import { cx, openInSidebar } from "../ui/classes";
import { moved, useReorder } from "../ui/reorder";
import { Tooltip } from "../ui/Tooltip";
import { keepOrder, pin } from "./acts";
import { changeListView, useListView } from "./list-view";
import {
  endButton,
  mainLook,
  ProjectRow,
  quietRow,
  rowLook,
  RowSign,
  type RowHandlers,
} from "./ProjectRow";
import { sidebarRows, signOf, signWords, withOrder } from "./sidebar-rows";
import { useMissions, useProjects, type ListedProject } from "./use";
import { isPaused } from "./words";
import { useListActs } from "./use-list-acts";

/** The project a view shows, or that the session in it belongs to. */
function useShownMission(view: View) {
  const tree = families(useSourceState()?.sessions);
  if (view.kind === "mission") return `${view.machine}/${view.id}`;
  const session = view.kind === "session" ? tree.directory.get(view.id) : undefined;
  const owner = session && ownerOf(session, tree);
  return owner?.kind === "mission" ? `${owner.session.machine}/${owner.id}` : undefined;
}

export function useMissionsNeedPerson() {
  return useMissions().active.some(({ data }) => data.needsYou > 0);
}

export function SidebarMissions({ view }: { view: View }) {
  const { projects, machines } = useProjects();
  const open = useShownMission(view);
  const { folded } = useListView();
  const [order] = useSavedSetting("sidebar.projectOrder");
  const entry = useRef<HTMLButtonElement>(null);
  if (!machines.length && !projects.length) return null;
  const active = projects.filter(({ data }) => data.archivedAt === null);
  const sign =
    folded &&
    signOf({
      needsYou: active.reduce((sum, { needsYou }) => sum + needsYou, 0),
      unread: active.some(({ unread }) => unread),
    });
  const isOpen = view.kind === "missions";
  return (
    <nav
      aria-label="Projects"
      className="mx-(--sidebar-inset) mb-0.5 flex max-h-[40%] shrink-0 flex-col overflow-y-auto"
    >
      <div className={cx(rowLook, isOpen ? openInSidebar + " text-primary" : quietRow)}>
        <Button
          ref={entry}
          aria-current={isOpen ? "page" : undefined}
          aria-label="Projects"
          aria-description={signWords(sign || undefined)}
          className={mainLook}
          onClick={() => showView({ kind: "missions" })}
        >
          <Waypoints aria-hidden className="size-(--sidebar-icon) shrink-0" />
          Projects
          {sign && <RowSign sign={sign} gives={false} />}
        </Button>
        <Tooltip content="New project">
          <button
            type="button"
            aria-label="New project…"
            disabled={!machines.length}
            className={cx(endButton(false), alwaysTouched, "disabled:opacity-45!")}
            onClick={() => runCommand(commandById("missions.new"))}
          >
            <Plus aria-hidden />
          </button>
        </Tooltip>
        {active.length > 0 && (
          <Tooltip content={folded ? "Show the projects" : "Fold the projects"}>
            <button
              type="button"
              aria-label="Projects in the sidebar"
              aria-expanded={!folded}
              className={cx(endButton(folded), alwaysTouched)}
              onClick={() => changeListView({ folded: !folded })}
            >
              <ChevronRight
                aria-hidden
                className={cx("transition-[rotate]", !folded && "rotate-90")}
              />
            </button>
          </Tooltip>
        )}
      </div>
      {!folded && active.length > 0 && (
        <Rows projects={sidebarRows(active, order, open)} open={open} entry={entry} />
      )}
    </nav>
  );
}

const alwaysTouched =
  "[@media(hover:none)]:mr-0.5 [@media(hover:none)]:w-6 [@media(hover:none)]:opacity-100";

/** How far the pointer goes before a press becomes a drag, in pixels. */
const dragFrom = 4;

const isPinned = ({ pinnedAt }: ListedProject) => pinnedAt !== null;
const canPin = ({ coordinator, isAway, isBusy }: ListedProject) =>
  !!coordinator && !isAway && !isBusy;

function Rows({
  projects,
  open,
  entry,
}: {
  projects: readonly ListedProject[];
  open: string | undefined;
  entry: { readonly current: HTMLButtonElement | null };
}) {
  const [moving, setMoving] = useState<string>();
  const [last, setLast] = useState<string>();
  const [savedOrder] = useSavedSetting("sidebar.projectOrder");
  const pinned = projects.filter(isPinned);
  const entries = projects.map((project) => ({ id: project.key, project }));
  const firstOther = projects[pinned.length]?.key ?? null;
  const afterOf = (key: string) =>
    projects[projects.findIndex((project) => project.key === key) + 1]?.key ?? null;
  const isPinnedKey = (key: string | null) => pinned.some((project) => project.key === key);

  const reorder = useReorder(
    entries,
    (dropped, before) => {
      const { project } = dropped;
      const shown = moved(entries, dropped, before).map((one) => one.project);
      const ids = shown.filter((one) => isPinned(one) || one === project).map(({ id }) => id);
      const next = withOrder(savedOrder, ids);
      if (isPinned(project)) keepOrder(next);
      else acts.run(project.key, pin(project, true, next));
    },
    {
      threshold: dragFrom,
      lifts: true,
      movable: pinned.length,
      place: ({ project }, before) => {
        if (isPinnedKey(before))
          return isPinned(project) || canPin(project) ? before : afterOf(project.key);
        return isPinned(project) ? firstOther : afterOf(project.key);
      },
    },
  );
  const acts = useListActs({
    projects,
    root: reorder.list,
    fallback: () => entry.current,
    move: (project) =>
      isPinned(project) && pinned.length > 1
        ? () => {
            setMoving(project.key);
            requestAnimationFrame(() => acts.find(project.key, "open")?.focus());
          }
        : undefined,
  });

  const latest = useRef<RowHandlers>(null);
  useLayoutEffect(() => {
    const entryOf = (key: string) => entries.find(({ id }) => id === key);
    const goTo = (key: string | undefined) => key && acts.find(key, "open")?.focus();
    latest.current = {
      grab: (key, event) => {
        const grabbed = entryOf(key);
        if (event.button === 0 && event.pointerType !== "touch" && grabbed)
          reorder.drag(grabbed, event);
      },
      leave: (key) => {
        if (moving === key) setMoving(undefined);
      },
      press: (key, event) => {
        const row = entryOf(key);
        const by = { ArrowUp: -1 as const, ArrowDown: 1 as const }[event.key];
        const isMoving = moving === key;
        if (event.ctrlKey || event.metaKey || event.shiftKey || !row) return false;
        if (isMoving && (event.key === "Enter" || event.key === "Escape")) setMoving(undefined);
        else if (by && (isMoving || event.altKey)) {
          if (isPinned(row.project)) reorder.step(row, by);
        } else if (event.altKey) return false;
        else {
          const at = projects.findIndex((project) => project.key === key);
          const to = by ? at + by : { Home: 0, End: projects.length - 1 }[event.key];
          if (to === undefined) return false;
          goTo(projects[to]?.key);
        }
        event.preventDefault();
        event.stopPropagation();
        return true;
      },
    };
  });
  const [rowHandlers] = useState(() => forwarding(latest));

  const has = (key: string | undefined) => projects.some((project) => project.key === key);
  const stop = [last, open, projects[0]?.key].find(has);
  return (
    <>
      <ul
        ref={reorder.list}
        className="flex min-w-0 shrink-0 flex-col"
        onFocus={({ target }) => {
          const key = target.closest<HTMLElement>("[data-project]")?.dataset.project;
          if (key !== undefined) setLast(key);
        }}
      >
        {reorder.shown.map(({ id: key, project }) => {
          const { data, needsYou, working, isCoordinating, unread } = project;
          return (
            <ProjectRow
              key={key}
              id={key}
              title={data.title}
              icon={data.icon}
              color={data.color}
              asks={needsYou}
              isWorking={isCoordinating || working > 0}
              isUnread={unread}
              isPaused={isPaused(data)}
              isOpen={key === open}
              isStop={key === stop}
              isMenuOpen={acts.menu === key}
              isRenaming={acts.renaming === key}
              isDragged={reorder.dragged === key}
              isMoving={moving === key}
              failure={acts.failure?.key === key ? acts.failure.text : ""}
              handlers={acts.handlers}
              rows={rowHandlers}
            />
          );
        })}
      </ul>
      <span role="status" className="sr-only">
        {reorder.said}
      </span>
      {acts.layers}
    </>
  );
}
