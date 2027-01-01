import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";
import {
  hostPathKey,
  isInsideHostFolder,
  maxNoticeLength,
  type FolderCommand,
  type Result,
} from "@whaleshark/protocol";
import { visibleLine } from "./hub/notice.ts";
import { MethodError } from "./method-error.ts";
import type { ChangeNotice } from "./notifications/changes.ts";
import type { SessionStore, StoredWorktree } from "./session-store.ts";
import { closeSetupTerminal, type Terminals } from "./terminals/terminals.ts";
import { linkedRecord } from "./worktree-presence.ts";

interface Options {
  store: SessionStore;
  terminals: Pick<Terminals, "create" | "close" | "setupShell" | "watch" | "list" | "text">;
  approved: (project: string) => FolderCommand | undefined;
  notice: (session: string, text: string) => void;
  notify: (notice: ChangeNotice) => void;
  log: (line: string) => void;
}

type Output = Result<"terminals.read">;
type Scrub = (text: string) => string;

interface Attempt {
  tree: StoredWorktree;
  session: string;
  group: string;
  command: FolderCommand;
  permitted: () => boolean;
  scrub: Scrub;
  controller: AbortController;
  running?: Promise<void>;
  cancelled?: boolean;
}

export function cleanupFailure(name: string, reason: string, scrub: Scrub, output?: Output) {
  const end = /[.!?]$/u.test(reason) ? "" : ".";
  const heading =
    visibleLine(
      scrub(stripVTControlCharacters(`Worktree cleanup “${name}” ${reason}${end}`)),
      1000,
    ) ?? "Worktree cleanup failed.";
  const clean = stripVTControlCharacters(output?.lines.join("\n") ?? "").replace(
    /(?![\n\t])\p{Cc}/gu,
    "",
  );
  const lines = scrub(clean)
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean);
  if (!lines.length) return heading + "\nOutput unavailable.";
  const tail = lines.slice(-10).join("\n");
  const full = heading + "\n" + tail;
  if (!output?.cut && lines.length <= 10 && full.length <= maxNoticeLength) return full;
  const prefix = heading + "\nOutput shortened.\n";
  return prefix + tail.slice(prefix.length - maxNoticeLength).replace(/^[\uDC00-\uDFFF]/u, "");
}

class CleanupRefused extends Error {}

export class WorktreeArchiveCommands {
  readonly #options: Options;
  readonly #attempts = new Map<string, Attempt>();
  readonly #closing = new Map<string, Promise<boolean>>();
  #tail = Promise.resolve();
  #stopped = false;

  constructor(options: Options) {
    this.#options = options;
  }

  held(id: string) {
    return this.#attempts.has(id);
  }

