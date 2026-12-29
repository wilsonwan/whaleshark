import {
  checkLink,
  runResult,
  runStatus,
  validRunId,
  runOrJobId,
} from "./forge-github-runs-map.ts";
import { nullable, time } from "./forge-github-map.ts";
import { listRuns, readRun, runBranch } from "./forge-github-runs.ts";
import { GitHubItems, gitHubItem } from "./forge-github-items.ts";
import { ForgeCache } from "./forge-cache.ts";
import { changedFiles, filesEndpoint, findDiff } from "./forge-github-files.ts";
import type { creationProgress } from "./github-creation.ts";
import { GitHubRepositories, repositoryOwners } from "./forge-github-repositories.ts";
import { GitHubPullWrites } from "./forge-github-pull-writes.ts";
import {
  address,
  pathOf,
  validName,
  validOwner,
  loginSchema,
  pullRequest,
  record,
  text,
  unreadable,
} from "./forge-github-fields.ts";
import { errorCode, isBranchName, type ParsedParams } from "@whaleshark/protocol";
import type {
  Account,
  Check,
  Checks,
  Forge,
  ForgeItem,
  ForgeRepository,
  ForgeRequest,
  LogSink,
  NewPullRequest,
  PullRequest,
} from "./forge.ts";
import {
  ExistingPullRequest,
  GhRunner,
  grantScope,
  GitHubSignInRefused,
  MinuteCache,
  redact,
  type GhOptions,
} from "./forge-run.ts";
import { MethodError } from "./method-error.ts";

