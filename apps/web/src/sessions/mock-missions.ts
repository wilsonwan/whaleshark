import {
  defaultMissionNotices,
  maxThreadAboutLength,
  missionIndexFile,
  missionLimits,
  type Mission,
  type MissionAsk,
  type MissionDecision,
  type MissionPart,
  type MissionRulesChange,
  type MissionThread,
  type Params,
  permissionModes,
  type Result,
} from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop";
import { isLibraryMethod, mockLibraries, type MockFile, type Refusal } from "./mock-library";
import { createMissions, type MissionDetail, type MissionMethod } from "./mission-store";

export interface MockMission {
  mission: Mission;
  parts?: MissionPart[];
  decisions?: MissionDecision[];
  asks?: MissionAsk[];
  files?: Record<string, string>;
  needsYou?: number;
  /** When a suggestion was turned down, by its part. */
  turnedDown?: Readonly<Record<string, number>>;
  /** The parts that the person resolved, and not the coordinator. */
  resolvedByPerson?: readonly string[];
  /** What the project keeps for its threads. */
  library?: readonly MockFile[];
  /** The threads that the person started and that have no session yet, in their order. */
  queued?: readonly string[];
  /** The parts whose session the person moved in. */
  movedIn?: readonly string[];
  /** Names the threads as a server does that knows them, each with what differs from its part. */
  named?: Readonly<Record<string, Partial<MissionThread>>>;
  cutOff?: string[];
  newsWaiting?: number;
  silentSince?: number;
  /** The rules before and after each change that the coordinator made to them. */
  ruleChanges?: Readonly<Record<string, { before: string; after: string }>>;
}

/** The sessions of the sample, for those that move into a project and out again. */
export interface SampleSessions {
  find: (
    id: string,
  ) => { title: string; mode: string | null; mission?: { id: string } } | undefined;
  change: (
    id: string,
    fields: { mission?: { id: string; part: string } | undefined; mode?: string | null },
  ) => void;
}

/** Reads the line about a change of the rules in the chat with a coordinator, and writes it anew. */
export interface RuleLines {
  find: (session: string | null, change: string) => MissionRulesChange | undefined;
  markUndone: (session: string | null, change: string) => void;
}

const plannedParts = ({ parts = [], turnedDown = {} }: MockMission) =>
  parts.filter(({ id }) => turnedDown[id] === undefined);

function startThreads(
  { parts = [], queued = [], turnedDown = {} }: MockMission,
  { threads }: Params<"missions.startThreads">,
): "not_found" | Partial<MockMission> {
  const named = threads.map((id) => parts.find((part) => part.id === id));
  if (named.some((part) => !part)) return "not_found";
  const fresh = named.flatMap((part) =>
    part!.session === null && part!.state !== "done" ? [part!.id] : [],
  );
  return {
    queued: [...new Set([...queued, ...fresh])],
    turnedDown: Object.fromEntries(
      Object.entries(turnedDown).filter(([id]) => !threads.includes(id)),
    ),
  };
}

/** The thread that begins once a folder is allowed for it. */
function startIn(
  { parts = [], queued = [] }: MockMission,
  id: string,
  { title, starts }: NonNullable<MissionAsk["folder"]>,
  now: number,
): Partial<MockMission> {
  if (!starts) return {};
  const fields = { detail: "", state: "next", note: "", session: null, pullRequests: [] };
  return { parts: [...parts, { id, title, ...fields, updatedAt: now }], queued: [...queued, id] };
}

function changeTask(
  { parts = [], queued = [], turnedDown = {} }: MockMission,
  { thread, task, ifUnchanged }: Params<"missions.changeTask">,
  now: number,
): "not_found" | "not_allowed" | "conflict" | Partial<MockMission> {
  const part = parts.find(({ id }) => id === thread);
  if (!part) return "not_found";
  const isSuggested =
    part.session === null &&
    part.state !== "done" &&
    !queued.includes(thread) &&
    turnedDown[thread] === undefined;
  if (!isSuggested) return "not_allowed";
  if (part.detail === task) return {};
  if (ifUnchanged !== undefined && ifUnchanged !== part.detail) return "conflict";
  return {
    parts: parts.map((other) =>
      other === part ? { ...part, detail: task, updatedAt: now } : other,
    ),
  };
}