  inProject(project: string) {
    return [...this.#attempts.values()].some((attempt) => attempt.tree.project === project);
  }

  cancel(id: string) {
    const attempt = this.#attempts.get(id);
    if (!attempt) return;
    attempt.cancelled = true;
    attempt.controller.abort();
    if (!attempt.running) this.#attempts.delete(id);
    return attempt.running;
  }

  async stop() {
    this.#stopped = true;
    for (const attempt of this.#attempts.values()) attempt.controller.abort();
    await this.#tail;
  }

  #archived(tree: StoredWorktree) {
    const { store } = this.#options;
    if (!tree.session || store.session(tree.session)?.worktree?.id !== tree.id) return false;
    for (const user of store.worktreeUsers(tree.session)) {
      if (store.session(user)?.archivedAt == null) return false;
    }
    return true;
  }

  async archive(
    id: string,
    session: string,
    group: string,
    permitted: () => boolean,
    scrub: Scrub,
    close: (waitForExit: boolean) => Promise<void>,
  ) {
    const { store, approved } = this.#options;
    const tree = store.worktree(id);
    const command = tree && approved(tree.project);
    if (!tree || tree.state !== "ready" || !command || this.#stopped) return close(false);
    const previous = this.#closing.get(id);
    const shutdown = Promise.allSettled([previous, close(true)]).then((results) =>
      results.every((result) => result.status === "fulfilled" && result.value !== false),
    );
    this.#closing.set(id, shutdown);
    if (!this.held(id) && permitted() && this.#archived(tree)) {
      const attempt: Attempt = {
        tree,
        session,
        group,
        permitted,
        scrub,
        command: { name: command.name, line: command.line },
        controller: new AbortController(),
      };
      this.#attempts.set(id, attempt);
      this.#tail = this.#tail.then(async () => {
        const stopped = await shutdown;
        if (attempt.cancelled) return;
        attempt.running = this.#run(attempt, stopped)
          .catch((error: unknown) =>
            this.#options.log(`Could not report cleanup for ${id}: ${String(error)}`),
          )
          .finally(() => {
            if (this.#attempts.get(id) === attempt) this.#attempts.delete(id);
          });
        await attempt.running;
      });
    }
    await shutdown;
    if (this.#closing.get(id) === shutdown) this.#closing.delete(id);
  }

  async #check({ tree, command, session, group, permitted }: Attempt) {
    const { store, approved, terminals } = this.#options;
    if (
      !isInsideHostFolder(tree.sessionFolder, tree.folder) ||
      !(await linkedRecord(tree)) ||
      hostPathKey(await realpath(tree.sessionFolder)) !== hostPathKey(tree.sessionFolder) ||
      !(await stat(tree.sessionFolder)).isDirectory()
    )
      throw new CleanupRefused("the original worktree folder is unavailable");
    const current = store.worktree(tree.id);
    const saved = approved(tree.project);
    if (
      current?.state !== "ready" ||
      current.session !== tree.session ||
      current.project !== tree.project ||
      current.repository !== tree.repository ||
      current.folder !== tree.folder ||
      current.sessionFolder !== tree.sessionFolder ||
      store.session(session)?.archiveGroup !== group ||
      !this.#archived(tree)
    )
      throw new CleanupRefused("the worktree or its sessions changed");
    if (!permitted() || saved?.name !== command.name || saved.line !== command.line)
      throw new CleanupRefused("the command is no longer approved");
    for (const session of store.worktreeUsers(tree.session!)) {
      if (terminals.list({ session }).some((terminal) => terminal.state !== "exited"))
        throw new CleanupRefused("other commands may still be running");
    }
  }

  async #run(attempt: Attempt, stopped: boolean) {
    const { terminals, store, notice, notify } = this.#options;
    const {
      session,
      command,
      tree,
      controller: { signal },
      scrub,
    } = attempt;
    let reason = stopped
      ? "could not start. The terminal could not be opened"
      : "could not start because other commands may still be running";
    let output: Output | undefined;
    let id: string | undefined;
    try {
      signal.throwIfAborted();
      if (stopped) {
        const terminal = await terminals.create(
          { session },
          { cols: 100, rows: 28 },
          "user",
          signal,
          undefined,
          command,
          { folder: tree.sessionFolder, beforeCleanup: () => this.#check(attempt) },
        );
        id = terminal.id;
        reason = "was interrupted";
        const current = () => terminals.list({ session }).find((item) => item.id === terminal.id);
        await new Promise<void>((resolve) => {
          const check = () => {
            if (!signal.aborted && current()?.state === "running") return;
            unwatch();
            signal.removeEventListener("abort", check);
            resolve();
          };
          const unwatch = terminals.watch(check);
          signal.addEventListener("abort", check);
          check();
        });
        const exit = current()?.exit;
        if (exit?.code === 0 && !exit.signal) reason = "";
        else {
          if (exit)
            reason = exit.signal
              ? `stopped on signal ${exit.signal}`
              : `exited with code ${exit.code}`;
          output = await terminals.text({ session }, id);
        }
      }
    } catch (error) {
      if (signal.aborted) reason = "was interrupted";
      else if (error instanceof CleanupRefused) reason = "could not start because " + error.message;
      else if (!id && error instanceof MethodError) reason = "could not start. " + error.message;
      else this.#options.log(`Cleanup for ${tree.id}: ${String(error)}`);
    } finally {
      if (id) {
        try {
          await closeSetupTerminal(terminals, id);
        } catch (error) {
          this.#options.log(`Could not close cleanup terminal ${id}: ${String(error)}`);
          reason ||= "could not stop all its processes";
        }
      }
    }
    const record = store.session(session);
    if (attempt.cancelled || !reason || record?.archiveGroup !== attempt.group) return;
    const title = visibleLine(scrub(record.title), 90) ?? session;
    notice(session, cleanupFailure(command.name, reason, scrub, output));
    notify({
      change: randomUUID(),
      cause: "worktree-cleanup-failed",
      title: "Worktree cleanup failed",
      text: `Open “${title}” in Archived.`,
    });
  }
}
