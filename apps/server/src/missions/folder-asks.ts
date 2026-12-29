import type { DatabaseSync } from "node:sqlite";
import { errorCode, missionLimits, type MissionAsk, type ParsedParams } from "@whaleshark/protocol";
import { isInside, type NamedFolder } from "../folders.ts";
import { requireDurableWrite } from "../full-disk.ts";
import { cutString } from "../item-size.ts";
import { MethodError } from "../method-error.ts";
import { inTransaction } from "../session-store.ts";
import { ActionError, sender, type SentBy, type Sessions } from "../sessions.ts";
import type { SessionClock } from "../timeline.ts";
import { FolderStore, type WantedFolder } from "./folder-store.ts";
import { missionAnswer } from "./link.ts";
import type { MissionStore, StoredMission, StoredPart } from "./store.ts";
import type { Suggestions } from "./suggestions.ts";
import type { Folder } from "./words.ts";

/** The answers of an app that shows an ask for a folder as a question. */
const allowOnce = "Allow once";
const refusal = "No";

/** Less than this is never left of a title in the text of an ask. */
const shortestTitle = 30;

/** The folders of this computer. */
export interface ComputerFolders {
  /** Refuses what cannot be a folder of Whaleshark. */
  check: (path: string) => Promise<NamedFolder>;
  /** The folder that Whaleshark knows at this real path, which it adds when there is none. */
  add: (path: string) => Folder;
}

interface Host {
  db: DatabaseSync;
  clock: SessionClock;
  sessions: Sessions;
  store: MissionStore;
  suggestions: Suggestions;
  computer: ComputerFolders;
  /** Throws while nothing of the project may start. */
  active: (mission: string) => StoredMission;
  parts: (mission: string, ids: Iterable<string>) => StoredPart[];
  /** The folders of the project. */
  folders: (mission: StoredMission) => Folder[];
  folder: (id: string) => Folder | undefined;
  ask: (
    mission: string,
    ask: Omit<MissionAsk, "id" | "at" | "folder">,
    kept: (ask: string) => void,
  ) => string;
  send: (
    params: ParsedParams<"sessions.send"> & SentBy & { [missionAnswer]: () => void },
  ) => unknown;
  /** Writes in the chat of the coordinator that it wrote to a thread. */
  noteSent: (coordinator: string, session: string) => void;
  /** Adds a notice to the conversation of a thread. */
  say: (session: string, notice: string) => void;
}

/** What the coordinator proposes: a new thread by its `title`, or one that exists. */
export interface ProposedFolder {
  title?: string | undefined;
  thread?: string | undefined;
  /** The task, or the message. */
  text: string;
  paths: readonly string[];
  worktree?: boolean | undefined;
}

/** What the person allows. */
export interface AllowedFolder {
  wanted: WantedFolder;
  path: string;
  worktree?: boolean | undefined;
}

type Answer = Pick<ParsedParams<"missions.answer">, "text" | "folder">;

export const allowedNotice = (path: string) => `You let this thread work in ${path}.`;

const refuse = (code: string, text: string) => new ActionError(code, text);

/** The ask in words, for an app that shows it as a question. */
export function askText(title: string, starts: boolean, paths: readonly string[]): string {
  const listed = paths.join(", ");
  const words = (title: string) =>
    paths.length > 1
      ? `In which folder may the thread “${title}” work? ${listed}`
      : `May the thread “${title}” ${starts ? "" : "also "}work in this folder? ${listed}`;
  const room = missionLimits.ask - Array.from(words("")).length;
  return cutString(words(cutString(title, Math.max(shortestTitle, room))), missionLimits.ask);
}

/**
 * Asks of the coordinator for a folder that the project does not have, for one thread. Only the
 * answer of the person to such an ask gives a thread that folder.
 */
export class FolderAsks {
  readonly #host: Host;
  readonly #store: FolderStore;

  constructor(host: Host) {
    this.#host = host;
    this.#store = new FolderStore(host.db);
  }

  /** The folders that only this thread may use, the one it was started in first. */
  ofThread(mission: string, part: string): (Folder & { isHome: boolean })[] {
    return this.#store
      .ofThread(mission, part)
      .flatMap(({ project, isHome }) => {
        const folder = this.#host.folder(project);
        return folder ? { ...folder, isHome } : [];
      })
      .sort((a, b) => Number(b.isHome) - Number(a.isHome));
  }

