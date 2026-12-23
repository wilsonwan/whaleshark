import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { showView } from "../history/history";
import { Button } from "../ui/Button";
import { ItemSlots } from "./ItemFrame";
import { Writes } from "./Writes";

import { Filters, filterFor } from "./Filters";
import {
  anchors,
  listFor,
  type Tab,
  registerActions,
  rowId,
  repositoryKey,
  type Fields,
  type ForgeView,
  type Row,
} from "./navigation";
import { useForge, useRead, type ReadItem } from "./reads";
import { Empty, ListFrame, readingText } from "./ListParts";
import { RowList } from "./ListRow";
import { groupRows, isAsked, narrowed, usePeople } from "./groups";
import { useSource } from "../sessions";
import { defaultFields, showOf } from "./show";
import type { Reply } from "./source";

type Page = Omit<Reply<"issues">, "items"> & { items: Row[]; pages: number };
export function accumulate(page: Reply<"runs" | "issues" | "pullRequests">, previous?: Page): Page {
  const unreadable = (previous?.unreadable ?? 0) + page.unreadable;
  const items = [...(previous?.items ?? []), ...page.items].slice(
    0,
    Math.max(0, 1000 - unreadable),
  );
  return {
    ...page,
    items,
    unreadable,
    pages: (previous?.pages ?? 0) + 1,
    next: items.length + unreadable >= 1000 ? null : page.next,
  };
}

/** The rows with one replaced by what its page read. Whether it is unread stays with the list. */
export function withRead<T extends Row>(rows: readonly T[], { row }: ReadItem): T[] {
  return rows.map((old) =>
    rowId(old) === rowId(row)
      ? ({ ...row, ...("unread" in old && { unread: old.unread }) } as unknown as T)
      : old,
  );
}

const nothing = () => {};

