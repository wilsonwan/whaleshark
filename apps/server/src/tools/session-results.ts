import {
  archivedPlaceSchema,
  untilWoken,
  type Session,
  type TimelineItem,
  type Tool,
} from "@whaleshark/protocol";
import { z } from "zod";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import { encodedBytes, maxResultBytes } from "./catalogue.ts";
import type { Conversation } from "./session-tools.ts";

export function fitText<T>(max: number, render: (size: number) => T): T {
  const full = render(max);
  if (encodedBytes(full) <= maxResultBytes) return full;
  let low = 1;
  let high = max;
  while (low + 1 < high) {
    const size = Math.floor((low + high) / 2);
    if (encodedBytes(render(size)) <= maxResultBytes) low = size;
    else high = size;
  }
  return render(low);
}

export function pageFrom<T, U, Page>(
  rows: T[],
  offset: number,
  render: (row: T) => U,
  page: (items: U[], next: number | null) => Page,
) {
  const items: U[] = [];
  for (let i = offset; i < rows.length; i++) {
    items.push(render(rows[i]!));
    if (encodedBytes(page(items, i + 1 === rows.length ? null : i + 1)) > maxResultBytes) {
      items.pop();
      return page(items, i);
    }
  }
  return page(items, null);
}

function stateOf({ id, data }: Session) {
  const request = data.request;
  return {
    id,
    state: data.state,
    ...(request && { request: { id: request.id, kind: request.kind } }),
  };
}

export function summary(server: Conversation, caller: string, row: Session) {
  const { id, data } = row;
  const scrub = (text: string) => server.scrub(caller, server.scrub(id, text));
  return {
    ...stateOf(row),
    ...(id === caller && { self: true }),
    title: cutString(scrub(data.title), 100),
    project: {
      id: data.project,
      name: cutString(scrub(server.projects.get(data.project)!.name), 60),
    },
    agent: scrub(data.agent),
    mode: data.mode,
    model: data.model == null ? data.model : scrub(data.model),
    unread: data.unread,
    pinned: data.pinnedAt != null,
    snoozedUntil: data.snoozedUntil === untilWoken ? "manual" : data.snoozedUntil,
    worktree: data.worktree && { ...data.worktree, branch: scrub(data.worktree.branch) },
    startedBy: data.startedBy,
    lastActivity: data.lastActivity,
  };
}

const placeSchema = z.union([z.int().min(0).max(2000), archivedPlaceSchema.strict()]);
type Place = z.output<typeof placeSchema>;

export function encode(place: Place) {
  return Buffer.from(JSON.stringify(place)).toString("base64url");
}

export function decode(cursor: string): Place {
  try {
    const place = placeSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
    if (encode(place) !== cursor) throw new Error();
    return place;
  } catch {
    throw new MethodError("invalid_input", "The search cursor is invalid");
  }
}

export function searchSessions(
  server: Conversation,
  caller: string,
  query: string,
  cursor?: string,
) {
  let place = cursor === undefined ? 0 : decode(cursor);
  const sessions = [];
  if (typeof place === "number") {
    const active = server
      .active()
      .filter(
        ({ id, data }) =>
          !server.missions.isElsewhere(caller, id) &&
          server.matches(
            server.scrub(id, data.title),
            server.scrub(id, server.projects.get(data.project)!.name),
            query,
          ),
      );
    for (const row of active.slice(place)) {
      const found = { ...summary(server, caller, row), archivedAt: null };
      const next = encode(place + 1);
      if (encodedBytes({ sessions: [...sessions, found], next }) > maxResultBytes)
        return { sessions, next: encode(place) };
      sessions.push(found);
      place++;
      if (sessions.length === 20 && place < active.length) return { sessions, next };
    }
  }
  const archived = server.archived(query, typeof place === "number" ? undefined : place);
  if (sessions.length === 20 && archived.sessions.length > 0)
    return { sessions, next: encode(place) };
  const reachable = archived.sessions.filter(({ id }) => !server.missions.isElsewhere(caller, id));
  for (const row of reachable) {
    const at = row.data.archivedAt!;
    const found = { ...summary(server, caller, row), archivedAt: at };
    const after = { at, id: row.id };
    const next = encode(after);
    if (encodedBytes({ sessions: [...sessions, found], next }) > maxResultBytes)
      return { sessions, next: encode(place) };
    sessions.push(found);
    place = after;
    if (sessions.length === 20 && row !== archived.sessions.at(-1)) return { sessions, next };
  }
  const next = archived.next === null ? null : encode(archived.next);
  if (encodedBytes({ sessions, next }) > maxResultBytes) return { sessions, next: encode(place) };
  return { sessions, next };
}

function toolTitle(tool: Tool) {
  switch (tool.kind) {
    case "command":
      return tool.command;
    case "read":
      return tool.path;
    case "edit":
      return tool.changes.map((change) => change.path).join(", ");
    case "search":
      return tool.query;
    case "fetch":
      return tool.url;
    case "other":
      return tool.summary ?? tool.name;
  }
}

