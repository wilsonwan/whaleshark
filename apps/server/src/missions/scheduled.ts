import {
  errorCode,
  maxTitleLength,
  missionLimits,
  type ParsedParams,
  type Schedule,
} from "@whaleshark/protocol";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import { DeliveryBlockedByMove, type DeliverySessions } from "../schedules/delivery.ts";
import { ActionError, type Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { missionLink } from "./link.ts";
import { isPaused } from "./pause.ts";
import type { MissionStore, StoredMission, StoredPart } from "./store.ts";
import { problemWords, type Place } from "./suggestions.ts";
import type { Untold } from "./untold.ts";

type SavedPart = Omit<StoredPart, "session">;
type NewSession = Extract<Schedule["target"], { kind: "new" }>;
type Origin = Pick<Schedule, "target" | "createdBy">;
type Worker = Pick<ParsedParams<"sessions.start">, "agent" | "model" | "thinkingLevel">;

export class TooManyThreads extends ActionError {
  constructor() {
    super(
      errorCode.limitReached,
      `A project has at most ${missionLimits.parts} threads. Drop parts that are no longer needed with mission_part`,
    );
  }
}

/** The project has no room, so the run waits as it does for a move, with what its script found. */
export class WaitsForRoom extends DeliveryBlockedByMove {}

interface Host {
  clock: SessionClock;
  log: (line: string) => void;
  sessions: Pick<Sessions, "conversation" | "hideGiven" | "rename">;
  store: MissionStore;
  untold: Untold;
  /** The project that the session coordinates. */
  coordinates: (session: string) => string | undefined;
  isArchiving: (mission: string) => boolean;
  /** How many threads may start now, after those that the person started. */
  room: (mission: string) => number;
  folder: (mission: StoredMission, folder: string | undefined) => { id: string } | undefined;
  folders: (mission: StoredMission) => readonly { id: string; name: string }[];
  /** The part that a new thread is made with, or a refusal when the project has too many. */
  newPart: (mission: StoredMission, title: string) => SavedPart;
  /** `joined` runs in the transaction that makes the session, after the thread is in the plan. */
  hold: (mission: string, part: SavedPart, joined: () => void) => Place;
  worker: (mission: StoredMission) => Worker;
  noteStarted: (coordinator: string, session: string) => void;
}

/** A place that a run has in its project, from before its session is made until it runs. */
export interface ThreadPlace {
  /** Starts the session as a thread of the project. */
  through: (sessions: DeliverySessions) => DeliverySessions;
  release: (started: boolean) => void;
}

/** The threads that the automations of a coordinator start. */
export class ScheduledThreads {
  readonly #host: Host;

  constructor(host: Host) {
    this.#host = host;
  }

  /** The project in which each run is a new thread. Undefined for every other automation. */
  missionOf({ target, createdBy }: Origin): string | undefined {
    return target.kind === "new" && createdBy.kind === "agent"
      ? this.#host.coordinates(createdBy.session)
      : undefined;
  }

  /** Refuses an automation whose folder is not one of the project. */
  checkFolder(mission: string, { project }: NewSession): void {
    if (!this.#host.folder(this.#host.store.get(mission), project))
      throw new MethodError(errorCode.notFound, "Its folder no longer belongs to the project.");
  }

  /** Where the threads of a new automation work, and the agent that it is stored with. */
  choices(coordinator: string, folder: string | undefined): { folder: string; agent: string } {
    const mission = this.#host.store.get(this.#host.coordinates(coordinator)!);
    const found = this.#host.folder(mission, folder);
    if (!found) throw new ActionError("invalid_input", "The project has no folder with that id");
    return { folder: found.id, agent: mission.worker.agent };
  }

  /** The folder to name when it says where a thread works, as the project has others too. */
  folderName(mission: string, { project }: NewSession): string | undefined {
    const folders = this.#host.folders(this.#host.store.get(mission));
    return folders.length > 1 ? folders.find(({ id }) => id === project)?.name : undefined;
  }

  /** Whether nothing starts in the project, so that a run that waits is over. */
  isClosed(id: string): boolean {
    const mission = this.#host.store.get(id);
    return mission.archivedAt !== null || isPaused(mission);
  }

  /** Whether one more thread may start, when so many runs that came before have no place yet. */
  hasRoom(mission: string, before = 0): boolean {
    return !this.#host.isArchiving(mission) && this.#host.room(mission) > before;
  }

  checkRoom(mission: string, before = 0): void {
    if (!this.hasRoom(mission, before)) throw new WaitsForRoom();
  }

  /** Takes a place in the project for one run, by the same steps as for the coordinator. */
  reserve(id: string, schedule: Schedule): ThreadPlace {
    const { store, sessions, clock, untold } = this.#host;
    const { target, createdBy, name, prompt } = schedule;
    if (target.kind !== "new" || createdBy.kind !== "agent") throw new Error("Not a new thread");
    this.checkRoom(id);
    const coordinator = createdBy.session;
    const conversation = sessions.conversation();
    const title = cutString(conversation.scrub(coordinator, name), maxTitleLength);
    const part = {
      ...this.#host.newPart(store.get(id), title),
      detail: cutString(conversation.scrub(coordinator, prompt), missionLimits.detail),
    };
    const place = this.#host.hold(id, part, () => {
      const now = clock.now();
      store.keepThread(id, part, now, "schedule");
      untold.add(id, part.id, { act: "started", by: "schedule", at: now });
    });
    let session: string | undefined;
    return {
      through: (methods) => ({
        start: async (params) => {
          const made = await methods.start({
            ...params,
            ...this.#worker(id, target),
            [missionLink]: place.link,
          } as typeof params);
          session = made.session.id;
          sessions.rename({ session, title });
          return made;
        },
        send: methods.send,
      }),
      release: (started) => {
        try {
          place.release(started);
        } catch (error) {
          if (!(error instanceof MethodError)) throw error;
          this.#host.log(`Could not say that the thread ${part.id} works: ${error.code}`);
        }
        if (started && session !== undefined) this.#host.noteStarted(coordinator, session);
      },
    };
  }

  /** The choice for threads of today, while the automation names no other agent or model. */
  #worker(id: string, { agent, model }: NewSession): Partial<Worker> {
    const worker = this.#host.worker(this.#host.store.get(id));
    return model === undefined && worker.agent === agent ? worker : {};
  }

  /** Why a run made no thread, in words for a person. */
  problem(error: MethodError): string {
    if (error.code === errorCode.projectPaused) return "the project is paused";
    if (error.code === errorCode.sessionArchived) return "the project is archived";
    if (error instanceof TooManyThreads) return "the project has as many threads as it can have";
    return this.#host.sessions.hideGiven(problemWords(error));
  }
}
