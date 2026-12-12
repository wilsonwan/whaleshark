import { boundedText, errorCode, isBranchName } from "@whaleshark/protocol";
import type {
  Account,
  Check,
  Checks,
  Forge,
  ForgeRepository,
  ForgeRequest,
  NewPullRequest,
  PullRequest,
} from "./forge.ts";
import { ExistingPullRequest, GhRunner, MinuteCache, redact, type GhOptions } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";

const ownerPattern = /^[a-zA-Z0-9](?:-?[a-zA-Z0-9])*$/;
const remotePattern =
  /^(?:https:\/\/(?:[^\s@/?#\\]+@)?github\.com\/|ssh:\/\/git@(?:github\.com|ssh\.github\.com:443)\/|git@github\.com:)([^/]+)\/([a-zA-Z0-9._-]+)\/?$/;

function validOwner(owner: string) {
  return owner.length <= 39 && ownerPattern.test(owner);
}

function validName(name: string) {
  return name !== "." && name !== ".." && /^[a-zA-Z0-9._-]{1,100}$/.test(name);
}

function pathOf({ host, owner, name }: ForgeRepository) {
  if (host !== "github.com" || !validOwner(owner) || !validName(name)) {
    throw new MethodError(errorCode.invalidParams, "This is not a GitHub repository.");
  }
  return `repos/${owner}/${name}`;
}

function unreadable() {
  return new MethodError(
    errorCode.forgeFailed,
    "GitHub gave a pull request the server cannot read.",
  );
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw unreadable();
  return value as Record<string, unknown>;
}

function text(value: unknown, limit: number, bytes = false) {
  if (typeof value !== "string") throw unreadable();
  let result = "";
  let size = 0;
  for (const point of redact(value.replace(/\p{Cc}/gu, ""))) {
    size += bytes ? Buffer.byteLength(point) : 1;
    if (size > limit) break;
    result += point;
  }
  return result;
}

function address(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 4000 ||
    !/^https:\/\/[^/]/.test(value) ||
    /[\s\\\p{Cc}]/u.test(value) ||
    Array.from(value).length > 2000 ||
    redact(value) !== value
  )
    return null;
  const url = URL.parse(value);
  return url && !url.username && !url.password ? value : null;
}

function pullRequest(value: unknown): Omit<PullRequest, "checks"> {
  const { number, state, draft, merged_at, head, base, title, html_url } = record(value);
  const { sha, ref } = record(head);
  if (
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    (state !== "open" && state !== "closed") ||
    typeof draft !== "boolean" ||
    (merged_at !== null && typeof merged_at !== "string") ||
    typeof sha !== "string" ||
    !/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(sha)
  )
    throw unreadable();
  return {
    number,
    state: state === "open" ? (draft ? "draft" : "open") : merged_at ? "merged" : "closed",
    url: address(html_url),
    title: text(title, 300),
    head: text(ref, 255, true),
    base: text(record(base).ref, 255, true),
    headCommit: sha,
  };
}

function checkRun(value: unknown): Check {
  const { name, status, conclusion, html_url } = record(value);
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
  return { name: text(name, 200), url: address(html_url), state };
}

function commitStatus(value: unknown): Check {
  const { state, context, target_url } = record(value);
  if (state !== "success" && state !== "pending" && state !== "error" && state !== "failure")
    throw unreadable();
  return {
    name: text(context, 200),
    url: address(target_url),
    state: state === "success" ? "passed" : state === "pending" ? "pending" : "failed",
  };
}

function checkPage(json: unknown, runs: boolean, page: number) {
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
    checks: items.map(runs ? checkRun : commitStatus),
    more: items.length === 100 && count > page * 100,
  };
}

const loginSchema = boundedText(39).refine(
  (login) => !/\p{Cc}/u.test(login) && redact(login) === login,
);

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

export class GitHub implements Forge {
  readonly id = "github";
  #runner: GhRunner;
  #clock: GhOptions["clock"];
  #account = new MinuteCache<Account>();

  constructor(options: GhOptions) {
    this.#runner = new GhRunner(options);
    this.#clock = options.clock;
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

  account(request: ForgeRequest, refresh = false): Promise<Account> {
    return this.#runner.withinDeadline(request, (signal) =>
      this.#account.get(
        this.#clock,
        signal,
        (shared) => this.#readAccount({ ...request, signal: shared }),
        refresh,
      ),
    );
  }

  async #readAccount(request: ForgeRequest): Promise<Account> {
    try {
      return await this.#runner.api(request, "account", "user", account);
    } catch (error) {
      if (error instanceof MethodError) {
        if (error.code === errorCode.forgeUnavailable)
          return { state: "unavailable", message: error.message };
        if (error.code === errorCode.forgeSignedOut)
          return { state: "signed-out", message: error.message };
      }
      throw error;
    }
  }

  defaultBranch(repository: ForgeRepository, request: ForgeRequest) {
    return this.#runner.api(request, "defaultBranch", pathOf(repository), (json) => {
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

  async readPullRequest(repository: ForgeRepository, number: number, request: ForgeRequest) {
    if (!Number.isSafeInteger(number) || number < 1)
      throw new MethodError(errorCode.invalidParams, "Use a positive pull request number.");
    const path = pathOf(repository);
    const pull = await this.#runner.api(
      request,
      "readPullRequest",
      `${path}/pulls/${number}`,
      pullRequest,
    );
    return this.#withChecks(request, path, pull);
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
      const match = await this.#runner.api(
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
            const parsed = pullRequest(item);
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
      pull = await this.#runner.api(request, "createPullRequest", `${path}/pulls`, pullRequest, {
        head,
        base,
        title,
        body,
        draft,
      });
    } catch (error) {
      if (error instanceof ExistingPullRequest) {
        const existing = await this.findPullRequest(repository, head, request, base);
        if (existing) return { ...existing, existing: true };
      }
      throw error;
    }
    return { ...(await this.#withChecks(request, path, pull)), existing: false };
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
    for (const operation of ["checks", "statuses"] as const) {
      const runs = operation === "checks";
      const endpoint = `${path}/commits/${pull.headCommit}/${runs ? "check-runs" : "status"}`;
      for (let page = 1; ; page++) {
        const { checks, more } = await this.#runner.api(
          request,
          operation,
          `${endpoint}?per_page=100&page=${page}`,
          (json) => checkPage(json, runs, page),
        );
        for (const check of checks) {
          counts[check.state]++;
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
      items: [...failed, ...pending, ...rest].slice(0, 100),
      truncated: total > 100,
    };
    return { ...pull, checks };
  }
}
