import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Writes } from "./Writes";
import { blockedKey } from "./keys";
import { showView } from "../history/history";

import { Button } from "../ui/Button";
import { Input } from "../ui/Input";

import { Filters, filterFor } from "./Filters";
import {
  anchors,
  listFor,
  type Tab,
  registerActions,
  rowId,
  repositoryKey,
  type Fields,
  type Row,
} from "./navigation";
import { useForge, useRead } from "./reads";
import { Empty, ListBar, readingText, searchText } from "./ListParts";
import { RowList } from "./ListRow";
import { groupRows, isAsked, narrowed, usePeople } from "./groups";
import { useSource } from "../sessions/data";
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

export function List({ memory }: { memory: Partial<Record<Tab, Fields>> }) {
  const { forge, view, current } = useForge();

  const { tab } = view;
  const [fields, setFields] = useState<Fields>(() => memory[tab] ?? defaultFields(tab));
  const [page, setPage] = useState<Page & { fields: Fields }>();
  const [filtering, setFiltering] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const load = useRead();
  const restore = useRef(anchors.get(view));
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
  function fetchPage(values: Fields, previous?: Page, refresh = false) {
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
    anchors.delete(view);
    memory[tab] = next;
    setFields(next);
    if (delay) timer.current = setTimeout(() => fetchPage(next), 400);
    else fetchPage(next);
  }
  function refresh() {
    if (load.pending()) return;
    restore.current = undefined;
    setRound((r) => r + 1);
    fetchPage(fields, undefined, true);
  }
  const loadInitialPage = useEffectEvent(() => {
    fetchPage(fields);
  });
  useLayoutEffect(() => {
    loadInitialPage();
    return () => clearTimeout(timer.current);
  }, []);
  useLayoutEffect(() =>
    registerActions({ refresh, search: tab === "runs" ? undefined : () => search.current }),
  );
  useLayoutEffect(() => {
    const anchor = restore.current;
    if (!anchor || !page) return;
    const button = Array.from(list.current?.querySelectorAll("button[data-row]") ?? []).find(
      (b) => b.getAttribute("data-row") === anchor.id,
    );
    if (button instanceof HTMLElement && current() && document.activeElement === list.current)
      button.focus();
    if (button || !page.next || page.pages >= anchor.pages) restore.current = undefined;
  }, [page, current]);
  return (
    <>
      <ListBar
        tab={tab}
        onTab={(next) => showView(listFor(view, next))}
        search={
          tab !== "runs" && (
            <Input
              ref={search}
              className="pl-7"
              aria-label="Search"
              placeholder="Search"
              value={fields.query ?? ""}
              onChange={(e) =>
                change({ ...fields, query: searchText(e.currentTarget.value) }, true)
              }
              onKeyDown={(e) => {
                if (e.key === "Enter" && !blockedKey(e)) {
                  e.preventDefault();
                  fetchPage(fields);
                }
              }}
            />
          )
        }
        filter={{ open: filtering, toggle: () => setFiltering(!filtering) }}
        refresh={{ run: refresh, disabled: !valid }}
      />
      <Filters fields={fields} change={change} open={filtering} />
      {tab === "issues" && page && (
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
      )}
      {!valid && (
        <p role="alert">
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
          showProject={false}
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
                anchors.set(view, { id: item.item, pages: page!.pages });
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
          {page.unreadable > 0 && <p>{page.unreadable} unreadable</p>}
          {page.capped && (
            <p>Only the first 1,000 results are available. Narrow the search to see others.</p>
          )}
          {page.next && page.fields === fields && (
            <Button disabled={load.busy} onClick={() => fetchPage(page.fields, page)}>
              Load more
            </Button>
          )}
        </>
      )}
      {load.busy && !page ? <p role="status">{readingText(tab)}</p> : load.status}
    </>
  );
}