function changeThread(
  one: MockMission,
  { thread, resolved, dismissed }: Params<"missions.changeThread">,
  now: number,
): "not_found" | "not_allowed" | Partial<MockMission> {
  const { parts = [], turnedDown = {}, resolvedByPerson = [], queued = [] } = one;
  const part = parts.find(({ id }) => id === thread);
  if (!part) return "not_found";
  const isDone = part.state === "done";
  if (resolved !== undefined) {
    if (resolved === isDone) return {};
    if (resolved && part.session === null) return "not_allowed";
    const state = resolved ? "done" : part.session === null ? "next" : "working";
    const others = resolvedByPerson.filter((id) => id !== thread);
    return {
      parts: parts.map((other) => (other === part ? { ...part, state, updatedAt: now } : other)),
      resolvedByPerson: resolved ? [...others, thread] : others,
    };
  }
  const { [thread]: at, ...others } = turnedDown;
  if (dismissed === (at !== undefined)) return {};
  if (dismissed && (isDone || part.session !== null)) return "not_allowed";
  return {
    turnedDown: dismissed ? { ...others, [thread]: now } : others,
    queued: queued.filter((id) => id !== thread),
  };
}

function threadOf(
  { mission, turnedDown = {}, resolvedByPerson = [], queued = [], movedIn = [] }: MockMission,
  part: MissionPart,
): MissionThread {
  const isDone = part.state === "done";
  const turnedDownAt = turnedDown[part.id];
  const isQueued = queued.includes(part.id);
  return {
    mission: mission.id,
    title: part.title,
    state: isDone
      ? "resolved"
      : turnedDownAt !== undefined
        ? "archived"
        : part.session !== null
          ? "idle"
          : isQueued
            ? "queued"
            : "suggested",
    since: turnedDownAt ?? part.updatedAt,
    session: part.session,
    about: part.session === null ? part.detail.slice(0, maxThreadAboutLength) : "",
    origin: movedIn.includes(part.id) ? "moved" : "coordinator",
    ...(isQueued && { suggestion: { card: null } }),
    resolvedAt: isDone ? part.updatedAt : null,
    resolvedBy: isDone ? (resolvedByPerson.includes(part.id) ? "person" : "coordinator") : null,
    createdAt: part.updatedAt,
  };
}

function threadsOf(
  one: MockMission,
  { before, limit = missionLimits.threads }: Params<"missions.threads">,
): Result<"missions.threads"> {
  const parts = one.parts ?? [];
  const end = before === undefined ? parts.length : before - 1;
  const first = Math.max(0, end - limit);
  const shown = parts.slice(first, end).map((part) => ({ id: part.id, ...threadOf(one, part) }));
  return { threads: shown.reverse(), next: first > 0 ? first + 1 : null };
}

const tokensOf = (scale: number) => ({
  input: 400 * scale,
  output: 900 * scale,
  cacheRead: 52_000 * scale,
  cacheWrite: 3_100 * scale,
});

const usageOf = (scale: number) => ({
  ...tokensOf(scale),
  turns: scale,
  reportedCostMicros: 41_000 * scale,
  estimatedCostMicros: 0,
  unpricedTokens: 0,
  cacheSavingsMicros: 140_000 * scale,
  cacheHitRate: scale ? 130 / 131 : null,
  priced: scale ? ("reported" as const) : ("unpriced" as const),
});

/** Every part with a session has used something, the first part the least. */
function usedBy(
  { mission, parts = [] }: MockMission,
  { thread }: Params<"missions.usage">,
): Result<"missions.usage"> | undefined {
  const share = (scale: number, { agent, model }: Mission["worker"]) => ({
    ...usageOf(scale),
    models: scale ? [{ agent, model, tokens: tokensOf(scale) }] : [],
  });
  const used = parts.map(({ id, title, session }, index) => ({
    scale: session === null ? 0 : index + 1,
    row: { id, title, session },
  }));
  const shown = used.filter(({ scale, row }) =>
    thread === undefined ? scale > 0 : row.id === thread,
  );
  if (thread !== undefined && !shown.length) return undefined;
  const sum = (list: typeof used) => list.reduce((total, { scale }) => total + scale, 0);
  const chief = mission.session === null ? 0 : parts.length * 3 + 1;
  const others = sum(used) - sum(shown);
  return {
    totals: usageOf(chief + sum(used)),
    coordinator: share(chief, mission.coordinator),
    threads: shown.reverse().map(({ scale, row }) => ({ ...row, ...share(scale, mission.worker) })),
    others: others ? usageOf(others) : null,
    pricesAsOf: "2026-07-01",
    overridden: 0,
  };
}

