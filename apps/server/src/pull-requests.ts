import { isDeepStrictEqual } from "node:util";
import {
  errorCode,
  pullRequestBranchSchema,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import { GitHubAway, untilAborted } from "./forge-run.ts";
import { privateDataPath } from "./files-call.ts";
import { compareBranch } from "./pull-request-comparison.ts";
import { proposalInput } from "./pull-request-input.ts";
import { pullRequestTemplate } from "./pull-request-template.ts";
import type { GitTextRules } from "./git-text-rules.ts";
import { plainProposal, readProposal } from "./pull-request-text.ts";
import { gitTimeLimitMs } from "./git.ts";
import { type ForgeRequest, UnsupportedRemote, type ForgeLocation, type Forges } from "./forge.ts";
import { configValue, remoteHead } from "./git-remote.ts";
import { readStatus } from "./git-status.ts";
import {
  checkBranch,
  checkCheckout,
  checkDestination,
  checkCommit,
  onlyLeftOut,
  checkNoOperation,
  prePushHooks,
  toolPushDestination,
  refCommit,
  writeBusyMessage,
  type GitWriter,
  type GitWriteSlots,
} from "./git-write.ts";
import { ToolPushError, writeResolver, type ToolPush, type ToolWrite } from "./forge-write.ts";
import type { ItemReading, PullRequest } from "./forge.ts";
import {
  isOpen,
  linkId,
  ofBranch,
  repositoryId,
  type LinkKey,
  type LinkKind,
} from "./link-state.ts";
import {
  linkOf,
  listedLinks,
  newIssue,
  newPull,
  problemOf,
  sessionLink,
  type LinkProblem,
} from "./link-results.ts";
import { pullKey, pullPlace, type NewPullLink } from "./link-store.ts";
import { layerBelow } from "./stack-base.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";

interface Options {
  dataDir: string;
  sessions: Pick<
    Sessions,
    | "pullRequestWriter"
    | "givenBase"
    | "pullRequest"
    | "links"
    | "saveLinks"
    | "removeLink"
    | "setCheckout"
    | "addNotice"
  >;
  forges: Forges;
  writer: GitWriter;
  slots: GitWriteSlots;
  /** Whether suggested descriptions fill in the template of the repository. */
  template: () => boolean;
  clock: SessionClock;
  log: (line: string) => void;
  fail: (error: unknown) => void;
}

type ToolTarget = Pick<ParsedParams<"forge.createIssue">, "repository" | "login"> & {
  target: { session: string };
  tool: ToolWrite;
};
async function inspectPush(location: ForgeLocation, remote: string, signal: AbortSignal) {
  try {
    const destination = await toolPushDestination(location, remote);
    const hooks = await prePushHooks(location, signal);
    return { destination, hooks };
  } catch {
    throw new ToolPushError(
      errorCode.gitFailed,
      "Cannot inspect the pre-push hook or confirm a single push destination. Nothing was pushed.",
    );
  }
}

type GenerationCheckout = { location: ForgeLocation; branch: string; head: string | null };
type Generate = ParsedParams<"pullRequests.generate">;
type Proposal = Result<"pullRequests.generate">;
type Reading = Result<"pullRequests.get">;
type Publish = ParsedParams<"pullRequests.publish">;
type Destination = Awaited<ReturnType<Forges["forTarget"]>>;
type Recovery = Pick<Destination, "forge" | "repository"> & { head: string; base: string };
const refreshIntervalMs = 15_000;
const priority = { turn: 0, client: 1, force: 2, change: 3, push: 4, publish: 5 };
type Reason = keyof typeof priority;

interface Refreshed {
  reading: Reading;
  problems: LinkProblem[];
}
interface Refresh {
  reason: Reason;
  result: Promise<Refreshed>;
  /** Links to read although they are merged or closed: every one, or these. */
  ended: "all" | Set<string>;
  recovery?: Recovery;
  replaced?: boolean;
  next?: Refresh;
}
type RefreshOptions = Partial<Pick<Refresh, "ended" | "recovery">>;
type Status = Awaited<ReturnType<typeof readStatus>>["repository"];
type Wanted = LinkKey & {
  kind?: LinkKind;
  linkedBy: string;
  linkedAt: number;
  fallback?: NewPullLink;
};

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
  const message = error instanceof GitHubAway ? undefined : messages[error.code];
  return new MethodError(error.code, prefix + (message ?? error.message));
}

