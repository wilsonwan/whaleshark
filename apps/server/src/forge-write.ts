import { errorCode, type ParsedParams } from "@whaleshark/protocol";
import {
  unavailableRemote,
  type Forge,
  type Forges,
  type ForgeWriteRequest,
  type ForgeRequest,
} from "./forge.ts";
import {
  resolveForge,
  matchesRepository,
  checkDestination,
  checkoutOf,
  changedDestination,
  type ForgeDestination,
} from "./forge-read.ts";
import { MethodError } from "./method-error.ts";

export { changedDestination };

async function signedIn(forge: Pick<Forge, "account">, request: ForgeRequest) {
  request.signal.throwIfAborted();
  const account = await forge.account(request, true);
  if (account.state !== "signed-in")
    throw new MethodError(
      account.state === "unavailable" ? errorCode.forgeUnavailable : errorCode.forgeSignedOut,
      account.message,
    );
  request.signal.throwIfAborted();
  return account.login;
}

export async function checkLogin(forge: Pick<Forge, "account">, request: ForgeWriteRequest) {
  if ((await signedIn(forge, request)) !== request.login) changedDestination();
}

export class ToolPushError extends MethodError {}

export interface ToolPush {
  check: () => void;
  approve: (branch: string, remote: string, hooks: string[] | null) => Promise<void>;
}

export interface ToolWrite {
  push?: ToolPush;
  signal: AbortSignal;
  checkout: ForgeDestination["checkout"];
  expectedBase?: string;
  scrub: (text: string) => string;
  checkSecrets: (...values: unknown[]) => void;
  outcome: { status?: "sent" | "accepted"; pushed?: boolean };
}

export async function toolDestination(forges: Forges, session: string, signal: AbortSignal) {
  const request = forges.request();
  request.signal = AbortSignal.any([request.signal, signal]);
  const resolved = await resolveForge(forges, { session }, request);
  const { forge, repo } = resolved;
  const checkout = await checkoutOf(resolved);
  const login = await signedIn(forge, request);
  return {
    repository: { forge: forge.id, owner: repo.owner, name: repo.name },
    login,
    checkout,
  };
}

export function writeResolver(forges: Forges, source?: "pullRequest" | "comment") {
  return async function resolve({
    target,
    repository,
    login,
    tool,
  }: { tool?: ToolWrite } & Pick<
    ParsedParams<"forge.createIssue">,
    "target" | "repository" | "login"
  >) {
    const request = forges.request();
    if (tool) request.signal = AbortSignal.any([request.signal, tool.signal]);
    const write: ForgeWriteRequest = Object.assign(request, { login });
    const verifyCheckout = async () => {
      const comment = !tool && source === "comment";
      let resolved = await resolveForge(
        forges,
        target,
        request,
        !tool && source === "pullRequest" ? "pullRequest" : undefined,
      ).catch((error: unknown) => {
        if (comment && unavailableRemote(error)) return undefined;
        throw error;
      });
      if (!resolved || (comment && !matchesRepository(resolved, repository))) {
        resolved = await resolveForge(forges, target, request, "pullRequest");
        write.pullRequestOnly = true;
      }
      await checkDestination(resolved, repository, tool?.checkout);
      request.signal.throwIfAborted();
      tool?.checkSecrets(repository, login, tool.expectedBase);
      return resolved;
    };
    const resolved = await verifyCheckout();
    const verify = () => checkLogin(resolved.forge, write);
    await verify();
    if (tool) {
      request.scrub = tool.scrub;
      request.writeGuard = {
        login,
        expectedBase: tool.expectedBase,
        outcome: tool.outcome,
        verify,
        verifyCheckout: async () => {
          await verifyCheckout();
        },
      };
      await verifyCheckout();
    }
    request.signal.throwIfAborted();
    return { ...resolved, request: write };
  };
}

export function forgeWrites(forges: Forges) {
  const resolve = writeResolver(forges);
  const resolvePull = writeResolver(forges, "pullRequest");
  const resolveComment = writeResolver(forges, "comment");
  return {
    "forge.createIssue": async (
      params: ParsedParams<"forge.createIssue"> & { tool?: ToolWrite },
    ) => {
      const { forge, repo, request } = await resolve(params);
      const { title, body, labels, assignees, milestone, parent } = params;
      return forge.createIssue(
        repo,
        { title, body, labels, assignees, milestone, parent },
        request,
      );
    },
    "forge.editIssue": async ({
      number,
      target,
      repository,
      login,
      tool,
      ...fields
    }: ParsedParams<"forge.editIssue"> & { tool?: ToolWrite }) => {
      const { forge, repo, request } = await resolve({ target, repository, login, tool });
      return { issue: await forge.editIssue(repo, number, fields, request) };
    },
    "forge.setIssueState": async ({
      number,
      target,
      repository,
      login,
      tool,
      ...fields
    }: ParsedParams<"forge.setIssueState"> & { tool?: ToolWrite }) => {
      const { forge, repo, request } = await resolve({ target, repository, login, tool });
      return { issue: await forge.setIssueState(repo, number, fields, request) };
    },
    "forge.addComment": async (params: ParsedParams<"forge.addComment"> & { tool?: ToolWrite }) => {
      const { forge, repo, request } = await resolveComment(params);
      return { comment: await forge.addComment(repo, params.number, params.body, request) };
    },
    "forge.setLabels": async (params: ParsedParams<"forge.setLabels"> & { tool?: ToolWrite }) => {
      const { forge, repo, request } = await resolve(params);
      return { labels: await forge.setLabels(repo, params.number, params, request) };
    },
    "forge.setAssignees": async (
      params: ParsedParams<"forge.setAssignees"> & { tool?: ToolWrite },
    ) => {
      const { forge, repo, request } = await resolve(params);
      return {
        assignees: await forge.setAssignees(repo, params.number, params, request),
      };
    },
    "forge.setMilestone": async (
      params: ParsedParams<"forge.setMilestone"> & { tool?: ToolWrite },
    ) => {
      const { forge, repo, request } = await resolve(params);
      return {
        milestone: await forge.setMilestone(repo, params.number, params, request),
      };
    },
    "forge.addSubIssue": async (params: ParsedParams<"forge.addSubIssue">) => {
      const { forge, repo, request } = await resolve(params);
      return { subIssues: await forge.addSubIssue(repo, params.number, params.child, request) };
    },
    "forge.removeSubIssue": async (params: ParsedParams<"forge.removeSubIssue">) => {
      const { forge, repo, request } = await resolve(params);
      return { subIssues: await forge.removeSubIssue(repo, params.number, params.child, request) };
    },
    "forge.rerunRun": async (params: ParsedParams<"forge.rerunRun"> & { tool?: ToolWrite }) => {
      const { forge, repo, request } = await (params.pullRequest ? resolvePull : resolve)(params);
      return {
        run: await forge.rerunRun(repo, params.run, { failedOnly: params.failedOnly }, request),
      };
    },
    "forge.approveRun": async (params: ParsedParams<"forge.approveRun">) => {
      const { forge, repo, request } = await resolve(params);
      return { run: await forge.approveRun(repo, params.run, params.headCommit, request) };
    },
    "forge.cancelRun": async (params: ParsedParams<"forge.cancelRun">) => {
      const { forge, repo, request } = await resolve(params);
      return { run: await forge.cancelRun(repo, params.run, params.expectedAttempt, request) };
    },
  };
}