const remotePattern =
  /^(?:https:\/\/(?:[^\s@/?#\\]+@)?github\.com\/|ssh:\/\/git@(?:github\.com|ssh\.github\.com:443)\/|git@github\.com:)([^/]+)\/([a-zA-Z0-9._-]+)\/?$/;

function checkRun(value: unknown, path: string, scrub?: ForgeRequest["scrub"]): Check {
  const { name, status, conclusion, html_url, app, details_url, started_at, completed_at } =
    record(value);
  if (typeof status !== "string" || (status === "completed" && typeof conclusion !== "string"))
    throw unreadable();
  const state =
    status !== "completed"
      ? "pending"
      : conclusion === "success"
        ? "passed"
        : conclusion === "skipped" || conclusion === "neutral"
          ? "skipped"
          : "failed";
  return {
    name: text(name, 200, false, scrub),
    url: address(html_url),
    state,
    result: status === "completed" ? runResult(conclusion) : null,
    startedAt: nullable(started_at, time),
    completedAt: status === "completed" ? nullable(completed_at, time) : null,
    ...checkLink(
      path,
      app,
      html_url,
      details_url,
      status === "completed" && conclusion === "action_required",
    ),
  };
}

function commitStatus(value: unknown, scrub?: ForgeRequest["scrub"]): Check {
  const { state, context, target_url, updated_at } = record(value);
  if (state !== "success" && state !== "pending" && state !== "error" && state !== "failure")
    throw unreadable();
  return {
    name: text(context, 200, false, scrub),
    url: address(target_url),
    state: state === "success" ? "passed" : state === "pending" ? "pending" : "failed",
    result: state === "success" ? "passed" : state === "pending" ? null : "failed",
    startedAt: null,
    completedAt: state === "pending" ? null : nullable(updated_at, time),
  };
}

function checkPage(
  json: unknown,
  runs: boolean,
  page: number,
  path: string,
  scrub?: ForgeRequest["scrub"],
) {
  const data = record(json);
  const items = runs ? data.check_runs : data.statuses;
  const count = data.total_count;
  if (
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    !Array.isArray(items) ||
    items.length > 100
  )
    throw unreadable();
  return {
    checks: items.map((item) => (runs ? checkRun(item, path, scrub) : commitStatus(item, scrub))),
    more: items.length === 100 && count > page * 100,
  };
}

function account(json: unknown): Account {
  const login = loginSchema.safeParse(record(json).login);
  if (!login.success) {
    throw new MethodError(errorCode.forgeFailed, "GitHub gave a login the server cannot read.");
  }
  return { state: "signed-in", login: login.data };
}

function checkBranch(branch: string) {
  if (!isBranchName(branch) || Buffer.byteLength(branch) > 255) {
    throw new MethodError(errorCode.invalidParams, "Use a branch name in this repository.");
  }
}

export class GitHub extends GitHubPullWrites implements Forge {
  readonly cache: ForgeCache;
  readonly id = "github";
  protected readonly dropAgentCredit: () => boolean;

  #clock: GhOptions["clock"];
  #account = new MinuteCache<Account>();
  #items: GitHubItems;
  #repositories: GitHubRepositories;

  constructor(options: GhOptions) {
    super(
      new GhRunner({
        ...options,
        onRateLimit: (reason) => this.cache.rateLimited(reason),
        onSignedOut: (reason) => {
          this.#account.clear();
          this.#repositories.clear();
          this.cache.signedInAs(undefined, reason);
        },
      }),
    );
    this.cache = new ForgeCache(options.clock, () => this.runner.checkLimit());
    this.#clock = options.clock;
    this.dropAgentCredit = options.dropAgentCredit ?? (() => false);
    this.#repositories = new GitHubRepositories(this.runner, options.clock);
    this.#items = new GitHubItems(this.runner, options.clock, (...args) =>
      this.fullChecks(...args),
    );
  }

  itemOf(url: string) {
    return gitHubItem(url);
  }

  readItems(items: readonly ForgeItem[], request: ForgeRequest) {
    return this.#items.read(items, request);
  }

  repositoryOf(remoteUrl: string): ForgeRepository | null {
    if (/\p{Cc}/u.test(remoteUrl)) return null;
    const match = remotePattern.exec(remoteUrl);
    if (!match) return null;
    const owner = match[1]!;
    const name = match[2]!.replace(/\.git$/, "");
    if (!validOwner(owner) || !validName(name)) return null;
    return { host: "github.com", owner, name };
  }

  readRepository(params: ParsedParams<"forge.repository">, request: ForgeRequest) {
    return this.#repositories.read(params, request);
  }

  repositoryOwners(request: ForgeRequest) {
    return repositoryOwners(this.runner, request).catch(async (error: unknown) => {
      if (error instanceof MethodError && error.code === errorCode.forgeNoPermission)
        throw new MethodError(
          error.code,
          grantScope((await this.program(request)).env, "read:org"),
        );
      throw error;
    });
  }

  async createRepository(
    params: ParsedParams<"git.putOnGitHub">,
    request: ForgeRequest,
    receipt: ReturnType<typeof creationProgress>,
  ) {
    const { owner, name, private: hidden } = params;
    const repo = `repos/${owner}/${name}`;
    const check = (json: unknown) => {
      const result = record(json);
      if (
        record(result.owner).login !== owner ||
        result.name !== name ||
        result.private !== hidden ||
        typeof result.node_id !== "string" ||
        !result.node_id
      )
        throw unreadable();
      return { id: result.node_id, description: result.description };
    };
    let found;
    if (receipt.pending) {
      try {
        found = await this.runner.api(request, "readRepository", repo, check);
      } catch (error) {
        if (receipt.id || !(error instanceof MethodError) || error.code !== errorCode.notFound)
          throw error;
      }
      if (found && (receipt.id ? found.id !== receipt.id : found.description !== receipt.marker)) {
        if (!receipt.id) receipt.clear();
        throw new MethodError(
          errorCode.gitFailed,
          "A different repository has this name. Nothing was pushed.",
        );
      }
    }
    if (!found) {
      const { owners } = await this.repositoryOwners(request);
      const personal = owners[0]?.login === owner;
      if (!owners.some((item) => item.login === owner))
        throw new MethodError(
          errorCode.forgeNoPermission,
          "Choose your account or an organisation where you can create repositories.",
        );
      const endpoint = personal ? "user/repos" : `orgs/${owner}/repos`;
      let sent = false;
      try {
        found = await this.runner.api(
          request,
          "createRepository",
          endpoint,
          check,
          { name, private: hidden, description: receipt.marker },
          {
            method: "POST",
            status: 201,
            beforeSpawn: () => receipt.save(""),
            invalidate: () => {
              sent = true;
              this.#repositories.clear();
            },
          },
        );
      } catch (error) {
        if (!sent) receipt.clear();
        if (error instanceof MethodError && error.code === errorCode.forgeNoPermission) {
          const scope = hidden ? "repo" : "public_repo";
          throw new MethodError(
            error.code,
            grantScope((await this.program(request)).env, scope) +
              (personal ? "" : " Ask an organisation owner to allow repository creation."),
          );
        }
        throw error;
      }
    }
    if (!receipt.id) receipt.save(found.id);
    if (found.description === receipt.marker) {
      try {
        await this.runner.api(
          request,
          "createRepository",
          repo,
          check,
          { description: "" },
          {
            method: "PATCH",
            status: 200,
            beforeSpawn: () => {},
            invalidate: () => this.#repositories.clear(),
          },
        );
      } catch (error) {
        if (!(error instanceof MethodError)) throw error;
        throw new MethodError(
          error.code,
          `Created ${owner}/${name}. Could not clear the temporary description. ${error.message}`,
        );
      }
    }
  }

  listRepositories(params: ParsedParams<"forge.repositories">, request: ForgeRequest) {
    return this.#repositories.list(params, request);
  }

  /** See `GhRunner.cloneTool`. */
  cloneTool(request: ForgeRequest) {
    return this.runner.cloneTool(request);
  }

  account(request: ForgeRequest, refresh = false): Promise<Account> {
    return this.runner.withinDeadline(request, (signal) =>
      this.#account.get(
        this.#clock,
        signal,
        (shared) => this.#readAccount({ ...request, signal: shared }),
        refresh,
        (value) => {
          const login = value.state === "signed-in" ? value.login : undefined;
          if (login === undefined || login !== this.cache.login) this.#repositories.clear();
          this.cache.signedInAs(login);
        },
      ),
    );
  }

  forgetProgram() {
    this.runner.forgetProgram();
  }

  /** See `GhRunner.program`. */
  program(request: ForgeRequest) {
    return this.runner.program(request);
  }

  /** Reads the account again, and shares no reading that began before the sign-in. */
  accountAfterSignIn(request: ForgeRequest) {
    this.#account.clear();
    return this.account(request, true);
  }

  async #readAccount(request: ForgeRequest): Promise<Account> {
    try {
      return await this.runner.api(request, "account", "user", account);
    } catch (error) {
      if (error instanceof MethodError) {
        if (error.code === errorCode.forgeUnavailable)
          return { state: "unavailable", message: error.message };
        if (error.code === errorCode.forgeSignedOut)
          return {
            state: "signed-out",
            message: error.message,
            ...(error instanceof GitHubSignInRefused && { expired: true }),
          };
      }
      throw error;
    }
  }

  async downloadLog(
    repository: ForgeRepository,
    job: string,
    sink: LogSink | null,
    request: ForgeRequest,
  ) {
    if (!validRunId(job)) throw new MethodError(errorCode.invalidParams, "Use a positive job id.");
    const endpoint = pathOf(repository) + "/actions/jobs/" + job;
    const check = (signal: AbortSignal) =>
      this.runner.api({ ...request, signal }, "readJob", endpoint, (json) => {
        const info = record(json);
        if (runOrJobId(info.id) !== job) throw unreadable();
        if (runStatus(info.status) !== "completed") {
          throw new MethodError(
            errorCode.notFound,
            "This job has no log yet. It appears once the job finishes.",
          );
        }
        return true;
      });
    const login = this.cache.login;
    if (!login) await check(request.signal);
    else {
      const allowed = await this.runner.withinDeadline(request, (signal) =>
        this.cache.read(repository, login, ["forge.log", job], !!sink, check, signal),
      );
      this.runner.checkJobDeadline(request);
      if (!allowed)
        throw new MethodError(errorCode.forgeFailed, "Access to this job changed. Load it again.");
    }
    if (sink) await this.runner.stream(request, endpoint + "/logs", sink);
  }

  runBranch(repository: ForgeRepository, number: number, request: ForgeRequest) {
    return runBranch(this.runner, pathOf(repository), number, request);
  }

  listRuns(
    repository: ForgeRepository,
    filter: Parameters<Forge["listRuns"]>[1],
    cursor: string | null,
    limit: number,
    request: ForgeRequest,
  ) {
    return listRuns(this.runner, pathOf(repository), filter, cursor, limit, request);
  }

  readRun(repository: ForgeRepository, id: string, request: ForgeRequest) {
    return readRun(this.runner, pathOf(repository), repository, id, request);
  }

  defaultBranch(repository: ForgeRepository, request: ForgeRequest) {
    return this.runner.api(request, "defaultBranch", pathOf(repository), (json) => {
      const branch = record(json).default_branch;
      if (
        typeof branch !== "string" ||
        !isBranchName(branch) ||
        /\p{Cc}/u.test(branch) ||
        Buffer.byteLength(branch) > 255 ||
        redact(branch) !== branch
      ) {
        throw new MethodError(
          errorCode.forgeFailed,
          "GitHub gave a default branch the server cannot read.",
        );
      }
      return branch;
    });
  }

  async readComparison(repository: ForgeRepository, number: number, request: ForgeRequest) {
    if (!Number.isSafeInteger(number) || number < 1)
      throw new MethodError(errorCode.invalidParams, "Use a positive pull request number.");
    const path = pathOf(repository);
    return this.runner.api(request, "readPullRequest", `${path}/pulls/${number}`, (json) =>
      pullRequest(json, request.scrub),
    );
  }

  async readPullRequest(repository: ForgeRepository, number: number, request: ForgeRequest) {
    const pull = await this.readComparison(repository, number, request);
    return this.#withChecks(request, pathOf(repository), pull);
  }

  async listChangedFiles(
    repository: ForgeRepository,
    number: number,
    cursor: string | null,
    request: ForgeRequest,
  ) {
    const page = cursor === null ? 1 : Number(cursor);
    const endpoint = filesEndpoint(pathOf(repository), number, page);
    const total = await this.changedFileCount(repository, number, request);
    if ((page - 1) * 100 >= total) return changedFiles([], page, total);
    return this.runner.api(request, "listChangedFiles", endpoint, (json) =>
      changedFiles(json, page, total),
    );
  }

  async readFileDiff(
    repository: ForgeRepository,
    number: number,
    path: string,
    request: ForgeRequest,
    range?: { since: string; head: string },
  ): ReturnType<Forge["readFileDiff"]> {
    const repo = pathOf(repository);
    if (range) {
      const endpoint = `${repo}/compare/${range.since}...${range.head}`;
      const compared = await this.runner
        .api(request, "readFileDiff", endpoint, (json) => {
          const { status, files } = record(json);
          if (status === "behind" || status === "diverged") return "history" as const;
          if (status !== "ahead" || !Array.isArray(files)) return "unavailable" as const;
          const rows = files.filter((row: unknown) => record(row).filename === path);
          const diff = findDiff(rows, 1, path);
          return diff && diff !== "more" && diff.shown === true ? diff : ("unavailable" as const);
        })
        .catch((error: unknown) => {
          if (error instanceof MethodError && error.code === errorCode.notFound)
            return "history" as const;
          throw error;
        });
      if (typeof compared !== "string") return compared;
      return {
        ...(await this.readFileDiff(repository, number, path, request)),
        fallback: compared,
      };
    }
    for (let page = 1; ; page++) {
      const result = await this.runner.api(
        request,
        "readFileDiff",
        filesEndpoint(repo, number, page),
        (json) => findDiff(json, page, path),
      );
      if (result === null)
        throw new MethodError(
          errorCode.notFound,
          "This file is not among the pull request's changes.",
        );
      if (result !== "more") return result;
    }
  }

  async findPullRequest(
    repository: ForgeRepository,
    branch: string,
    request: ForgeRequest,
    base?: string,
  ) {
    checkBranch(branch);
    const path = pathOf(repository);
    const fullName = `${repository.owner}/${repository.name}`.toLowerCase();
    let remaining = 20;
    for (const state of ["open", "closed"]) {
      const sort = state === "open" ? "created" : "updated";
      const query = new URLSearchParams({
        head: `${repository.owner}:${branch}`,
        state,
        sort,
        direction: "desc",
        per_page: String(remaining),
      });
      if (base !== undefined) query.set("base", base);
      const match = await this.runner.api(
        request,
        "findPullRequest",
        `${path}/pulls?${query}`,
        (json) => {
          if (!Array.isArray(json) || json.length > remaining) throw unreadable();
          remaining -= json.length;
          for (const item of json) {
            const pull = record(item);
            const head = record(pull.head);
            if (head.ref !== branch || head.repo === null) continue;
            const name = record(head.repo).full_name;
            if (typeof name !== "string") throw unreadable();
            if (
              name.toLowerCase() !== fullName ||
              (base !== undefined && record(pull.base).ref !== base)
            )
              continue;
            const parsed = pullRequest(item, request.scrub);
            if (pull.state === state) return parsed;
          }
          return null;
        },
      );
      if (match) return this.#withChecks(request, path, match);
      if (remaining === 0 || base !== undefined) break;
    }
    return null;
  }

  async createPullRequest(
    repository: ForgeRepository,
    input: NewPullRequest,
    request: ForgeRequest,
  ) {
    const { head, base, body, draft } = input;
    const title = input.title.trim();
    if (!title || Array.from(title).length > 256 || Array.from(body).length > 65_536) {
      throw new MethodError(
        errorCode.invalidParams,
        "Use a title of 1 to 256 characters and a description of at most 65,536 characters.",
      );
    }
    checkBranch(head);
    checkBranch(base);
    const path = pathOf(repository);
    let pull;
    try {
      pull = await this.runner.api(
        request,
        "createPullRequest",
        `${path}/pulls`,
        (json) => pullRequest(json, request.scrub),
        {
          head,
          base,
          title,
          body,
          draft,
        },
        request.writeGuard && this.mutation(repository, request.writeGuard, "POST", 201),
      );
    } catch (error) {
      if (error instanceof ExistingPullRequest) {
        const existing = await this.findPullRequest(repository, head, request, base);
        if (existing) return { ...existing, existing: true };
      }
      throw error;
    }
    if (!request.writeGuard) this.cache.invalidate(repository);
    return { ...(await this.#withChecks(request, path, pull)), existing: false };
  }

  protected async fullChecks(
    repository: ForgeRepository,
    request: ForgeRequest,
    pull: Omit<PullRequest, "checks">,
  ) {
    return (await this.#withChecks(request, pathOf(repository), pull)).checks;
  }

  async #withChecks(
    request: ForgeRequest,
    path: string,
    pull: Omit<PullRequest, "checks">,
  ): Promise<PullRequest> {
    const counts = { passed: 0, failed: 0, pending: 0, skipped: 0 };
    const failed: Check[] = [];
    const pending: Check[] = [];
    const rest: Check[] = [];
    let total = 0;
    let held = 0;
    for (const operation of ["checks", "statuses"] as const) {
      const runs = operation === "checks";
      const endpoint = `${path}/commits/${pull.headCommit}/${runs ? "check-runs" : "status"}`;
      for (let page = 1; ; page++) {
        const { checks, more } = await this.runner.api(
          request,
          operation,
          `${endpoint}?per_page=100&page=${page}`,
          (json) => checkPage(json, runs, page, path, request.scrub),
        );
        for (const check of checks) {
          counts[check.state]++;
          if (check.result === "needs-action") held++;
          total++;
          const bucket =
            check.state === "failed" ? failed : check.state === "pending" ? pending : rest;
          if (bucket.length < 100) bucket.push(check);
        }
        if (!more) break;
      }
    }
    const checks: Checks = {
      summary: counts.failed ? "failed" : counts.pending ? "pending" : total ? "passed" : "none",
      counts,
      ...(held && { held }),
      items: [...failed, ...pending, ...rest].slice(0, 100),
      truncated: total > 100,
    };
    return { ...pull, checks };
  }
}