  /** The asks as the apps get them, those for a folder with what they are about. */
  shown(mission: string, asks: readonly MissionAsk[]): MissionAsk[] {
    const folders = this.#readable(mission, asks);
    if (!folders.size) return [...asks];
    const titles = this.#host.store.titles(mission);
    return asks.map((ask) => {
      const wanted = folders.get(ask.id);
      if (!wanted) return ask;
      const { text: _, ...folder } = wanted;
      const title = (ask.part !== null && titles.get(ask.part)) || folder.title;
      return { ...ask, folder: { ...folder, title } };
    });
  }

  /** For a thread that was dropped. */
  forget(mission: string, part: string): void {
    this.#store.forget(mission, part);
  }

  #readable(mission: string, asks: readonly MissionAsk[]): Map<string, WantedFolder> {
    if (!asks.some(({ kind }) => kind === "folder")) return new Map();
    const wanted = this.#store.wanted(mission);
    return new Map(
      asks.flatMap(({ id, kind, part }) => {
        const own = kind === "folder" ? wanted.get(id) : undefined;
        return own && own.starts === (part === null) ? [[id, own] as const] : [];
      }),
    );
  }

  /** What an answer means: a folder that is allowed, or else the words for the coordinator. */
  read(
    mission: string,
    ask: MissionAsk,
    { text, folder }: Answer,
  ): { allowed?: AllowedFolder; text?: string | undefined } {
    const wanted = this.#readable(mission, [ask]).get(ask.id);
    if (folder) {
      const { path, worktree } = folder;
      if (wanted && path === null) return { text: refusal };
      if (path === null || !wanted?.places.some((place) => place.path === path))
        throw new MethodError(errorCode.invalidParams, "This is not a folder that was asked for.");
      return { allowed: { wanted, path, worktree } };
    }
    const [only, ...others] = wanted?.places ?? [];
    if (wanted && only && !others.length && text === allowOnce)
      return { allowed: { wanted, path: only.path } };
    return { text };
  }

  /** Puts an ask for the first of these folders that the person allows. Nothing starts. */
  async propose(mission: string, proposed: ProposedFolder): Promise<string> {
    const { active, store, parts, ask } = this.#host;
    const { title, thread, text, paths, worktree = true } = proposed;
    active(mission);
    const part = thread === undefined ? undefined : this.#thread(parts(mission, [thread])[0]);
    const places = new Map<string, NamedFolder>();
    for (const path of paths) {
      const place = await this.#check(path);
      this.#refuseKnown(active(mission), part?.id, place.path);
      places.set(place.path, place);
    }
    const found = [...places.keys()];
    const wanted: WantedFolder = {
      title: part?.title ?? title!,
      starts: !part,
      places: [...places.values()].map(({ path, git }) => ({ path, git })),
      worktree: !part && worktree,
      text,
    };
    const asks = store.openAsks(mission);
    const open = this.#readable(mission, asks);
    const same = asks.find(({ id, part: about }) => {
      const other = open.get(id);
      return (
        other &&
        (part ? about === part.id : other.starts && other.title === title) &&
        other.places.length === found.length &&
        other.places.every(({ path }) => places.has(path))
      );
    });
    if (same) return same.id;
    return ask(
      mission,
      {
        kind: "folder",
        text: askText(wanted.title, wanted.starts, found),
        choices: found.length > 1 ? [refusal] : [allowOnce, refusal],
        blocks: true,
        part: part?.id ?? null,
        session: null,
        item: null,
      },
      (id) => this.#store.want(mission, id, wanted),
    );
  }

  #thread(part: StoredPart | undefined): StoredPart & { session: string } {
    if (!part) throw refuse(errorCode.notFound, "The project has no thread with that id");
    const { session } = part;
    if (session === null)
      throw refuse(
        errorCode.notAllowed,
        "This thread never started. Give a title in place of thread, for a new thread in that folder",
      );
    if (this.#host.sessions.isArchived(session))
      throw refuse(
        errorCode.sessionArchived,
        "This thread is archived. Give a title in place of thread, for a new thread in that folder",
      );
    return { ...part, session };
  }

  async #check(path: string): Promise<NamedFolder> {
    const folder = await this.#host.computer.check(path).catch((error: unknown) => {
      if (!(error instanceof MethodError)) throw error;
      throw refuse(
        error.code,
        `${error.message}. Ask the person for the full path of the right folder, and start nothing`,
      );
    });
    if (folder.holdsHome)
      throw refuse(
        errorCode.notAllowed,
        `${folder.path} holds everything of the person. Ask them which folder inside is meant`,
      );
    if (Array.from(folder.path).length > missionLimits.askFolder)
      throw refuse(
        errorCode.notAllowed,
        `The path of a folder may have at most ${missionLimits.askFolder} characters here. Ask the person to add this folder to the project`,
      );
    return folder;
  }

  #refuseKnown(mission: StoredMission, part: string | undefined, path: string): void {
    const holds = (folder: Folder) => isInside(path, folder.path);
    if (this.#host.folders(mission).some(holds))
      throw refuse(
        errorCode.notAllowed,
        `The project has the folder ${path} already, so no question is needed. Start the thread there, or go on in it`,
      );
    if (part !== undefined && this.ofThread(mission.id, part).some(holds))
      throw refuse(
        errorCode.notAllowed,
        `The person let this thread work in ${path} before, so no question is needed. Go on there with mission_follow_up`,
      );
  }

  /** Takes the yes of the person, all of it or nothing. The ask stays open when it is refused. */
  async allow(
    mission: string,
    ask: MissionAsk,
    allowed: AllowedFolder,
    coordinator: string,
  ): Promise<void> {
    const { db, store, suggestions, computer, active, clock } = this.#host;
    const { wanted, path } = allowed;
    active(mission);
    const { git } = await this.#checkAgain(path);
    active(mission);
    this.#checkOpen(mission, ask);
    const thread = wanted.starts ? undefined : this.#existing(mission, ask);
    if (!thread) suggestions.checkPlan(mission);
    requireDurableWrite(db);
    const folder = computer.add(path);
    const settle = (part: string) => {
      this.#checkOpen(mission, ask);
      store.removeAsk(mission, ask.id);
      const given = { project: folder.id, isHome: !thread };
      this.#store.give(mission, part, given, clock.now());
    };
    if (thread) return this.#widen(thread, folder, wanted, coordinator, settle);
    const worktree = git && (allowed.worktree ?? wanted.worktree);
    suggestions.startNew(
      mission,
      { title: wanted.title, task: wanted.text, start: { folder: folder.id, worktree } },
      settle,
    );
  }

  /** An ask about a thread that was resolved meanwhile waits no longer. */
  #checkOpen(mission: string, { id }: MissionAsk): void {
    if (!this.#host.store.openAsks(mission).some((ask) => ask.id === id))
      throw new MethodError(errorCode.notFound, "This is no longer open.");
  }

  async #checkAgain(path: string): Promise<NamedFolder> {
    const now = await this.#host.computer.check(path).catch((error: unknown) => {
      if (!(error instanceof MethodError)) throw error;
      throw new MethodError(error.code, `${error.message}, so no thread can work there now.`);
    });
    if (now.path !== path)
      throw new MethodError(
        errorCode.notFound,
        `${path} leads to another folder now, which nobody asked for.`,
      );
    return now;
  }

  #existing(mission: string, { part }: MissionAsk): StoredPart & { session: string } {
    const [found] = this.#host.parts(mission, part === null ? [] : [part]);
    if (found?.session == null || this.#host.sessions.isArchived(found.session))
      throw new MethodError(errorCode.notFound, "This thread is archived or no longer there.");
    return { ...found, session: found.session };
  }

  async #widen(
    { id, session }: StoredPart & { session: string },
    { path }: Folder,
    { text }: WantedFolder,
    coordinator: string,
    settle: (part: string) => void,
  ): Promise<void> {
    const { db, sessions, send, noteSent, say } = this.#host;
    const conversation = sessions.conversation();
    const message = `The person allows this thread to work in ${path} too.\n\n${text}`;
    const accepted = () => noteSent(coordinator, session);
    const from: SentBy = {
      [sender]: {
        session: coordinator,
        signal: new AbortController().signal,
        isPersonsWish: true,
        check: () => void conversation.checkMessage(coordinator, { session }, undefined, true),
        accepted,
      },
    };
    const keep = () => {
      requireDurableWrite(db);
      settle(id);
    };
    const [question, ...others] = conversation.openQuestions(session);
    if (question?.takesWords && !others.length) {
      const answers = [{ chosen: [], written: message }];
      const answer = { kind: "question" as const, answers };
      sessions.answer({ session, request: question.request, answer, ...from, mayAnswer: true });
      inTransaction(db, keep);
      accepted();
    } else
      await send({ session, delivery: "queue", text: message, ...from, [missionAnswer]: keep });
    say(session, allowedNotice(path));
  }
}
