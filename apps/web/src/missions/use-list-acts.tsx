import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { forwarding, openMission } from "../sessions";
import { AnchoredMenu } from "../ui/Menu";
import { archive, chooseNotices, markUnread, pause, pin, rename } from "./acts";
import { ProjectItems } from "./ProjectItems";
import { ProjectLayer, type LayerKind } from "./ProjectLayer";
import { openProjectSettings } from "./settings/open";
import type { ListedProject } from "./use";

/** The controls of a card or a row, each marked with `data-control`. */
export type Control = "open" | "menu" | "pin";

interface MenuFrom {
  control: Control;
  byKey: boolean;
  /** Where the pointer is. Without it the menu stands at the control. */
  point?: { x: number; y: number };
}

/** What a card or a row can ask for. The functions stay the same, so that it is not drawn again. */
export interface ProjectHandlers {
  open: (key: string) => void;
  menu: (key: string, from: MenuFrom) => void;
  pin: (key: string, isPinned: boolean, byKey: boolean) => void;
  rename: (key: string) => void;
  /** Resolves to false when the name was changed elsewhere. */
  giveName: (key: string, text: string, expected: string) => Promise<boolean>;
  endRename: (key: string, left: boolean) => void;
}

/** What a card or a row does on the control that opens its project. */
export const opensProject = (key: string, handlers: ProjectHandlers) => ({
  onClick: () => handlers.open(key),
  onContextMenu: (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    const { clientX: x, clientY: y } = event;
    handlers.menu(key, { control: "open", byKey: false, point: { x, y } });
  },
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "F2") {
      event.preventDefault();
      handlers.rename(key);
    } else if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      handlers.menu(key, { control: "open", byKey: true });
    }
  },
});

export interface ListActs {
  handlers: ProjectHandlers;
  /** The project whose menu is open. */
  menu: string | undefined;
  renaming: string | undefined;
  /** Whether a menu, a popover, a dialog or the field for a name is open. */
  isOpen: boolean;
  /** What went wrong last, and with which project. */
  failure: { key: string; text: string } | undefined;
  /** The menu, the dialogs and the popover. */
  layers: ReactNode;
  find: (key: string, control: Control) => HTMLElement | undefined;
  run: (key: string, work: Promise<string>) => void;
}