/** The name stands in for a goal until there is one, and a private folder stays the first. */
function withStandIns(
  { standIn, folders: [first] }: Mission,
  { goal, folders, ...fields }: Partial<Mission>,
): Partial<Mission> {
  const name = standIn?.includes("goal") ? fields.title : undefined;
  const left = goal === undefined ? standIn : standIn?.filter((word) => word !== "goal");
  const own = standIn?.includes("folder") && first !== undefined ? [first] : [];
  return {
    ...fields,
    ...((goal ?? name) !== undefined && { goal: goal ?? name }),
    ...(folders && { folders: [...new Set([...own, ...folders])] }),
    standIn: left?.length ? left : undefined,
  };
}

/** The rules without what a change did to them, or undefined when that cannot be told apart. */
function rulesWithout(
  rules: string,
  { before, after }: { before: string; after: string },
  { added, removed }: MissionRulesChange,
): string | undefined {
  if (rules === after) return before;
  const lines = rules.split("\n");
  const own = added.split("\n");
  const starts = lines.flatMap((_, at) =>
    own.every((line, i) => lines[at + i] === line) ? at : [],
  );
  if (!added || starts.length !== 1) return undefined;
  lines.splice(starts[0]!, own.length, ...(removed ? removed.split("\n") : []));
  return lines.join("\n");
}

