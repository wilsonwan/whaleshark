import {
  errorCode,
  pullRequestBranchSchema,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import { untilAborted } from "./forge-run.ts";
import { privateDataPath } from "./files-call.ts";
import { compareBranch } from "./pull-request-comparison.ts";
import { proposalInput } from "./pull-request-input.ts";
import { plainProposal, readProposal } from "./pull-request-text.ts";
import { gitTimeLimitMs } from "./git.ts";
import { type ForgeRequest, UnsupportedRemote, type ForgeLocation, type Forges } from "./forge.ts";
import { configValue, remoteHead } from "./git-remote.ts";
import { readStatus } from "./git-status.ts";
import {
  checkBranch,
  checkCommit,
  checkNoOperation,
  refCommit,
  writeBusyMessage,
  type GitWriter,
  type GitWriteSlots,
} from "./git-write.ts";
import { writeResolver, type ToolWrite } from "./forge-write.ts";
import type { PullRequest } from "./forge.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";

interface Options {
  dataDir: string;
  sessions: Pick<Sessions, "pullRequestWriter" | "givenBase" | "pullRequest" | "link">;
  forges: Forges;
  writer: GitWriter;
  slots: GitWriteSlots;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
}

type ToolTarget = Pick<ParsedParams<"forge.createIssue">, "repository" | "login"> & {
  target: { session: string };
  tool: ToolWrite;
  clean: (pull: PullRequest) => PullRequest;
};
type Generate = ParsedParams<"pullRequests.generate">;
type Proposal = Result<"pullRequests.generate">;
type Reading = Result<"pullRequests.get">;
type Publish = ParsedParams<"pullRequests.publish">;
type Destination = Awaited<ReturnType<Forges["forTarget"]>>;
type Recovery = Pick<Destination, "forge" | "repository"> & { head: string };
const refreshIntervalMs = 15_000;
const priority = { turn: 0, client: 1, force: 2, push: 3, publish: 4 };
type Reason = keyof typeof priority;

type LinkFilter = { clean: ToolTarget["clean"]; scrub: ToolWrite["scrub"] };
interface Refresh {
  reason: Reason;
  result: Promise<Reading>;
  recovery?: Recovery;
  replaced?: boolean;
  filter?: LinkFilter;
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
  watchReading?: (id: string) => Pick<Reading, "watch" | "linkedRepository">;
  onRefresh?: (id: string) => void;
  async beforeWatch(id: string, signal: AbortSignal) {
    const current = this.#running.get(id);
    if (current)
      await untilAborted(
        (current.next ?? current).result.catch((error: unknown) => {
          if (!(error instanceof MethodError)) throw error;
        }),
        signal,
      );
    signal.throwIfAborted();
    this.watchRead(id);
  }
  watchRead(id: string) {
    this.#last.delete(id);
    this.#last.set(id, this.#options.clock.now());
  }
  #generating = new Map<string, { params: Generate; result: Promise<Proposal> }>();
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

  after(
    session: string,
    reason: "turn" | "push" | "publish" | "force",
    recovery?: Recovery,
    filter?: LinkFilter,
  ) {
    const { forges, fail } = this.#options;
    if (forges.stopped) return;
    void this.#schedule(session, reason, recovery, filter).catch((error: unknown) => {
      if (!(error instanceof MethodError) && !forges.stopped) fail(error);
    });
  }

  #schedule(session: string, reason: Reason, recovery?: Recovery, filter?: LinkFilter) {
    const current = this.#running.get(session);
    if (current?.next) {
      if (priority[reason] > priority[current.next.reason]) current.next.reason = reason;
      if (reason === "publish" || filter) {
        current.next.recovery = recovery;
        current.next.filter = filter;
      }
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
      recovery,
      filter,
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

  async linkFromTool(params: ToolTarget, pull: PullRequest, linkedBy: "tool" | "branch" = "tool") {
    const { forge, repo, request } = await writeResolver(this.#options.forges)(params);
    const { session } = params.target;
    const now = this.#options.clock.now();
    const pullRequest = { ...params.clean(pull), linkedBy, checkedAt: now };
    request.signal.throwIfAborted();
    this.#options.sessions.link(session, {
      forge: forge.id,
      repository: repo,
      linkedAt: now,
      pullRequest,
    });
    const running = this.#running.get(session);
    if (running) running.replaced = true;
    if (!request.signal.aborted)
      this.after(session, "force", undefined, { clean: params.clean, scrub: params.tool.scrub });
    return pullRequest;
  }

  async createFromTool(
    params: ToolTarget,
    input: { title: string; body: string; base?: string; draft: boolean },
  ) {
    const {
      forge,
      repo,
      location,
      remote,
      branch: head,
      request,
    } = await writeResolver(this.#options.forges)(params);
    if (!head) throw new MethodError(errorCode.noBranch, "HEAD is not on a branch.");
    const base =
      input.base ??
      (await this.#suggest(params.target.session, location, remote)) ??
      (await forge.defaultBranch(repo, request));
    request.signal.throwIfAborted();
    if (
      !pullRequestBranchSchema.safeParse(head).success ||
      !pullRequestBranchSchema.safeParse(base).success
    )
      throw new MethodError(errorCode.invalidParams, "Invalid branch.");
    params.tool.checkSecrets(head, base);
    if (head === base) throw new MethodError(errorCode.sameBranch, "The branch is the base.");
    const match = await forge.findPullRequest(repo, head, request);
    request.signal.throwIfAborted();
    const { existing, ...pull } =
      match && (match.state === "open" || match.state === "draft")
        ? { ...match, existing: true }
        : await forge.createPullRequest(repo, { ...input, head, base }, request);
    if (!existing) params.tool.outcome.status = "accepted";
    request.signal.throwIfAborted();
    if (pull.head !== head) throw new MethodError(errorCode.forgeConflict, "The head changed.");
    const linked = await this.linkFromTool(params, pull, "branch");
    return { number: linked.number, url: linked.url, created: !existing };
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
      ...this.watchReading?.(session),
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
      this.onRefresh?.(session);
      const read = forges.request(location.folders);
      read.scrub = refresh.filter?.scrub;
      let link: Parameters<Sessions["link"]>[1];
      if (stored && useNumber && !refresh.recovery) {
        const { forge, repository, linkedAt, pullRequest } = stored;
        const fresh = await forges
          .provider(forge)
          .readPullRequest(repository, pullRequest.number, read);
        if (refresh.filter && fresh.number !== pullRequest.number)
          throw new MethodError(errorCode.notFound, "Missing pull request.");
        link = {
          forge,
          repository,
          linkedAt,
          pullRequest: { ...fresh, linkedBy: pullRequest.linkedBy, checkedAt: clock.now() },
        };
      } else {
        const lookup = refresh.recovery ?? (target && branch ? { ...target, head: branch } : null);
        if (!lookup) return result;
        const { forge, repository, head } = lookup;
        const found = await forge.findPullRequest(repository, head, read);
        if (!found || (refresh.recovery && (found.state === "closed" || found.state === "merged")))
          return {
            ...result,
            ...this.watchReading?.(session),
            pullRequest: sessions.pullRequest(session)?.pullRequest ?? null,
          };
        if (!refresh.recovery) {
          const current = await forges.locate({ session }, forges.request());
          if ((await forges.branch(current)) !== head) return this.#read(session);
        }
        const now = clock.now();
        link = {
          forge: forge.id,
          repository,
          linkedAt: now,
          pullRequest: { ...found, linkedBy: "branch", checkedAt: now },
        };
      }
      if (refresh.replaced)
        return {
          ...result,
          ...this.watchReading?.(session),
          pullRequest: sessions.pullRequest(session)?.pullRequest ?? null,
        };
      if (refresh.filter) {
        const { linkedBy, checkedAt } = link.pullRequest;
        link.pullRequest = { ...refresh.filter.clean(link.pullRequest), linkedBy, checkedAt };
      }
      sessions.link(session, link);
      return { ...result, ...this.watchReading?.(session), pullRequest: link.pullRequest };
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

  async generate(params: Generate): Promise<Proposal> {
    const { forges, clock, log } = this.#options;
    const request = forges.request();
    const { session } = params;
    let outcome: string = errorCode.internal;
    let cut = false;
    try {
      let current = this.#generating.get(session);
      if (
        current &&
        (current.params.base !== params.base ||
          current.params.includeChanges !== params.includeChanges)
      )
        throw new MethodError(
          errorCode.generationBusy,
          "A title and description are already being written for this session.",
        );
      if (!current) {
        const result = this.#generate(params, request).finally(() =>
          this.#generating.delete(session),
        );
        current = { params, result };
        this.#generating.set(session, current);
      }
      const proposal = await current.result;
      cut = proposal.cut;
      outcome = proposal.generated ? "generated" : "plain";
      return proposal;
    } catch (error) {
      if (!(error instanceof MethodError))
        throw new MethodError(errorCode.internal, "The server could not prepare a pull request.");
      outcome = error.code;
      throw failure(error);
    } finally {
      log(
        `pullRequests.generate ended with ${outcome} cut=${cut} after ${clock.now() - request.startedAt} ms`,
      );
    }
  }

  async #generate(params: Generate, request: ForgeRequest): Promise<Proposal> {
    const { sessions, clock } = this.#options;
    const writer = sessions.pullRequestWriter(params.session);
    const deadline = request.startedAt + gitTimeLimitMs;
    const timeout = new MethodError(
      errorCode.timedOut,
      "The comparison took longer than 30 seconds.",
    );
    let timer: unknown;
    const expired = new Promise<never>((_, reject) => {
      timer = clock.setTimeout(() => reject(timeout), Math.max(0, deadline - clock.now()));
    });
    const { input, base, branch } = await Promise.race([
      this.#gather(params, request, writer),
      expired,
    ]).finally(() => clock.clearTimeout(timer));
    if (clock.now() >= deadline) throw timeout;
    const answer = input.empty ? undefined : await writer.write(input.text, request.startedAt);
    const proposal = answer && readProposal(answer, writer.scrub);
    return {
      base,
      cut: input.cut,
      generated: !!proposal,
      ...(proposal || plainProposal(input.subjects, writer.title, branch, writer.scrub)),
    };
  }

  async #gather(
    params: Generate,
    request: ForgeRequest,
    writer: ReturnType<Sessions["pullRequestWriter"]>,
  ) {
    const { forges, dataDir } = this.#options;
    const { session, includeChanges } = params;
    const location = await forges.locate({ session }, request);
    const branch = await forges.branch(location);
    if (!branch) throw new MethodError(errorCode.noBranch, "HEAD is not on a branch.");
    const target = await forges
      .forTarget({ ...location, branch }, request)
      .catch((error: unknown) => {
        if (error instanceof UnsupportedRemote) return error;
        throw error;
      });
    const { remote } = target;
    let base = params.base ?? (await this.#suggest(session, location, remote));
    if (!base) {
      if (target instanceof UnsupportedRemote) throw target;
      base = await target.forge.defaultBranch(target.repository, {
        ...request,
        folders: location.folders,
      });
    }
    if (!pullRequestBranchSchema.safeParse(base).success)
      throw new MethodError(errorCode.invalidParams, "Use a branch name in this repository.");
    const dataPath = privateDataPath(location.repository.root, dataDir, writer.worktree);
    const comparison = await compareBranch(location, remote, base, includeChanges, dataPath);
    const input = await proposalInput(writer.request, branch, base, comparison, writer.scrub);
    return { base, branch, input };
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
    let recovery: Recovery | undefined;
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
        const verify = async () => {
          const check = step();
          const current = await forges.locate({ session }, check);
          const destination = await forges.forTarget({ ...current, branch: head }, check);
          if (
            current.repository.gitDir !== location.repository.gitDir ||
            destination.remote !== remote ||
            destination.forge !== forge ||
            destination.repository.host !== repository.host ||
            destination.repository.owner !== repository.owner ||
            destination.repository.name !== repository.name ||
            (id
              ? (await refCommit(current, `refs/heads/${head}`)) !== id
              : (await forges.branch(current)) !== head)
          )
            throw new MethodError(errorCode.gitFailed, "The checkout or push destination changed.");
        };
        const result = await writer.publish(location, {
          verify,
          signal: request.signal,
          branch: head,
          remote,
          upstream: before.upstream !== null,
          commit,
          committed: (value) => {
            id = value;
          },
        });
        pushed = true;
        forge.cache.invalidate(repository);
        await verify();
        return { forge, repository, head, base, result };
      });
      const { forge, repository, head, base } = git;
      const match = await forge.findPullRequest(repository, head, step());
      const reuse = match && (match.state === "open" || match.state === "draft");
      if (!reuse) recovery = { forge, repository, head };
      const { existing, ...pull } = reuse
        ? { ...match, existing: true }
        : await forge.createPullRequest(repository, { head, base, title, body, draft }, step());
      recovery = undefined;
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
      if (id || pushed) this.after(session, "publish", recovery);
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
