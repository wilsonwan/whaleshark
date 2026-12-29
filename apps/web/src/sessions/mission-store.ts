import {
  missionIdSchema,
  missionEditsFeature,
  missionKeptFilesFeature,
  missionLibraryFeature,
  missionLimitsFeature,
  missionMessagesFeature,
  missionLooksFeature,
  missionMovesFeature,
  missionNamesFeature,
  missionPauseFeature,
  missionRestartFeature,
  missionRuleChangesFeature,
  missionsFeature,
  missionSuggestionsFeature,
  missionThreadEditsFeature,
  missionThreadNamesFeature,
  missionThreadsFeature,
  missionUsageFeature,
  type Entity,
  type Mission,
  type missionMethods,
  type MissionThread,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import type { RequestOutcome } from "../desktop";
import type { ConnectionStatus } from "./data";
import { hasFeature } from "./ready";

export type MissionMethod = keyof typeof missionMethods;
type Request = <M extends MissionMethod>(
  method: M,
  params: Params<M>,
) => Promise<RequestOutcome<M>>;
type Data = Extract<Entity, { kind: "mission" }>["data"];
export interface MissionRow {
  id: string;
  seq: number;
  data: Exclude<Data, { removed: true }>;
}
/** How many files a mission keeps, and when they last changed. */
export type LibraryState = NonNullable<MissionRow["data"]["library"]>;
export type MissionDetail = Result<"missions.get">;
export interface MissionThreadRow extends MissionThread {
  seq: number;
}

export class MissionError extends Error {
  readonly code: string;
  constructor(message: string, code = "") {
    super(message);
    this.code = code;
  }
}

const lost = "The connection was lost. Check before you try again.";

export const tooOld = "The server on this connection is too old for projects.";

const pauseMethods: ReadonlySet<MissionMethod> = new Set([
  "missions.pause",
  "missions.goOn",
  "missions.tellNews",
]);

const moveMethods: ReadonlySet<MissionMethod> = new Set([
  "missions.addSession",
  "missions.takeOut",
]);

type Edits = NonNullable<Params<"missions.update">["ifUnchanged"]>;

const comparable = (values: { [Key in keyof Edits]: unknown }, key: keyof Edits) =>
  JSON.stringify(key === "color" ? (values.color ?? "") : values[key]);

const isIncomplete = ({ goal, folders }: Params<"missions.create">) => !goal || !folders;

/** The missions of one computer. The rows come with the directory, and the rest is read when shown. */
export function createMissions(request: Request) {
  let rows: ReadonlyMap<string, MissionRow> = new Map();
  let threads: ReadonlyMap<string, MissionThreadRow> = new Map();
  let connection: number | undefined;
  let supported = false;
  let checksEdits = false;
  let hasThreads = false;
  let hasUsage = false;
  let hasLooks = false;
  let editsThreads = false;
  let namesThreads = false;
  let hasLibrary = false;
  let startsThreads = false;
  let movesSessions = false;
  let undoesRules = false;
  let takesOnlyNames = false;
  let hasPause = false;
  let hasLimits = false;
  let keepsFiles = false;
  let hasMessages = false;
  let restarts = false;
  let generation = 0;
  const details = new Map<string, MissionDetail>();
  const made = new Map<string, Mission>();
  const coming = new Set<string>();
  /** The project as an own change gave it, with the detail that it was read into. */
  const answered = new Map<string, { from: MissionDetail; detail: MissionDetail }>();
  const failures = new Map<string, string>();
  const reading = new Set<string>();
  const wanted = new Map<string, number>();
  const listeners = new Set<() => void>();
  const libraries = new Map<string, LibraryState>();
  const libraryListeners = new Set<() => void>();
  const read = () => ({
    rows,
    connection,
    supported,
    hasLooks,
    /** Whether projects can write to each other here, kept while the connection is away. */
    hasMessages,
    takesOnlyNames,
    /** Whether threads can be resolved and get a name here, kept while the connection is away. */
    editsThreads,
    namesThreads,
    hasLibrary,
    /** Whether a change of the rules can be taken back here, kept in the same way. */
    undoesRules,
    /** Whether a memory file that is removed is kept, also while the connection is away. */
    keepsFiles,
    /** Whether a person can start suggested threads here, kept while the connection is away. */
    startsThreads,
    /** Whether a coordinator can be restarted here, kept while the connection is away. */
    restarts,
    /** Whether a session can move into a project and out again here, kept in the same way. */
    movesSessions,
    /** Whether the server tells what each thread used, kept in the same way. */
    hasUsage,
  });
  let missions = read();
  let snapshot = { ...missions, threads };

  function tell() {
    snapshot = { ...missions, threads };
    for (const listener of listeners) listener();
  }

  function publish() {
    missions = read();
    tell();
  }

  function sync(status: ConnectionStatus) {
    checksEdits = hasFeature(status, missionEditsFeature);
    hasThreads = hasFeature(status, missionThreadsFeature);
    hasPause = hasFeature(status, missionPauseFeature);
    hasLimits = hasFeature(status, missionLimitsFeature);
    const next =
      status.source === "sample"
        ? 0
        : status.live && status.state.state === "connected"
          ? status.state.connection
          : undefined;
    const looks = next === undefined ? hasLooks : hasFeature(status, missionLooksFeature);
    const messages = next === undefined ? hasMessages : hasFeature(status, missionMessagesFeature);
    const names = next === undefined ? takesOnlyNames : hasFeature(status, missionNamesFeature);
    const has =
      hasFeature(status, missionsFeature) || (next === undefined && supported && rows.size > 0);
    const library = hasFeature(status, missionLibraryFeature) || (next === undefined && hasLibrary);
    const edits =
      hasFeature(status, missionThreadEditsFeature) || (next === undefined && editsThreads);
    const threadNames =
      hasFeature(status, missionThreadNamesFeature) || (next === undefined && namesThreads);
    const undoes =
      hasFeature(status, missionRuleChangesFeature) || (next === undefined && undoesRules);
    const keeps = hasFeature(status, missionKeptFilesFeature) || (next === undefined && keepsFiles);
    const starts =
      hasFeature(status, missionSuggestionsFeature) || (next === undefined && startsThreads);
    const canRestart =
      hasFeature(status, missionRestartFeature) || (next === undefined && restarts);
    const moves = hasFeature(status, missionMovesFeature) || (next === undefined && movesSessions);
    const usage = hasFeature(status, missionUsageFeature) || (next === undefined && hasUsage);
    const isSame =
      next === connection &&
      has === supported &&
      looks === hasLooks &&
      messages === hasMessages &&
      names === takesOnlyNames &&
      edits === editsThreads &&
      threadNames === namesThreads &&
      library === hasLibrary &&
      undoes === undoesRules &&
      keeps === keepsFiles &&
      starts === startsThreads &&
      canRestart === restarts &&
      moves === movesSessions &&
      usage === hasUsage;
    if (isSame) return;
    if (next !== connection) generation++;
    connection = next;
    supported = has;
    hasLooks = looks;
    hasMessages = messages;
    takesOnlyNames = names;
    editsThreads = edits;
    namesThreads = threadNames;
    hasLibrary = library;
    undoesRules = undoes;
    keepsFiles = keeps;
    startsThreads = starts;
    restarts = canRestart;
    movesSessions = moves;
    hasUsage = usage;
    publish();
    if (next !== undefined) for (const id of wanted.keys()) void load(id);
  }

  /** Whether a thread changed. */
  function applyThreads(entities: readonly Entity[], reset: boolean) {
    let changed: Map<string, MissionThreadRow> | undefined;
    if (reset && threads.size) changed = new Map();
    for (const { kind, id, seq, data } of entities) {
      if (kind !== "mission-thread") continue;
      const before = (changed ?? threads).get(id);
      if (before && before.seq >= seq) continue;
      changed ??= new Map(threads);
      if ("removed" in data) changed.delete(id);
      else changed.set(id, { ...data, seq });
    }
    if (changed) threads = changed;
    return !!changed;
  }

  function apply(entities: readonly Entity[], reset = false) {
    const threadsChanged = applyThreads(entities, reset);
    let changed: Map<string, MissionRow> | undefined;
    let changedFiles = false;
    if (reset && rows.size) changed = new Map();
    if (reset) libraries.clear();
    for (const entity of entities) {
      if (entity.kind !== "mission" || !missionIdSchema.safeParse(entity.id).success) continue;
      const before = (changed ?? rows).get(entity.id);
      if (before && before.seq >= entity.seq) continue;
      coming.delete(entity.id);
      if (!("removed" in entity.data)) {
        const { library, ...data } = entity.data;
        changedFiles ||= libraries.get(entity.id)?.changedAt !== library?.changedAt;
        if (library) libraries.set(entity.id, library);
        else libraries.delete(entity.id);
        if (before && JSON.stringify(before.data) === JSON.stringify(data)) {
          before.seq = entity.seq;
          continue;
        }
        changed ??= new Map(rows);
        changed.set(entity.id, { id: entity.id, seq: entity.seq, data });
        continue;
      }
      changed ??= new Map(rows);
      changed.delete(entity.id);
      details.delete(entity.id);
      answered.delete(entity.id);
      libraries.delete(entity.id);
    }
    if (changed) {
      rows = changed;
      publish();
      for (const id of wanted.keys()) if (isOutdated(id)) void load(id);
    } else if (threadsChanged) tell();
    if (changedFiles) for (const listener of libraryListeners) listener();
  }

  const isOutdated = (id: string) => {
    const row = rows.get(id);
    return row !== undefined && details.get(id)?.mission.updatedAt !== row.data.updatedAt;
  };

  async function call<M extends MissionMethod>(method: M, params: Params<M>): Promise<Result<M>> {
    if (connection === undefined) throw new MissionError("Disconnected.", "lost");
    if (
      !supported ||
      (method === "missions.threads" && !hasThreads) ||
      (method === "missions.usage" && !hasUsage) ||
      (method === "missions.changeThread" && !editsThreads) ||
      (method.startsWith("missions.library") && !hasLibrary) ||
      ((method === "missions.startThreads" || method === "missions.changeTask") &&
        !startsThreads) ||
      (method === "missions.undoRules" && !undoesRules) ||
      (moveMethods.has(method) && !movesSessions) ||
      (method === "missions.create" &&
        !takesOnlyNames &&
        isIncomplete(params as Params<"missions.create">)) ||
      (pauseMethods.has(method) && !hasPause) ||
      (method === "missions.restartCoordinator" && !restarts) ||
      ("continueAfterLimit" in params && !hasLimits) ||
      ("projectMessages" in params && !hasMessages)
    )
      throw new MissionError(tooOld, "unknown_method");
    if (method === "missions.update") {
      const { id, ifUnchanged, ...changes } = params as Params<"missions.update">;
      const current = known(id)?.mission;
      if (current && ifUnchanged) {
        for (const key of Object.keys(ifUnchanged) as (keyof typeof ifUnchanged)[]) {
          if (comparable(current, key) !== comparable(ifUnchanged, key))
            throw new MissionError(
              "This project changed elsewhere. Reopen it to see the latest values.",
              "conflict",
            );
        }
      }
      if (!checksEdits) params = { id, ...changes } as Params<M>;
    }
    const on = connection;
    const reply = await request(method, params);
    if (reply.outcome === "error") {
      if (reply.code === "unknown_method") throw new MissionError(tooOld, reply.code);
      throw new MissionError(reply.message, reply.code);
    }
    if (reply.outcome === "failure" || reply.connection !== on)
      throw new MissionError(lost, "lost");
    if (method === "missions.create") {
      const { mission } = reply.result as Result<"missions.create">;
      made.set(mission.id, mission);
      if (!rows.has(mission.id)) coming.add(mission.id);
    }
    if (method !== "missions.get" && "mission" in reply.result) showAnswer(reply.result.mission);
    return reply.result;
  }

  const known = (id: string) => {
    const detail = details.get(id);
    const answer = answered.get(id);
    return answer && answer.from === detail ? answer.detail : detail;
  };

  /** Shows what an own change gave at once. The rest of the project is still read again. */
  function showAnswer(mission: Mission) {
    const from = details.get(mission.id);
    if (!from || mission.updatedAt <= known(mission.id)!.mission.updatedAt) return;
    answered.set(mission.id, { from, detail: { ...from, mission } });
    publish();
  }

  async function load(id: string) {
    if (reading.has(id) || connection === undefined) return;
    const from = generation;
    reading.add(id);
    let failed = false;
    try {
      const detail = await call("missions.get", { id });
      if (from !== generation) return;
      const shown = known(id)?.mission;
      details.set(id, detail);
      answered.delete(id);
      if (shown) showAnswer(shown);
      failures.delete(id);
    } catch (problem) {
      failed = true;
      if (from === generation)
        failures.set(
          id,
          problem instanceof Error ? problem.message : "Could not read the project.",
        );
    } finally {
      reading.delete(id);
      publish();
      const changedMeanwhile = from !== generation || (!failed && isOlder(id));
      if (wanted.has(id) && changedMeanwhile) void load(id);
    }
  }

  const isOlder = (id: string) => {
    const row = rows.get(id);
    const detail = details.get(id);
    return !!row && !!detail && detail.mission.updatedAt < row.data.updatedAt;
  };

  return {
    apply,
    sync,
    call,
    snapshot: () => snapshot,
    /** The snapshot without the threads: the same object for as long as only threads change. */
    missions: () => missions,
    /** The mission as last read, kept while its connection is away. */
    known,
    /** The mission as last read, or else as it was made in this window. */
    mission: (id: string) => known(id)?.mission ?? made.get(id),
    /** Whether the mission was made in this window and is not listed yet. */
    isComing: (id: string) => coming.has(id),
    /** Whether the mission changed since it was read. */
    isOutdated,
    /** The title of a thread that the directory tells of. */
    threadTitle: (part: string) => threads.get(part)?.title,
    failure: (id: string) => failures.get(id),
    /** What the directory tells of the files of a mission. A change of it alone changes no row. */
    library: (id: string) => libraries.get(id),
    subscribeLibrary(this: void, listener: () => void) {
      libraryListeners.add(listener);
      return () => {
        libraryListeners.delete(listener);
      };
    },
    retry: (id: string) => void load(id),
    /** Reads the mission now and after each change, until the returned function is called. */
    follow(id: string) {
      wanted.set(id, (wanted.get(id) ?? 0) + 1);
      if (!details.has(id) || isOutdated(id)) void load(id);
      return () => {
        const left = (wanted.get(id) ?? 1) - 1;
        if (left > 0) wanted.set(id, left);
        else wanted.delete(id);
      };
    },
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export type Missions = ReturnType<typeof createMissions>;