/** The one menu of a list of projects with all that its entries open. */
export function useListActs({
  projects,
  root,
  fallback,
  onPinByKey,
  move,
}: {
  /** The projects in the order they are shown. */
  projects: readonly ListedProject[];
  root: RefObject<HTMLElement | null>;
  /** What gets the focus when the last project is gone. */
  fallback: () => HTMLElement | null | undefined;
  onPinByKey?: (key: string, control: Control) => void;
  /** Begins to move a project by keys. Undefined for one that has no place of its own. */
  move?: (project: ListedProject) => (() => void) | undefined;
}): ListActs {
  const [menu, setMenu] = useState<{ key: string } & MenuFrom>();
  const [layer, setLayer] = useState<{ key: string; kind: LayerKind; control: Control }>();
  const [renaming, setRenaming] = useState<string>();
  const [failure, setFailure] = useState<ListActs["failure"]>();
  /** What gets the focus when the menu closes. Undefined while something else takes it. */
  const opener = useRef<{ key: string; control: Control }>(undefined);
  const focusNext = useRef<{ key: string; control: Control }>(undefined);
  const leaving = useRef<{ key: string; next: string | undefined }>(undefined);
  const keys = projects.map(({ key }) => key);

  const find = (key: string, control: Control) =>
    [...(root.current?.querySelectorAll<HTMLElement>("[data-project]") ?? [])]
      .find((element) => element.dataset.project === key)
      ?.querySelector<HTMLElement>(`[data-control="${control}"]`) ?? undefined;
  /** The control, or what stands where its project was. */
  const target = (key: string, control: Control) => {
    const next = leaving.current?.next;
    return find(key, control) ?? (next ? find(next, "open") : undefined) ?? fallback() ?? null;
  };

  useLayoutEffect(() => {
    const wanted = focusNext.current;
    if (wanted && renaming === undefined) {
      focusNext.current = undefined;
      find(wanted.key, wanted.control)?.focus();
    }
    const left = leaving.current;
    if (left && !keys.includes(left.key)) {
      if (document.activeElement === document.body) target(left.key, "open")?.focus();
      leaving.current = undefined;
    }
  });

  const projectOf = (key: string | undefined) => projects.find((project) => project.key === key);
  const run = (key: string, work: Promise<string>, onFailure?: () => void) => {
    setFailure(undefined);
    void work.then((text) => {
      if (!text) return;
      setFailure({ key, text });
      onFailure?.();
    });
  };
  const beginRename = (key: string) => {
    const project = projectOf(key);
    if (!project || project.isAway || project.isBusy || project.data.archivedAt !== null) return;
    setFailure(undefined);
    setRenaming(key);
  };
  const putAway = (project: ListedProject) => {
    const { key } = project;
    leaving.current = { key, next: keys[keys.indexOf(key) + 1] };
    run(key, archive(project, true));
  };

  const latest = useRef<ProjectHandlers>(null);
  useLayoutEffect(() => {
    latest.current = {
      open: (key) => {
        const project = projectOf(key);
        if (project) openMission(project.machine, project.id);
      },
      menu: (key, from) => {
        opener.current = { key, control: from.control };
        setMenu({ key, ...from });
      },
      pin: (key, isPinned, byKey) => {
        const project = projectOf(key);
        if (!project) return;
        if (byKey) onPinByKey?.(key, "pin");
        run(key, pin(project, isPinned));
      },
      rename: beginRename,
      giveName: async (key, text, expected) => {
        const project = projectOf(key);
        if (!project) return true;
        const result = await rename(project, text, expected);
        if (result.isStale) return false;
        if (result.failure) setFailure({ key, text: result.failure });
        return true;
      },
      endRename: (key, left) => {
        if (!left) focusNext.current = { key, control: "open" };
        setRenaming(undefined);
      },
    };
  });
  const [handlers] = useState(() => forwarding(latest));

  const shown = projectOf(menu?.key);
  const under = projectOf(layer?.key);
  const closeMenuOf = (key: string) => () => setMenu((now) => (now?.key === key ? undefined : now));
  /** Does what takes the focus itself, so that the closing menu leaves it alone. */
  const leaveTo = (next: () => void) => () => {
    opener.current = undefined;
    next();
  };
  const begin = (kind: LayerKind) =>
    leaveTo(() => menu && setLayer({ key: menu.key, control: menu.control, kind }));
  const begun = shown && move?.(shown);
  const layers = (
    <>
      <AnchoredMenu
        wide
        open={!!shown}
        onClose={() => setMenu(undefined)}
        anchor={menu?.point ? at(menu.point) : ((menu && find(menu.key, menu.control)) ?? null)}
        finalFocus={() => {
          const from = opener.current;
          return from ? (target(from.key, from.control) ?? true) : false;
        }}
      >
        {shown && (
          <ProjectItems
            project={shown}
            doing={{
              pin: (isPinned) => {
                if (menu?.byKey) onPinByKey?.(shown.key, menu.control);
                run(shown.key, pin(shown, isPinned));
              },
              markUnread: (unread) => run(shown.key, markUnread(shown, unread)),
              rename: leaveTo(() => beginRename(shown.key)),
              look: begin("look"),
              move: begun && leaveTo(begun),
              notices: (level) =>
                run(shown.key, chooseNotices(shown, level), closeMenuOf(shown.key)),
              copies: (work) => run(shown.key, work, closeMenuOf(shown.key)),
              settings: leaveTo(() => {
                const { key, control } = menu!;
                openProjectSettings(shown, {}, () => target(key, control));
              }),
              pause: (isPaused) => run(shown.key, pause(shown, isPaused)),
              archive: begin("archive"),
              bringBack: () => run(shown.key, archive(shown, false)),
            }}
          />
        )}
      </AnchoredMenu>
      {layer && under && (
        <ProjectLayer
          kind={layer.kind}
          project={under}
          anchor={() => find(layer.key, "open") ?? null}
          opener={() => target(layer.key, layer.control)}
          onArchive={() => putAway(under)}
          onClose={() => setLayer(undefined)}
        />
      )}
    </>
  );
  const isOpen = !!(shown ?? under ?? projectOf(renaming));
  return { handlers, menu: menu?.key, renaming, isOpen, failure, layers, find, run };
}

const at = ({ x, y }: { x: number; y: number }) => ({
  getBoundingClientRect: () => DOMRect.fromRect({ x, y }),
});