/** One project's list. `shown` is the view it stands in, with the item beside it if there is one. */
export function List({
  memory,
  shown,
  read,
}: {
  memory: Partial<Record<Tab, Fields>>;
  shown: ForgeView;
  read?: ReadItem;
}) {
  const { forge, view, current } = useForge();

  const { tab } = view;
  const [fields, setFields] = useState<Fields>(() => memory[tab] ?? defaultFields(tab));
  const [page, setPage] = useState<Page & { fields: Fields }>();
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const load = useRead();
  const restore = useRef(anchors.get(shown));
  const valid = filterFor(tab, fields);
  const source = useSource();
  const project = source
    .getState()
    ?.projects.find((p) => p.id === view.project && p.machine === view.machine);
  const show = tab === "runs" ? undefined : showOf(fields);
  const [round, setRound] = useState(0);
  const people = usePeople(
    source,
    project ? [project] : [],
    tab === "pullRequests" && show === "everything",
    round,
  );
  /** With `quiet` the rows stay until as many pages as that are read again. */
  function fetchPage(
    values: Fields,
    previous?: Page,
    { refresh = false, quiet = 0 }: { refresh?: boolean; quiet?: number } = {},
  ) {
    clearTimeout(timer.current);
    const filter = filterFor(tab, values);
    if (!filter) return;
    const params = {
      limit: 30,
      ...(previous?.next && { cursor: previous.next }),
      ...(refresh && { refresh: true }),
    };
    load.read<Reply<"issues" | "runs" | "pullRequests">>(
      () =>
        filter.tab === "runs"
          ? forge.runs({ ...params, filter: filter.value })
          : filter.tab === "issues"
            ? forge.issues({ ...params, filter: filter.value })
            : forge.pullRequests({ ...params, filter: filter.value }),
      (value) => {
        if (
          previous &&
          (previous.repository.owner !== value.repository.owner ||
            previous.repository.name !== value.repository.name)
        ) {
          restore.current = undefined;
          fetchPage(values);
          return;
        }
        const next = accumulate(value, previous);
        if (next.next && next.pages < quiet) return fetchPage(values, next, { quiet });
        setPage({ ...next, fields: values });
        const anchor = restore.current;
        if (
          anchor &&
          next.next &&
          next.pages < anchor.pages &&
          !next.items.some((r) => rowId(r) === anchor.id)
        )
          fetchPage(values, next);
      },
      (failure) => {
        if (!previous || failure.code !== "invalid_params") return false;
        restore.current = undefined;
        fetchPage(values);
        return true;
      },
    );
  }
  function change(next: Fields, delay = false) {
    clearTimeout(timer.current);
    load.cancel();
    restore.current = undefined;
    anchors.delete(shown);
    memory[tab] = next;
    setFields(next);
    if (delay) timer.current = setTimeout(() => fetchPage(next), 400);
    else fetchPage(next);
  }
  function refresh() {
    if (load.pending()) return;
    restore.current = undefined;
    setRound((r) => r + 1);
    fetchPage(fields, undefined, { refresh: true });
  }
  const readAgain = useEffectEvent(() => {
    if (!page || load.pending()) return;
    setRound((r) => r + 1);
    fetchPage(fields, undefined, { quiet: page.pages });
  });
  const open = shown.item !== undefined;
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) readAgain();
    wasOpen.current = open;
  }, [open]);
  useLayoutEffect(() => {
    if (read)
      setPage((latest) =>
        latest && repositoryKey(latest.repository) === read.repository
          ? { ...latest, items: withRead(latest.items, read) }
          : latest,
      );
  }, [read]);
  const loadInitialPage = useEffectEvent(() => {
    fetchPage(fields);
  });
  useLayoutEffect(() => {
    loadInitialPage();
    return () => clearTimeout(timer.current);
  }, []);
  useLayoutEffect(() =>
    registerActions("list", { refresh, search: tab === "runs" ? undefined : () => search.current }),
  );
  useLayoutEffect(() => {
    const anchor = restore.current;
    if (!anchor || !page) return;
    const button = Array.from(list.current?.querySelectorAll("button[data-row]") ?? []).find(
      (b) => b.getAttribute("data-row") === anchor.id,
    );
    if (button instanceof HTMLElement && current()) {
      if (document.activeElement === list.current) button.focus();
      else button.scrollIntoView?.({ block: "nearest" });
    }
    if (button || !page.next || page.pages >= anchor.pages) restore.current = undefined;
  }, [page, current]);
  const [create, setCreate] = useState<HTMLElement | null>(null);
  const slots = useMemo(() => ({ primary: null, more: create, claimPrimary: nothing }), [create]);
  return (
    <ListFrame
      tab={tab}
      onTab={(next) => showView(listFor(view, next))}
      fields={fields}
      change={change}
      search={tab === "runs" ? undefined : search}
      submitSearch={() => fetchPage(fields)}
      filters={<Filters fields={fields} change={change} />}
      refresh={{ run: refresh, disabled: !valid }}
      create={tab === "issues" && <span ref={setCreate} className="contents" />}
    >
      {tab === "issues" && page && (
        <ItemSlots.Provider value={slots}>
          <Writes
            target={page}
            stale={load.stale || page.fields !== fields}
            reload={refresh}
            list={
              valid?.tab === "issues"
                ? {
                    read: () => forge.issues({ filter: valid.value, limit: 30, refresh: true }),
                    accept: (value) => setPage({ ...accumulate(value), fields }),
                  }
                : undefined
            }
          />
        </ItemSlots.Provider>
      )}
      {!valid && (
        <p className="px-2.5" role="alert">
          {fields.branch && fields.pullRequest
            ? "Choose a branch or a pull request, not both."
            : "Check the filter values and their lengths."}
        </p>
      )}
      {project && (
        <RowList
          tab={tab}
          listRef={list}
          count={page?.items.length ?? 0}
          chosen={shown.item}
          groups={groupRows(
            (page?.items ?? []).map((row) => ({
              key: rowId(row),
              id: rowId(row),
              row,
              project,
              asked: show === "needs-review" || isAsked(people, project.id, row),
              open: () => {
                const item = {
                  ...view,
                  item: rowId(row),
                  repository: repositoryKey(page!.repository),
                };
                const anchor = { id: item.item, pages: page!.pages };
                anchors.set(shown, anchor);
                anchors.set(item, anchor);
                showView(item);
              },
            })),
            tab,
            show,
            people,
            page?.total,
            narrowed(valid),
          )}
        />
      )}
      {page && (
        <>
          {!page.items.length && <Empty tab={tab} fields={fields} change={change} />}
          {page.unreadable > 0 && <p className="px-2.5">{page.unreadable} unreadable</p>}
          {page.capped && (
            <p className="px-2.5">
              Only the first 1,000 results are available. Narrow the search to see others.
            </p>
          )}
          {page.next && page.fields === fields && (
            <Button disabled={load.busy} onClick={() => fetchPage(page.fields, page)}>
              Load more
            </Button>
          )}
        </>
      )}
      {load.busy && !page ? (
        <p className="px-2.5" role="status">
          {readingText(tab)}
        </p>
      ) : (
        <div className="px-2.5 empty:hidden">{load.status}</div>
      )}
    </ListFrame>
  );
}