function renderItem(item: TimelineItem, limit: number, scrub: (value: string) => string) {
  const { seq, kind } = item;
  let cut = false;
  const shorten = (value: string) => {
    const text = scrub(value);
    const short = cutString(text, limit);
    if (short !== text) cut = true;
    return short;
  };
  const fields = () => {
    switch (item.kind) {
      case "user":
        return {
          text: shorten(item.text),
          from: item.from,
          ...(item.forwarded && {
            passedOn: "The coordinator of the project passed on what the person wrote",
            ...(item.forwarded.note !== undefined && {
              coordinatorAdded: shorten(item.forwarded.note),
            }),
          }),
        };
      case "agent":
      case "notice":
        return { text: shorten(item.text) };
      case "tool":
        return { tool: item.tool.kind, title: shorten(toolTitle(item.tool)), status: item.status };
      case "request": {
        const { details, outcome, request } = item;
        const result = { request: details.kind, status: outcome };
        switch (details.kind) {
          case "trust":
          case "secret":
            return result;
          case "approval":
            return { ...result, id: request, title: shorten(details.title) };
          case "question":
            return {
              ...result,
              id: request,
              questions: details.questions.map((question) => ({
                text: shorten(question.text),
                options: question.options.map((option) => shorten(option.label)),
              })),
            };
        }
        break;
      }
      case "turn-end":
        return {
          outcome: item.outcome,
          ...(item.error !== undefined && { error: shorten(item.error) }),
        };
      case "compaction":
        return { trigger: item.trigger, status: item.status };
      default:
        return undefined;
    }
  };
  const body = fields();
  return body && { seq, kind, ...body, cut: cut || undefined };
}

const maxReadPages = 4;

export function readSession(
  server: Conversation,
  caller: string,
  id: string,
  before: number | undefined,
  limit: number,
) {
  const row = server.session(id);
  const { archivedAt, queue, hold } = row.data;
  const scrub = (value: string) => server.scrub(caller, server.scrub(id, value));
  const session = {
    ...summary(server, caller, row),
    archivedAt,
    queue: queue?.count,
    hold: hold && { ...hold, reason: scrub(hold.reason) },
  };
  const items: NonNullable<ReturnType<typeof renderItem>>[] = [];
  let skipped = 0;
  let pending = 0;
  const partial = () => ({ session, items, skipped, older: true });
  for (let count = 0; count < maxReadPages; count++) {
    const page = server.fetch(id, before);
    for (const [index, item] of page.items.reverse().entries()) {
      const rendered = renderItem(item, limit, scrub);
      if (!rendered) {
        pending++;
        continue;
      }
      const older = page.older || index + 1 < page.items.length;
      const result = { session, items: [rendered, ...items], skipped: skipped + pending, older };
      if (encodedBytes(result) > maxResultBytes) {
        if (items.length > 0) return partial();
        return fitText(limit, (size) => ({
          ...result,
          items: [renderItem(item, size, scrub)],
        }));
      }
      items.unshift(rendered);
      skipped += pending;
      pending = 0;
    }
    if (!page.older) {
      const complete = { session, items, skipped: skipped + pending, older: false };
      return encodedBytes(complete) <= maxResultBytes ? complete : partial();
    }
    before = page.items.at(-1)!.seq;
  }
  if (items.length) return partial();
  return { session, items, skipped: pending, older: true, next: before };
}

export function waitForSessions(
  server: Conversation,
  caller: string,
  ids: string[],
  timeout: number,
  signal: AbortSignal,
) {
  if (ids.includes(caller))
    throw new MethodError("invalid_input", "A session cannot wait on itself");
  const snapshot = (outcome: "changed" | "timed_out") => {
    const states = ids.map((id) => {
      const last = server.lastMessage(id);
      return {
        ...stateOf(server.session(id)),
        lastMessage: last && { ...last, text: server.scrub(caller, server.scrub(id, last.text)) },
      };
    });
    return fitText(1000, (size) => ({
      outcome,
      sessions: states.map(({ lastMessage, ...state }) => ({
        ...state,
        lastMessage: lastMessage && { ...lastMessage, text: cutString(lastMessage.text, size) },
      })),
    }));
  };
  const rows = ids.map((id) => server.session(id));
  if (rows.some((row) => row.data.state !== "working")) return snapshot("changed");
  const { waiting, clock } = server;
  if (waiting.size >= 64) throw new MethodError("busy", "There are already 64 waits running");
  return new Promise<ReturnType<typeof snapshot> | undefined>((resolve, reject) => {
    const leave = server.waitForChildren(caller, ids);
    const finish = (outcome?: "changed" | "timed_out") => {
      waiting.delete(changed);
      clock.clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      try {
        leave();
        resolve(outcome && snapshot(outcome));
      } catch (error) {
        reject(error);
      }
    };
    const abort = () => finish();
    const changed = (id: string) => {
      if (ids.includes(id)) finish("changed");
    };
    const timer = clock.setTimeout(() => finish("timed_out"), timeout);
    waiting.add(changed);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