type LinkPlace = Pick<LinkKey, "forge" | "repository">;

function isLink(key: LinkKey) {
  return (link: NewPullLink) => linkId(pullKey(link)) === linkId(key);
}

export class PullRequests {
  #options: Options;
  watchOf?: (link: number) => Reading["watch"];
  onRefresh?: (session: string) => void;
  async beforeWatch(link: { id: number; session: string }, signal: AbortSignal) {
    const current = this.#running.get(link.session);
    if (current)
      await untilAborted(
        (current.next ?? current).result.catch((error: unknown) => {
          if (!(error instanceof MethodError)) throw error;
        }),
        signal,
      );
    signal.throwIfAborted();
    this.watchRead(link);
  }
  watchRead({ id }: { id: number }) {
    this.#touch(this.#lastWatch, id);
  }
  #touch<T>(times: Map<T, number>, key: T) {
    const now = this.#options.clock.now();
    for (const [old, end] of times) {
      if (now - end < refreshIntervalMs) break;
      times.delete(old);
    }
    times.delete(key);
    times.set(key, now);
  }
  #lastWatch = new Map<number, number>();
  #generating = new Map<
    string,
    {
      params: Generate;
      rules: GitTextRules;
      template: boolean;
      checkout: Promise<GenerationCheckout>;
      result: Promise<Proposal>;
    }
  >();
  #publishing = new Set<string>();
  #running = new Map<string, Refresh>();
  #last = new Map<string, number>();

  constructor(options: Options) {
    this.#options = options;
  }

  async get({ session }: ParsedParams<"pullRequests.get">) {
    try {
      return (await this.#read(session)).reading;
    } catch (error) {
      throw failure(error);
    }
  }

  async refresh({ session, force }: ParsedParams<"pullRequests.refresh">) {
    const { reading, problems } = await this.#asked(session, force);
    const main = this.#options.sessions.pullRequest(session);
    const problem = problems.find(
      ({ item }) => !item || (main && linkId(item) === linkId(pullKey(main))),
    );
    if (problem) throw failure(problem.error);
    return reading;
  }

  #asked(session: string, force?: boolean) {
    return this.#schedule(session, force ? "force" : "client", force ? { ended: "all" } : {});
  }

  /** Reads the links of a session again after the app changed one of them on the forge. */
  changed(session: string, key: LinkKey) {
    return this.#schedule(session, "change", { ended: new Set([linkId(key)]) });
  }

  after(session: string, reason: "turn" | "push" | "publish" | "change", options?: RefreshOptions) {
    const { forges, fail } = this.#options;
    if (forges.stopped) return;
    void this.#schedule(session, reason, options).catch((error: unknown) => {
      if (!(error instanceof MethodError) && !forges.stopped) fail(error);
    });
  }

  #schedule(session: string, reason: Reason, options: RefreshOptions = {}) {
    const { ended = new Set(), recovery } = options;
    const current = this.#running.get(session);
    if (current?.next) {
      const { next } = current;
      if (priority[reason] > priority[next.reason]) next.reason = reason;
      next.ended =
        ended === "all" || next.ended === "all" ? "all" : new Set([...next.ended, ...ended]);
      if (reason === "publish") next.recovery = recovery;
      return next.result;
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
      ended,
      recovery,
      result: current ? current.result.then(run, run) : Promise.resolve().then(run),
    };
    if (current) current.next = refresh;
    else this.#running.set(session, refresh);
    return refresh.result;
  }

  async #suggest(
    session: string,
    location: ForgeLocation & { branch?: string | null },
    { remote, forge, repository }: { remote: string } & Partial<Destination>,
  ) {
    const given = this.#options.sessions.givenBase(session);
    const branch =
      given?.kind === "remote" && given.remote === remote
        ? given.branch
        : await remoteHead(location.run, location.repository.root, remote);
    const base = pullRequestBranchSchema.safeParse(branch).success ? branch : null;
    if (!forge || !repository || !location.branch) return base;
    const id = repositoryId(forge.id, repository);
    const pulls = this.#options.sessions.links
      .pulls(session)
      .filter(
        (link) =>
          isOpen(link.pullRequest) &&
          !link.details.fromFork &&
          repositoryId(link.forge, link.repository) === id,
      )
      .map(({ pullRequest: { head, base } }) => ({ head, base }));
    return (await layerBelow(location, remote, location.branch, pulls, base)) ?? base;
  }

  list({ session }: ParsedParams<"links.list">): Result<"links.list"> {
    const { sessions } = this.#options;
    sessions.givenBase(session);
    return listedLinks(sessions.links, session, (id) => this.watchOf?.(id) ?? null);
  }

  async refreshLinks({
    session,
    force,
  }: ParsedParams<"links.refresh">): Promise<Result<"links.refresh">> {
    const { problems } = await this.#asked(session, force);
    return {
      ...this.list({ session }),
      problems: problems.flatMap((problem) => problemOf(problem, failure(problem.error))),
    };
  }

  getLink({ session, repository, number }: ParsedParams<"links.get">): Result<"links.get"> {
    const { sessions } = this.#options;
    const { pulls } = this.list({ session });
    const key = { forge: repository.forge, repository, number };
    const link = pulls.find((pull) => linkId(linkOf(pull)) === linkId(key));
    const stored = sessions.links.pull(session, key);
    if (!link || !stored)
      throw new MethodError(errorCode.notFound, "This pull request is not linked to the session.");
    return { link, pullRequest: stored.pullRequest };
  }

  async addLink(params: ParsedParams<"links.add">): Promise<Result<"links.add">> {
    const { forges, sessions } = this.#options;
    const { session, number, repository, url } = params;
    sessions.givenBase(session);
    try {
      const request = forges.request();
      const item =
        url !== undefined
          ? forges.itemOf(url)
          : repository
            ? { forge: forges.provider(repository.forge), repository }
            : await forges.forTarget({ session }, request);
      const { forge } = item;
      const key = {
        forge: forge.id,
        repository: item.repository,
        number: "number" in item ? item.number : number!,
      };
      const added = await this.#linkNamed(session, forge, key, "person", request);
      return {
        added: sessionLink(added.kind, key),
        links: this.list({ session }),
      };
    } catch (error) {
      throw failure(error);
    }
  }

  removeLink({
    session,
    kind,
    repository,
    number,
  }: ParsedParams<"links.remove">): Result<"links.remove"> {
    this.#options.sessions.removeLink(session, kind, {
      forge: repository.forge,
      repository,
      number,
    });
    return { links: this.list({ session }) };
  }

  async #linkNamed(
    session: string,
    forge: Destination["forge"],
    key: LinkKey,
    linkedBy: string,
    request: ForgeRequest,
    kind?: LinkKind,
  ): Promise<ItemReading> {
    const [reading] = await forge.readItems([key], request);
    request.signal.throwIfAborted();
    if (!reading || reading instanceof MethodError)
      throw reading ?? new MethodError(errorCode.notFound, "Missing item.");
    if (kind && reading.kind !== kind)
      throw new MethodError(
        errorCode.notFound,
        `#${key.number} is ${reading.kind === "issue" ? "an issue" : "a pull request"}.`,
      );
    const now = this.#options.clock.now();
    const wanted = { ...key, linkedBy, linkedAt: now };
    const { sessions } = this.#options;
    if (reading.kind === "issue") {
      sessions.saveLinks(session, { issues: [newIssue(wanted, reading.issue, now)] }, "named");
      return reading;
    }
    sessions.saveLinks(session, { pulls: [newPull(wanted, reading, now)] }, "named");
    await this.#linkLayers(session, [{ key, reading }], request).catch((error: unknown) => {
      if (!(error instanceof MethodError)) throw error;
    });
    return reading;
  }

  /** Links the open layers of the stacks the readings name. */
  async #linkLayers(
    session: string,
    readings: { key: LinkKey; reading: ItemReading }[],
    request: ForgeRequest,
  ) {
    const { sessions, forges, clock } = this.#options;
    const layers = new Map<string, LinkKey>();
    for (const { key, reading } of readings) {
      if (reading.kind !== "pullRequest" || reading.details.fromFork) continue;
      for (const { number, open } of reading.details.stack?.entries ?? []) {
        const layer = { ...key, number };
        if (open && sessions.links.open(session, "pullRequest", layer))
          layers.set(linkId(layer), layer);
      }
    }
    const wanted = [...layers.values()].map((layer) => ({
      ...layer,
      linkedBy: "stack",
      linkedAt: clock.now(),
    }));
    const { pulls } = await this.#readWanted(forges, wanted, request);
    if (pulls.length) sessions.saveLinks(session, { pulls }, "found");
  }

  async #readWanted(forges: Forges, wanted: Wanted[], request: ForgeRequest) {
    const now = () => this.#options.clock.now();
    const pulls: NewPullLink[] = [];
    const issues: ReturnType<typeof newIssue>[] = [];
    const readings: { key: LinkKey; reading: ItemReading }[] = [];
    const problems: LinkProblem[] = [];
    for (const id of new Set(wanted.map(({ forge }) => forge))) {
      const items = wanted.filter(({ forge }) => forge === id);
      const answers = await forges.provider(id).readItems(items, request);
      for (const [index, item] of items.entries()) {
        const reading = answers[index]!;
        try {
          if (reading instanceof MethodError) throw reading;
          if (item.kind && item.kind !== reading.kind)
            throw new MethodError(errorCode.notFound, "The forge has another item there.");
          if (reading.kind === "issue") issues.push(newIssue(item, reading.issue, now()));
          else pulls.push(newPull(item, reading, now()));
          readings.push({ key: item, reading });
        } catch (error) {
          if (!(error instanceof MethodError)) throw error;
          if (item.fallback) pulls.push(item.fallback);
          else problems.push({ item, kind: item.kind ?? "pullRequest", error });
        }
      }
    }
    return { pulls, issues, readings, problems };
  }

  /** The pull request exists by now, so a session without room keeps it unlinked. */
  #keep(session: string, link: NewPullLink) {
    const { sessions, log } = this.#options;
    try {
      sessions.saveLinks(session, { pulls: [link] }, "named");
    } catch (error) {
      if (!(error instanceof MethodError) || error.code !== errorCode.limitReached) throw error;
      log(`Session ${quote(session, 200)} has no room to link its new pull request`);
    }
  }

  async linkFromTool(params: ToolTarget, kind: LinkKind, input: { number?: number; url?: string }) {
    const { forges } = this.#options;
    const { session } = params.target;
    const { forge, repo, request } = await writeResolver(forges)(params);
    const item = input.url === undefined ? { forge, repository: repo } : forges.itemOf(input.url);
    const number = "number" in item ? item.number : input.number!;
    const key = { forge: item.forge.id, repository: item.repository, number };
    params.tool.checkSecrets(key);
    const { tool } = params;
    const reading = await this.#linkNamed(session, item.forge, key, "tool", request, kind);
    request.signal.throwIfAborted();
    const { title, state } = reading.kind === "issue" ? reading.issue : reading.pull;
    return { number, title: tool.scrub(title), state, linkedBy: "tool" };
  }

  async unlinkFromTool(
    params: ToolTarget,
    kind: LinkKind,
    input: { number?: number; url?: string },
  ) {
    const { forges, sessions } = this.#options;
    const { session } = params.target;
    const { forge, repo, request } = await writeResolver(forges)(params);
    const linked: LinkKey[] =
      kind === "issue"
        ? sessions.links.issues(session)
        : sessions.links.pulls(session).map(pullKey);
    const named = input.url === undefined ? undefined : forges.itemOf(input.url);
    const number = named?.number ?? input.number!;
    const own = linkId({
      forge: (named?.forge ?? forge).id,
      repository: named?.repository ?? repo,
      number,
    });
    const same = linked.filter((link) => link.number === number);
    const key =
      same.find((link) => linkId(link) === own) ??
      (named || same.length !== 1 ? undefined : same[0]);
    if (!key) throw new MethodError(errorCode.notFound, "This is not linked to the session.");
    request.signal.throwIfAborted();
    const pull = kind === "pullRequest" ? sessions.links.pull(session, key) : undefined;
    const watch = pull && this.watchOf?.(pull.id);
    sessions.removeLink(session, kind, key);
    if (watch?.on)
      sessions.addNotice(session, `Stopped watching #${number}: the agent unlinked it.`);
    return { number, unlinked: true };
  }

  linkIssueFromTool(
    { target: { session }, repository, tool }: Pick<ToolTarget, "target" | "repository" | "tool">,
    issue: { number: number; url: string | null; title: string; state: "open" | "closed" },
  ) {
    const { sessions, clock, forges } = this.#options;
    const now = clock.now();
    const { host } = tool.checkout;
    const { owner, name } = repository;
    const key = {
      forge: forges.provider(repository.forge).id,
      repository: { host, owner, name },
      number: issue.number,
      linkedBy: "created",
      linkedAt: now,
    };
    sessions.saveLinks(session, { issues: [newIssue(key, issue, now)] }, "found");
  }

  #linkCreated(
    params: ToolTarget,
    forge: string,
    repository: LinkKey["repository"],
    pull: PullRequest,
  ) {
    const { session } = params.target;
    const now = this.#options.clock.now();
    const pullRequest = { ...pull, linkedBy: "branch", checkedAt: now };
    this.#keep(session, { forge, repository, linkedAt: now, pullRequest });
    const running = this.#running.get(session);
    if (running) running.replaced = true;
    this.after(session, "change");
    return pullRequest;
  }

  async #pushFromTool(
    params: ToolTarget,
    push: ToolPush,
    {
      location,
      remote,
      request,
    }: { location: ForgeLocation; remote: string; request: ForgeRequest },
    branch: string,
  ) {
    const { tool } = params;
    const { head, gitDir } = tool.checkout;
    if (!head) throw new ToolPushError(errorCode.gitFailed, "There is no commit to push.");
    const { writer, slots, forges } = this.#options;
    const expected = await inspectPush(location, remote, request.signal);
    const paths = expected.hooks?.map((hook) => hook.path) ?? null;
    await push.approve(branch, remote, paths);
    push.check();
    await slots.hold(gitDir, async () => {
      const current = await writeResolver(forges)(params);
      const {
        location: checkout,
        forge,
        repo,
        request: { signal },
      } = current;
      const before = (await readStatus(checkout.run, checkout.folder, checkout.repository))
        .repository;
      checkCheckout(before, { root: location.repository.root, branch, head });
      checkNoOperation(before);
      await writer.publish(checkout, {
        signal,
        branch,
        remote,
        upstream: before.upstream !== null,
        commit: undefined,
        committed: () => {},
        expected: undefined,
        tool: {
          check: push.check,
          pushed: () => {
            tool.outcome.pushed = true;
            forge.cache.invalidate(repo);
          },
        },
        verify: async () => {
          if (
            (await forges.branch(checkout)) !== branch ||
            (await refCommit(checkout, `refs/heads/${branch}`, "exact")) !== head ||
            !isDeepStrictEqual(expected, await inspectPush(checkout, remote, signal))
          )
            throw new ToolPushError(
              errorCode.forgeConflict,
              "The checkout, destination or pre-push hook changed. Try again.",
            );
          tool.checkSecrets(branch, remote, paths);
          push.check();
          return head;
        },
      });
    });
    return writeResolver(forges)(params);
  }

  async createFromTool(
    params: ToolTarget,
    input: { title: string; body: string; base?: string; draft: boolean },
  ) {
    const resolved = await writeResolver(this.#options.forges)(params);
    const { location, remote, branch: head } = resolved;
    if (!head)
      throw new MethodError(
        errorCode.noBranch,
        "This session is on a commit without a branch. Create a branch here or switch to an existing branch, then try again.",
      );
    const base =
      input.base ??
      (await this.#suggest(
        params.target.session,
        { ...location, branch: head },
        { forge: resolved.forge, repository: resolved.repo, remote },
      )) ??
      (await resolved.forge.defaultBranch(resolved.repo, resolved.request));
    resolved.request.signal.throwIfAborted();
    if (
      !pullRequestBranchSchema.safeParse(head).success ||
      !pullRequestBranchSchema.safeParse(base).success
    )
      throw new MethodError(errorCode.invalidParams, "Invalid branch.");
    params.tool.checkSecrets(head, base);
    if (head === base) throw new MethodError(errorCode.sameBranch, "The branch is the base.");
    const { forge, repo, request } = params.tool.push
      ? await this.#pushFromTool(params, params.tool.push, resolved, head)
      : resolved;
    const match = await forge.findPullRequest(repo, head, request, base);
    request.signal.throwIfAborted();
    const { existing, ...pull } =
      match && (match.state === "open" || match.state === "draft")
        ? { ...match, existing: true }
        : await forge.createPullRequest(repo, { ...input, head, base }, request);
    if (!existing) params.tool.outcome.status = "accepted";
    request.signal.throwIfAborted();
    if (pull.head !== head) throw new MethodError(errorCode.forgeConflict, "The head changed.");
    await writeResolver(this.#options.forges)(params);
    request.signal.throwIfAborted();
    const linked = this.#linkCreated(params, forge.id, repo, pull);
    return { number: linked.number, url: linked.url, created: !existing };
  }

  async #read(session: string, refresh?: Refresh): Promise<Refreshed> {
    const { sessions, forges } = this.#options;
    const request = forges.request();
    request.signal.throwIfAborted();
    const location = await forges.locate({ session }, request);
    const status = (await readStatus(location.run, location.folder, location.repository))
      .repository;
    const { branch, upstream } = status;
    let target: Destination | undefined;
    let remote: string | undefined;
    try {
      target = await forges.forTarget({ ...location, branch }, request);
      remote = target.remote;
    } catch (error) {
      if (error instanceof UnsupportedRemote) remote = error.remote;
      else if (!(error instanceof MethodError) || error.code !== errorCode.noRemote) throw error;
    }
    const at = target && { forge: target.forge.id, repository: target.repository };
    sessions.setCheckout(session, { branch, ...at });
    const problems = refresh
      ? await this.#refresh(session, refresh, {
          location,
          status,
          target,
          startedAt: request.startedAt,
        })
      : [];
    const suggestedBase = remote
      ? await this.#suggest(session, { ...location, branch }, { ...target, remote })
      : null;
    const main = sessions.pullRequest(session);
    const named = ({ forge, repository: { owner, name } }: LinkPlace) => ({
      forge: forges.provider(forge).id,
      owner,
      name,
    });
    return {
      problems,
      reading: {
        linkedRepository: main ? named(main) : null,
        watch: main ? (this.watchOf?.(main.id) ?? null) : null,
        branch,
        upstream: upstream !== null,
        repository: at ? named(at) : null,
        suggestedBase,
        pullRequest: main?.pullRequest ?? null,
      },
    };
  }

  async #refresh(
    session: string,
    refresh: Refresh,
    scene: {
      location: ForgeLocation;
      status: Status;
      target: Destination | undefined;
      startedAt: number;
    },
  ): Promise<LinkProblem[]> {
    const { sessions, forges } = this.#options;
    const { links } = sessions;
    const { location, target } = scene;
    const recent = (last: number | undefined) =>
      last !== undefined &&
      priority[refresh.reason] <= priority.client &&
      scene.startedAt - last < refreshIntervalMs;
    if (recent(this.#last.get(session))) return [];
    const problems: LinkProblem[] = [];
    const read = forges.request(location.folders);
    const found = await this.#find(session, refresh, scene, read).catch((error: unknown) => {
      if (!(error instanceof MethodError)) throw error;
      problems.push({ error });
      return undefined;
    });
    const wants = (key: LinkKey, open: boolean) =>
      open || refresh.ended === "all" || refresh.ended.has(linkId(key));
    const wanted: Wanted[] = [
      ...links
        .pulls(session)
        .filter(
          (link) =>
            wants(pullKey(link), isOpen(link.pullRequest)) && !recent(this.#lastWatch.get(link.id)),
        )
        .map((link) => ({
          ...pullKey(link),
          kind: "pullRequest" as const,
          linkedBy: link.pullRequest.linkedBy,
          linkedAt: link.linkedAt,
        })),
      ...links
        .issues(session)
        .filter((issue) => wants(issue, issue.state === "open"))
        .map((issue) => ({ ...issue, kind: "issue" as const })),
    ];
    const started = links.startedFrom(session);
    const base = started?.kind === "pullRequest" && sessions.givenBase(session);
    const original = started && links.pullSource(session);
    const source = original
      ? await forges.forFetch(location.run, location.repository.root, location, {
          forge: "github",
          ...original,
        })
      : base && base.kind === "remote"
        ? await forges.forRemote(location, base.remote, "fetch")
        : target;
    const known = wanted.length;
    if (found)
      wanted.push({
        ...pullKey(found),
        kind: "pullRequest",
        linkedBy: found.pullRequest.linkedBy,
        linkedAt: found.linkedAt,
        fallback: found,
      });
    const from = started &&
      source && {
        forge: source.forge.id,
        repository: source.repository,
        number: started.number,
        kind: started.kind,
        linkedBy: "started",
        linkedAt: started.created,
      };
    if (from) wanted.push(from);
    if (!wanted.length) {
      if (problems[0]) throw problems[0].error;
      return [];
    }
    try {
      if (known) this.onRefresh?.(session);
      const answers = await this.#readWanted(forges, wanted, read);
      read.signal.throwIfAborted();
      if (refresh.replaced) return [];
      const { pulls, issues, readings } = answers;
      sessions.saveLinks(session, { pulls, issues }, "update");
      const branch = found && (await forges.branch(location));
      const mode = refresh.recovery ? "named" : "found";
      if (found && (refresh.recovery || branch === found.pullRequest.head))
        sessions.saveLinks(session, { pulls: pulls.filter(isLink(pullKey(found))) }, mode);
      if (from) {
        sessions.saveLinks(
          session,
          {
            pulls: pulls.filter(isLink(from)),
            issues: issues.filter((i) => linkId(i) === linkId(from)),
          },
          "found",
        );
        const problem = answers.problems.find(({ item }) => item === from);
        if (!problem || problem.error.code === errorCode.notFound) links.startedFromLinked(session);
      }
      await this.#linkLayers(session, readings, read);
      problems.push(...answers.problems.filter(({ item }) => item !== from));
      if (!pulls.length && !issues.length && problems[0]) throw problems[0].error;
      return problems;
    } finally {
      this.#touch(this.#last, session);
    }
  }

  /** Looks for the pull request of the checked out branch when no open one is linked. */
  async #find(
    session: string,
    { reason, recovery }: Refresh,
    {
      location,
      status: { branch, upstream },
      target,
    }: {
      location: ForgeLocation;
      status: Status;
      target: Destination | undefined;
    },
    request: ForgeRequest,
  ): Promise<NewPullLink | undefined> {
    const { sessions, forges, clock } = this.#options;
    const pulls = sessions.links.pulls(session).map(pullPlace);
    const lookup = recovery ?? (target && branch ? { ...target, head: branch } : undefined);
    if (!lookup) return undefined;
    if (!recovery) {
      const checkout = { branch, forge: lookup.forge.id, repository: lookup.repository };
      if (pulls.some((pull) => isOpen(pull) && ofBranch(pull, checkout))) return undefined;
      if (
        pulls.length &&
        branch === (await remoteHead(location.run, location.repository.root, target!.remote))
      )
        return undefined;
      if (!pulls.length && reason === "turn") {
        if (!upstream) return undefined;
        const remote = await configValue(location, `branch.${branch}.remote`);
        if (!remote || remote === ".") return undefined;
        if (remote !== target!.remote) await forges.forRemote(location, remote);
      }
    }
    const { forge, repository, head } = lookup;
    const pull = await forge
      .findPullRequest(repository, head, request, recovery?.base)
      .finally(() => this.#touch(this.#last, session));
    if (!pull || (recovery && !isOpen(pull))) return undefined;
    const now = clock.now();
    const key = { forge: forge.id, repository, number: pull.number };
    if (!recovery && !sessions.links.open(session, "pullRequest", key)) return undefined;
    return {
      forge: forge.id,
      repository,
      linkedAt: now,
      pullRequest: { ...pull, linkedBy: "branch", checkedAt: now },
    };
  }

  async #generationCheckout(session: string, request: ForgeRequest) {
    const { forges } = this.#options;
    const location = await forges.locate({ session }, request);
    const branch = await forges.branch(location);
    if (!branch)
      throw new MethodError(
        errorCode.noBranch,
        "This session is on a commit without a branch. Create a branch here or switch to an existing branch, then try again.",
      );
    return { location, branch, head: await refCommit(location, "HEAD") };
  }

  async generate(params: Generate): Promise<Proposal> {
    const { forges, clock, log } = this.#options;
    const request = forges.request();
    const { session } = params;
    let outcome: string = errorCode.internal;
    let cut = false;
    try {
      const writer = this.#options.sessions.pullRequestWriter(session);
      const template = this.#options.template();
      let current = this.#generating.get(session);
      const sameCheckout = async (original: Promise<GenerationCheckout>) => {
        const [before, now] = await Promise.all([
          original,
          this.#generationCheckout(session, request),
        ]);
        return (
          before.branch === now.branch &&
          before.head === now.head &&
          before.location.repository.gitDir === now.location.repository.gitDir
        );
      };
      if (
        current &&
        (current.params.base !== params.base ||
          current.params.includeChanges !== params.includeChanges ||
          !isDeepStrictEqual(current.params.paths, params.paths) ||
          !isDeepStrictEqual(current.rules, writer.rules) ||
          current.template !== template ||
          !(await sameCheckout(current.checkout)))
      )
        throw new MethodError(
          errorCode.generationBusy,
          "A title and description are already being written for this session.",
        );
      if (!current) {
        const checkout = this.#generationCheckout(session, request);
        const result = this.#generate(params, request, checkout, writer, template).finally(() =>
          this.#generating.delete(session),
        );
        current = { params, rules: writer.rules, template, result, checkout };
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

  async #generate(
    params: Generate,
    request: ForgeRequest,
    checkout: Promise<GenerationCheckout>,
    writer: ReturnType<Sessions["pullRequestWriter"]>,
    template: boolean,
  ): Promise<Proposal> {
    const { clock } = this.#options;
    const deadline = request.startedAt + gitTimeLimitMs;
    const timeout = new MethodError(
      errorCode.timedOut,
      "The comparison took longer than 30 seconds.",
    );
    let timer: unknown;
    const expired = new Promise<never>((_, reject) => {
      timer = clock.setTimeout(() => reject(timeout), Math.max(0, deadline - clock.now()));
    });
    const { input, base, branch, filled } = await Promise.race([
      checkout.then((current) => this.#gather(params, request, writer, current, template)),
      expired,
    ]).finally(() => clock.clearTimeout(timer));
    if (clock.now() >= deadline) throw timeout;
    const answer = input.empty
      ? undefined
      : await writer.write(input.text, request.startedAt, filled);
    const proposal = answer && readProposal(answer, writer.scrub, writer.rules.style === "custom");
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
    { location, branch }: GenerationCheckout,
    withTemplate: boolean,
  ) {
    const { forges, dataDir } = this.#options;
    const { session, includeChanges } = params;
    const target = await forges
      .forTarget({ ...location, branch }, request)
      .catch((error: unknown) => {
        if (error instanceof UnsupportedRemote) return error;
        throw error;
      });
    const { remote } = target;
    const place = target instanceof UnsupportedRemote ? { remote } : target;
    let base = params.base ?? (await this.#suggest(session, { ...location, branch }, place));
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
    const { comparison, start } = await compareBranch(
      location,
      remote,
      base,
      includeChanges,
      dataPath,
      params.paths,
    );
    const template = withTemplate && start ? await pullRequestTemplate(location, start) : undefined;
    const input = await proposalInput(
      writer.request,
      branch,
      base,
      comparison,
      writer.scrub,
      template,
    );
    return { base, branch, input, filled: template !== undefined };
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
    const { session, title, body, draft } = params;
    const { writer, slots, forges, clock } = this.#options;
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
        checkCheckout(before, params.expected);
        const head = checkBranch(before);
        checkNoOperation(before);
        const commit = params.commit?.all && onlyLeftOut(before) ? undefined : params.commit;
        if (commit) checkCommit(before, commit.all);
        const { forge, repository, remote } = await forges.forTarget(
          { ...location, branch: head },
          request,
        );
        checkDestination(params.expected?.repository, { forge, repository, remote });
        const suggestion =
          params.base ??
          (await this.#suggest(
            session,
            { ...location, branch: head },
            { forge, repository, remote },
          ));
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
          const expected = id ?? before.head;
          if (
            current.repository.gitDir !== location.repository.gitDir ||
            destination.remote !== remote ||
            destination.forge !== forge ||
            destination.repository.host !== repository.host ||
            destination.repository.owner !== repository.owner ||
            destination.repository.name !== repository.name ||
            (await forges.branch(current)) !== head ||
            (await refCommit(current, `refs/heads/${head}`, "exact")) !== expected
          )
            throw new MethodError(errorCode.gitFailed, "The checkout or push destination changed.");
          return expected;
        };
        const result = await writer.publish(location, {
          expected: params.expected,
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
      const match = await forge.findPullRequest(repository, head, step(), base);
      const reuse = match && (match.state === "open" || match.state === "draft");
      if (!reuse) recovery = { forge, repository, head, base };
      const { existing, ...pull } = reuse
        ? { ...match, existing: true }
        : await forge.createPullRequest(repository, { head, base, title, body, draft }, step());
      recovery = undefined;
      const checkedAt = clock.now();
      const pullRequest = { ...pull, linkedBy: "published", checkedAt };
      this.#keep(session, { forge: forge.id, repository, linkedAt: checkedAt, pullRequest });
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
      if (id || pushed) this.after(session, "publish", { recovery });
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