/** Missions that are kept in the page, for the app without a server. */
export function mockMissions(
  given: readonly MockMission[] = [],
  /** Makes the session of a coordinator, and gives its id and the folder it works in. */
  startCoordinator?: (mission: Mission) => { session: string; folder: string },
  libraries = mockLibraries(),
  ruleLines?: RuleLines,
  sessions?: SampleSessions,
) {
  const held = new Map(given.map((one) => [one.mission.id, { ...one }]));
  const left = new Set<string>();
  for (const { mission, library } of given) libraries.add(mission.id, library);
  const versions = new Map<string, number>();
  const version = (mission: Mission, name: string) =>
    versions.get(mission.id + "/" + name) ?? mission.createdAt;
  let sequence = 0;
  const store = createMissions(
    async <M extends MissionMethod>(method: M, params: Params<M>): Promise<RequestOutcome<M>> => {
      if (method === "missions.writeFile") {
        const { id, name, ifUpdatedAt } = params as Params<"missions.writeFile">;
        const one = held.get(id);
        const current = one?.files?.[name] === undefined ? null : version(one.mission, name);
        if (ifUpdatedAt !== undefined && current !== ifUpdatedAt)
          return { outcome: "error", code: "conflict", message: "The file changed elsewhere." };
      }
      if (method === "missions.update") {
        const { id, ifUnchanged = {} } = params as Params<"missions.update">;
        const current: Record<string, unknown> = { color: "", ...held.get(id)?.mission };
        const isStale = Object.entries(ifUnchanged).some(
          ([key, value]) => JSON.stringify(current[key]) !== JSON.stringify(value),
        );
        if (isStale)
          return { outcome: "error", code: "conflict", message: "The project changed elsewhere." };
      }
      if (method === "missions.writeFile") {
        const { id, name, ifUpdatedAt } = params as Params<"missions.writeFile">;
        const one = held.get(id);
        const there = one?.files?.[name] === undefined ? null : version(one.mission, name);
        if (ifUpdatedAt !== undefined && ifUpdatedAt !== there)
          return { outcome: "error", code: "conflict", message: "The file changed elsewhere." };
      }
      if (method === "missions.changeThread") {
        const edit = params as Params<"missions.changeThread">;
        const one = held.get(edit.id);
        const more = one ? changeThread(one, edit, now()) : "not_found";
        if (typeof more === "string")
          return { outcome: "error", code: more, message: "This thread cannot be changed." };
        const isOpening = edit.resolved === false || edit.dismissed === false;
        if (one && Object.keys(more).length)
          change(one, isOpening ? { state: "working", reached: null } : {}, more);
        return { outcome: "result", connection: 0, result: {} as Result<M> };
      }
      if (method === "missions.addSession") {
        const reply = addSession(params as Params<"missions.addSession">);
        return typeof reply === "string"
          ? { outcome: "result", connection: 0, result: { thread: reply } as Result<M> }
          : { outcome: "error", ...reply };
      }
      if (method === "missions.takeOut") {
        const refusal = takeOut(params as Params<"missions.takeOut">);
        return refusal
          ? { outcome: "error", ...refusal }
          : { outcome: "result", connection: 0, result: {} as Result<M> };
      }
      if (isLibraryMethod(method)) {
        const reply = answerLibrary(method, params as Params<typeof method>);
        return "code" in reply
          ? { outcome: "error", ...reply }
          : { outcome: "result", connection: 0, result: reply as Result<M> };
      }
      const isRefused =
        method === "missions.goOn" ||
        method === "missions.tellNews" ||
        method === "missions.restartCoordinator";
      if (isRefused && held.get((params as { id: string }).id)?.mission.pausedAt)
        return {
          outcome: "error",
          code: "project_paused",
          message: "This project is paused. Resume it to go on.",
        };
      if (method === "missions.startThreads" || method === "missions.changeTask") {
        const one = held.get((params as { id: string }).id);
        const more = !one
          ? "not_found"
          : method === "missions.startThreads"
            ? startThreads(one, params as Params<"missions.startThreads">)
            : changeTask(one, params as Params<"missions.changeTask">, now());
        if (typeof more === "string")
          return { outcome: "error", code: more, message: "This thread cannot be changed." };
        const next = { ...one!, ...more };
        if (Object.keys(more).length) change(one!, {}, more);
        const result =
          method === "missions.changeTask"
            ? {}
            : {
                threads: (params as Params<"missions.startThreads">).threads.map((id) => ({
                  id,
                  state: threadOf(
                    next,
                    next.parts!.find((part) => part.id === id)!,
                  ).state,
                })),
              };
        return { outcome: "result", connection: 0, result: result as Result<M> };
      }
      if (method === "missions.undoRules") {
        const { id, change } = params as Params<"missions.undoRules">;
        const failure = undoRules(id, change);
        if (failure) return { outcome: "error", ...failure };
      }
      const value = answer(method, params);
      return value
        ? { outcome: "result", connection: 0, result: value as Result<M> }
        : { outcome: "error", code: "not_found", message: "No such project" };
    },
  );
  store.sync({ source: "sample" });
  const now = () => Date.now();

  function addSession({ id, session, lowerMode }: Params<"missions.addSession">): string | Refusal {
    const one = held.get(id);
    const moved = sessions?.find(session);
    if (!one || !moved) return { code: "not_found", message: "There is no such session here." };
    if (one.mission.archivedAt !== null)
      return { code: "session_archived", message: "This project is archived." };
    const there = one.parts?.find((part) => part.session === session);
    if (there) return there.id;
    if (one.mission.pausedAt != null)
      return {
        code: "project_paused",
        message: "This project is paused. Resume it to go on.",
      };
    if (moved.mission)
      return { code: "not_allowed", message: "This session is in another project." };
    const orderOf = (mode: string | null | undefined) =>
      permissionModes.findIndex((known) => known === mode);
    const most = one.mission.session && sessions!.find(one.mission.session)?.mode;
    const isTooHigh = !!most && orderOf(moved.mode) > orderOf(most);
    if (isTooHigh && !lowerMode)
      return {
        code: "mode_too_high",
        message: "This session may do more than the project allows.",
      };
    const thread = `thread-of-${session}`;
    const part: MissionPart = {
      id: thread,
      title: moved.title,
      detail: "",
      state: "working",
      session,
      note: "",
      pullRequests: [],
      updatedAt: now(),
    };
    change(
      one,
      { state: "working", reached: null },
      { parts: [...(one.parts ?? []), part], movedIn: [...(one.movedIn ?? []), thread] },
    );
    sessions!.change(session, {
      mission: { id, part: thread },
      ...(isTooHigh && { mode: most }),
    });
    return thread;
  }

  function takeOut({ id, thread }: Params<"missions.takeOut">): Refusal | undefined {
    const one = held.get(id);
    const part = one?.parts?.find((other) => other.id === thread);
    const key = id + "/" + thread;
    if (one && one.mission.archivedAt !== null)
      return { code: "session_archived", message: "This project is archived." };
    if (one && !part && left.has(key)) return undefined;
    if (!one || !part) return { code: "not_found", message: "There is no such thread here." };
    if (!one.movedIn?.includes(thread))
      return {
        code: "not_allowed",
        message: "This thread began in this project, so it stays there.",
      };
    change(
      one,
      {},
      {
        parts: one.parts!.filter((other) => other !== part),
        movedIn: one.movedIn.filter((other) => other !== thread),
      },
    );
    store.apply([{ kind: "mission-thread", id: thread, seq: ++sequence, data: { removed: true } }]);
    left.add(key);
    if (part.session !== null) sessions!.change(part.session, { mission: undefined });
    return undefined;
  }

  function answerLibrary(
    method: Extract<MissionMethod, `missions.library${string}`>,
    params: Params<typeof method>,
  ): object | Refusal {
    const one = held.get(params.id);
    const library = libraries.of(params.id);
    if (!one || !library) return { code: "not_found", message: "No such project" };
    const isReading = method === "missions.library" || method === "missions.libraryRemoved";
    if (!isReading && one.mission.archivedAt !== null)
      return { code: "session_archived", message: "The project is archived." };
    const before = library.changedAt;
    const reply = library.answer(method, params);
    if (library.changedAt !== before) publish(one);
    return reply;
  }
  libraries.changed = (id) => publish(held.get(id)!);

  function publish(one: MockMission) {
    held.set(one.mission.id, one);
    const { id, title, icon, color, state, session, notify, createdAt, updatedAt, archivedAt } =
      one.mission;
    const parts = plannedParts(one);
    store.apply([
      {
        kind: "mission",
        id,
        seq: ++sequence,
        data: {
          title,
          icon,
          ...(color && { color }),
          state,
          session,
          done: parts.filter((part) => part.state === "done").length,
          total: parts.length,
          needsYou: archivedAt === null ? (one.needsYou ?? one.asks?.length ?? 0) : 0,
          newDecisions: (one.decisions ?? []).filter(
            ({ differs, at }) => differs && at > one.mission.seenAt,
          ).length,
          ...(notify !== undefined && { notify }),
          createdAt,
          updatedAt,
          archivedAt,
          library: libraries.of(id)!.state(),
          pausedAt: one.mission.pausedAt ?? null,
          cutOff: archivedAt === null ? (one.cutOff ?? []) : [],
          newsWaiting: archivedAt === null ? (one.newsWaiting ?? 0) : 0,
          silentSince: archivedAt === null ? (one.silentSince ?? null) : null,
        },
      },
      ...(one.parts ?? [])
        .filter(({ id }) => one.named || one.movedIn?.includes(id))
        .map((part) => ({
          kind: "mission-thread" as const,
          id: part.id,
          seq: ++sequence,
          data:
            archivedAt === null
              ? { ...threadOf(one, part), ...one.named?.[part.id] }
              : { removed: true as const },
        })),
    ]);
  }

  function change(one: MockMission, values: Partial<Mission>, more: Partial<MockMission> = {}) {
    const updatedAt = Math.max(now(), one.mission.updatedAt + 1);
    const next = { ...one, ...more, mission: { ...one.mission, ...values, updatedAt } };
    publish(next);
    return { mission: next.mission };
  }

  function undoRules(id: string, name: string): { code: string; message: string } | undefined {
    const one = held.get(id);
    const line = one && ruleLines?.find(one.mission.session, name);
    const texts = one?.ruleChanges?.[name];
    if (!line || !texts) return { code: "not_found", message: "No such change of the rules" };
    if (one.mission.archivedAt !== null)
      return { code: "session_archived", message: "The project is archived." };
    if (line.undone) return undefined;
    const rules = rulesWithout(one.mission.rules, texts, line);
    if (rules === undefined)
      return {
        code: "conflict",
        message: "The rules were changed again since. Change them under Rules.",
      };
    change(one, { rules });
    ruleLines!.markUndone(one.mission.session, name);
    return undefined;
  }

  function answer(method: MissionMethod, params: Params<MissionMethod>): object | undefined {
    if (method === "missions.create") {
      const { mode: _, goal, folders, files, ...fields } = params as Params<"missions.create">;
      const standIn = [...(goal ? [] : ["goal"]), ...(folders ? [] : ["folder"])];
      const begins = held.size === 0 && (standIn.length < 2 || files !== undefined);
      const made: Mission = {
        endless: !goal,
        maxSessions: 4,
        rules: "",
        ...fields,
        goal: goal ?? fields.title,
        folders: folders ?? ["without-folder"],
        ...(standIn.length && { standIn }),
        opening: begins ? "begins" : "waits",
        id: String(++sequence).padStart(22, "0"),
        notify: defaultMissionNotices,
        state: "working",
        reached: null,
        session: null,
        seenAt: now(),
        createdAt: now(),
        updatedAt: now(),
        archivedAt: null,
      };
      const started = startCoordinator?.(made);
      const mission = started
        ? { ...made, session: started.session, folders: folders ?? [started.folder] }
        : made;
      libraries.add(mission.id);
      publish({ mission });
      return { mission };
    }
    const one = held.get((params as { id: string }).id);
    if (!one) return undefined;
    switch (method) {
      case "missions.get": {
        const { mission, decisions = [], asks = [], files = {} } = one;
        const names = Object.keys(files).map((name) => ({
          name,
          updatedAt: version(mission, name),
        }));
        return {
          mission,
          parts: plannedParts(one),
          decisions,
          asks,
          files: names,
        } satisfies MissionDetail;
      }
      case "missions.undoRules":
        return { mission: one.mission };
      case "missions.threads":
        return threadsOf(one, params as Params<"missions.threads">);
      case "missions.usage":
        return usedBy(one, params as Params<"missions.usage">);
      case "missions.update": {
        const { id: _, ifUnchanged: __, ...fields } = params as Params<"missions.update">;
        return change(one, withStandIns(one.mission, fields));
      }
      case "missions.archive": {
        const { archived } = params as Params<"missions.archive">;
        return change(one, { archivedAt: archived ? now() : null });
      }
      case "missions.pause": {
        const { paused } = params as Params<"missions.pause">;
        if (paused === !!one.mission.pausedAt) return { mission: one.mission };
        return change(one, { pausedAt: paused ? now() : null });
      }
      case "missions.goOn": {
        const { sessions } = params as Params<"missions.goOn">;
        const cutOff = one.cutOff?.filter((id) => sessions && !sessions.includes(id));
        publish({ ...one, cutOff });
        return {};
      }
      case "missions.tellNews":
        publish({ ...one, newsWaiting: 0 });
        return {};
      case "missions.restartCoordinator":
        publish({ ...one, silentSince: undefined });
        return {};
      case "missions.answer": {
        const { ask, folder } = params as Params<"missions.answer">;
        const asks = one.asks?.filter(({ id }) => id !== ask);
        const needsYou = Math.max(0, (one.needsYou ?? one.asks!.length) - 1);
        const allowed = folder?.path && one.asks?.find(({ id }) => id === ask)?.folder;
        change(one, {}, { asks, needsYou, ...(allowed && startIn(one, ask, allowed, now())) });
        return {};
      }
      case "missions.keepDecision": {
        const { decision } = params as Params<"missions.keepDecision">;
        const decisions = one.decisions?.map((kept) =>
          kept.id === decision ? { ...kept, differs: false } : kept,
        );
        change(one, {}, { decisions });
        return {};
      }
      case "missions.seen":
        change(one, { seenAt: (params as Params<"missions.seen">).at });
        return {};
      case "missions.readFile": {
        const { name } = params as Params<"missions.readFile">;
        const text = one.files?.[name];
        return text === undefined
          ? undefined
          : { name, text, updatedAt: version(one.mission, name) };
      }
      case "missions.writeFile": {
        const { name, text } = params as Params<"missions.writeFile">;
        const { [name]: _, ...others } = one.files ?? {};
        const files = text === null ? others : { [missionIndexFile]: "", ...others, [name]: text };
        versions.set(one.mission.id + "/" + name, Math.max(now(), version(one.mission, name) + 1));
        change(one, {}, { files });
        return {};
      }
      default:
        return undefined;
    }
  }

  /** Opens the resolved thread of a session that the person sent a message to. */
  function asked(session: string) {
    for (const one of held.values()) {
      const part = one.parts?.find((part) => part.session === session);
      if (part?.state !== "done") continue;
      const more = changeThread(
        one,
        { id: one.mission.id, thread: part.id, resolved: false },
        now(),
      );
      if (typeof more === "object") change(one, { state: "working", reached: null }, more);
    }
  }

  /** Gives a thread the name that the person gave to the session it shows. */
  function named(session: string, title: string) {
    for (const one of held.values()) {
      const part = one.parts?.find((part) => part.session === session);
      if (!part || part.title === title) continue;
      const parts = one.parts!.map((other) => (other === part ? { ...part, title } : other));
      change(one, {}, { parts });
    }
  }

  /** The coordinator asks the person for something more. */
  function wants(mission: string, ask: MissionAsk) {
    const one = held.get(mission)!;
    change(one, {}, { asks: [...(one.asks ?? []), ask], needsYou: (one.needsYou ?? 0) + 1 });
  }

  for (const one of held.values()) publish(one);
  return Object.assign(store, { asked, named, wants });
}
