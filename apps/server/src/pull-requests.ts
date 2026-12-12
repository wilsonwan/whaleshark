import {
  errorCode,
  pullRequestBranchSchema,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import { UnsupportedRemote, type ForgeLocation, type Forges } from "./forge.ts";
import { configValue, remoteHead } from "./git-remote.ts";
import { readStatus } from "./git-status.ts";
import {
  checkBranch,
  checkCommit,
  checkNoOperation,
  writeBusyMessage,
  type GitWriter,
  type GitWriteSlots,
} from "./git-write.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";

interface Options {
  sessions: Pick<Sessions, "givenBase" | "pullRequest" | "link">;
  forges: Forges;
  writer: GitWriter;
  slots: GitWriteSlots;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
}

type Reading = Result<"pullRequests.get">;
type Publish = ParsedParams<"pullRequests.publish">;
type Destination = Awaited<ReturnType<Forges["forTarget"]>>;
const refreshIntervalMs = 15_000;
const priority = { turn: 0, client: 1, force: 2, push: 3, publish: 4 };
type Reason = keyof typeof priority;

interface Refresh {
  reason: Reason;
  result: Promise<Reading>;
  replaced?: boolean;
  next?: Refresh;
}

const messages: Record<string, string> = {
  [errorCode.worktreeMissing]: "The session's worktree is missing.",
  [errorCode.gitFailed]: "Git could not complete this action.",
  [errorCode.hookFailed]: "A Git hook stopped the action.",
  [errorCode.authenticationFailed]: "Git could not authenticate with the remote.",
  [errorCode.rejected]: "The remote refused the push.",
  [errorCode.forgeFailed]: "The forge could not complete this action.",
};

function failure(error: unknown, prefix = ""): MethodError {
  if (!(error instanceof MethodError)) throw error;
  return new MethodError(error.code, prefix + (messages[error.code] ?? error.message));
}

export class PullRequests {
  #options: Options;
  #publishing = new Set<string>();
  #running = new Map<string, Refresh>();
  #last = new Map<string, number>();

  constructor(options: Options) {
    this.#options = options;
  }

  async get({ session }: ParsedParams<"pullRequests.get">) {
    try {
      return await this.#read(session);
    } catch (error) {
      throw failure(error);
    }
  }

  refresh({ session, force }: ParsedParams<"pullRequests.refresh">) {
    return this.#schedule(session, force ? "force" : "client");
  }

  after(session: string, reason: "turn" | "push" | "publish") {
    const { forges, fail } = this.#options;
    if (forges.stopped) return;
    void this.#schedule(session, reason).catch((error: unknown) => {
      if (!(error instanceof MethodError) && !forges.stopped) fail(error);
    });
  }

  #schedule(session: string, reason: Reason) {
    const current = this.#running.get(session);
    if (current?.next) {
      if (priority[reason] > priority[current.next.reason]) current.next.reason = reason;
      return current.next.result;
    }
    const run = async () => {
      this.#running.set(session, refresh);
      try {
        return await this.#logged(session, "refresh", refresh.reason, () =>
          this.#read(session, refresh),
        );
      } finally {
        if (!refresh.next) this.#running.delete(session);
      }
    };
    const refresh: Refresh = {
      reason,
      result: current ? current.result.then(run, run) : Promise.resolve().then(run),
    };
    if (current) current.next = refresh;
    else this.#running.set(session, refresh);
    return refresh.result;
  }

  async #suggest(session: string, location: ForgeLocation, remote: string) {
    const given = this.#options.sessions.givenBase(session);
    if (given?.kind === "remote" && given.remote === remote) return given.branch;
    const branch = await remoteHead(location.run, location.repository.root, remote);
    return pullRequestBranchSchema.safeParse(branch).success ? branch : null;
  }

  async #read(session: string, refresh?: Refresh): Promise<Reading> {
    const { sessions, forges, clock } = this.#options;
    const request = forges.request();
    request.signal.throwIfAborted();
    const location = await forges.locate({ session }, request);
    const { branch, upstream } = (
      await readStatus(location.run, location.folder, location.repository)
    ).repository;
    let target: Destination | undefined;
    let remote: string | undefined;
    try {
      target = await forges.forTarget({ ...location, branch }, request);
      remote = target.remote;
    } catch (error) {
      if (error instanceof UnsupportedRemote) remote = error.remote;
      else if (!(error instanceof MethodError) || error.code !== errorCode.noRemote) throw error;
    }
    const suggestedBase = remote ? await this.#suggest(session, location, remote) : null;
    const repository = target
      ? { forge: target.forge.id, owner: target.repository.owner, name: target.repository.name }
      : null;
    const stored = sessions.pullRequest(session);
    const pull = stored?.pullRequest;
    const result = {
      branch,
      upstream: upstream !== null,
      repository,
      suggestedBase,
      pullRequest: pull ?? null,
    };
    if (!refresh) return result;
    const last = this.#last.get(session);
    if (
      priority[refresh.reason] <= priority.client &&
      last !== undefined &&
      request.startedAt - last < refreshIntervalMs
    )
      return result;

    const useNumber =
      pull &&
      (pull.state === "open" || pull.state === "draft" || branch === null || pull.head === branch);
    if (!stored && refresh.reason === "turn") {
      if (!branch || !target) return result;
      if (!upstream) return result;
      const remote = await configValue(location, `branch.${branch}.remote`);
      if (!remote || remote === ".") return result;
      if (remote !== target.remote) await forges.forRemote(location, remote);
    }

    try {
      const read = forges.request(location.folders);
      let link;
      if (stored && useNumber) {
        const { forge, repository, linkedAt, pullRequest } = stored;
        const found = await forges
          .provider(forge)
          .readPullRequest(repository, pullRequest.number, read);
        link = {
          forge,
          repository,
          linkedAt,
          pullRequest: { ...found, linkedBy: pullRequest.linkedBy, checkedAt: clock.now() },
        };
      } else {
        if (!target || !branch) return result;
        const found = await target.forge.findPullRequest(target.repository, branch, read);
        if (!found) return result;
        const now = clock.now();
        link = {
          forge: target.forge.id,
          repository: target.repository,
          linkedAt: now,
          pullRequest: { ...found, linkedBy: "branch", checkedAt: now },
        };
      }
      if (refresh.replaced)
        return { ...result, pullRequest: sessions.pullRequest(session)?.pullRequest ?? null };
      sessions.link(session, link);
      return { ...result, pullRequest: link.pullRequest };
    } finally {
      const now = clock.now();
      for (const [id, end] of this.#last) {
        if (now - end < refreshIntervalMs) break;
        this.#last.delete(id);
      }
      this.#last.delete(session);
      this.#last.set(session, now);
    }
  }

  publish(params: Publish) {
    const { session } = params;
    return this.#logged(session, "publish", "client", async () => {
      if (this.#publishing.has(session)) throw new MethodError(errorCode.gitBusy, writeBusyMessage);
      this.#publishing.add(session);
      try {
        return await this.#publish(params);
      } finally {
        this.#publishing.delete(session);
      }
    });
  }

  async #publish(params: Publish): Promise<Result<"pullRequests.publish">> {
    const { session, commit, title, body, draft } = params;
    const { writer, slots, forges, sessions, clock } = this.#options;
    const request = forges.request();
    let id: string | undefined;
    let pushed = false;
    try {
      const location = await forges.locate({ session }, request);
      const step = () => forges.request(location.folders);
      const git = await slots.hold(location.repository.gitDir, async () => {
        const before = (await readStatus(location.run, location.folder, location.repository))
          .repository;
        const head = checkBranch(before);
        checkNoOperation(before);
        if (commit) checkCommit(before, commit.all);
        const { forge, repository, remote } = await forges.forTarget(
          { ...location, branch: head },
          request,
        );
        const suggestion = params.base ?? (await this.#suggest(session, location, remote));
        const account = await forge.account(step(), true);
        if (account.state !== "signed-in")
          throw new MethodError(
            account.state === "unavailable" ? errorCode.forgeUnavailable : errorCode.forgeSignedOut,
            account.message,
          );
        const base = suggestion ?? (await forge.defaultBranch(repository, step()));
        if (
          !pullRequestBranchSchema.safeParse(head).success ||
          !pullRequestBranchSchema.safeParse(base).success
        )
          throw new MethodError(errorCode.invalidParams, "Use a branch name in this repository.");
        if (head === base)
          throw new MethodError(
            errorCode.sameBranch,
            "This branch is the base branch. Move the work to a branch of its own before you publish.",
          );
        const result = await writer.publish(location, {
          signal: request.signal,
          branch: head,
          remote,
          upstream: before.upstream !== null,
          commit,
          committed: (value) => {
            id = value;
          },
        });
        return { forge, repository, head, base, result };
      });
      pushed = true;
      const { forge, repository, head, base } = git;
      const match = await forge.findPullRequest(repository, head, step());
      const { existing, ...pull } =
        match && (match.state === "open" || match.state === "draft")
          ? { ...match, existing: true }
          : await forge.createPullRequest(repository, { head, base, title, body, draft }, step());
      const checkedAt = clock.now();
      const pullRequest = { ...pull, linkedBy: "published", checkedAt };
      sessions.link(session, { forge: forge.id, repository, linkedAt: checkedAt, pullRequest });
      const running = this.#running.get(session);
      if (running) running.replaced = true;
      return { created: !existing, ...(id ? { commit: id } : {}), pushed: git.result, pullRequest };
    } catch (error) {
      const prefix = id
        ? `Committed ${id.slice(0, 7)}${pushed ? " and pushed it" : ""}. `
        : pushed
          ? "Pushed. "
          : "";
      throw failure(error, prefix);
    } finally {
      if (id || pushed) this.after(session, "publish");
    }
  }

  async #logged<T>(
    session: string,
    action: "refresh" | "publish",
    reason: Reason,
    work: () => Promise<T>,
  ): Promise<T> {
    const { clock, log } = this.#options;
    const start = clock.now();
    let outcome = "ok";
    try {
      return await work();
    } catch (error) {
      outcome = error instanceof MethodError ? error.code : errorCode.internal;
      throw action === "refresh" ? failure(error) : error;
    } finally {
      log(
        `pullRequests.${action} on session ${quote(session, 200)} (${reason}) ended with ${outcome} after ${clock.now() - start} ms`,
      );
    }
  }
}
