import { errorCode, type ParsedParams } from "@whaleshark/protocol";
import type { Forge, Forges, ForgeWriteRequest, ForgeRequest } from "./forge.ts";
import {
  resolveForge,
  checkDestination,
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

export interface ToolWrite {
  signal: AbortSignal;
  checkout: ForgeDestination["checkout"];
  expectedBase?: string;
  checkSecrets: (...values: unknown[]) => void;
  outcome: { status?: "sent" | "accepted" };
}

export async function toolDestination(forges: Forges, session: string, signal: AbortSignal) {
  const request = forges.request();
  request.signal = AbortSignal.any([request.signal, signal]);
  const { forge, repo, location, branch, remote } = await resolveForge(
    forges,
    { session },
    request,
  );
  const login = await signedIn(forge, request);
  return {
    repository: { forge: forge.id, owner: repo.owner, name: repo.name },
    login,
    checkout: { gitDir: location.repository.gitDir, branch, remote, host: repo.host },
  };
}

export function writeResolver(forges: Forges) {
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
    const check = async () => {
      const resolved = await resolveForge(forges, target, request);
      checkDestination(resolved, repository, tool?.checkout);
      const write = Object.assign(request, { login });
      await checkLogin(resolved.forge, write);
      request.signal.throwIfAborted();
      tool?.checkSecrets(repository, login, tool.expectedBase);
      return { ...resolved, request: write };
    };
    const result = await check();
    if (tool)
      request.writeGuard = {
        login,
        expectedBase: tool.expectedBase,
        outcome: tool.outcome,
        verify: async () => {
          await check();
        },
      };
    return result;
  };
}

export function forgeWrites(forges: Forges) {
  const resolve = writeResolver(forges);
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
      const { forge, repo, request } = await resolve(params);
      return { comment: await forge.addComment(repo, params.number, params.body, request) };
    },
    "forge.setLabels": async (params: ParsedParams<"forge.setLabels"> & { tool?: ToolWrite }) => {
      const { forge, repo, request } = await resolve(params);
      return { labels: await forge.setLabels(repo, params.number, params.labels, request) };
    },
    "forge.setAssignees": async (
      params: ParsedParams<"forge.setAssignees"> & { tool?: ToolWrite },
    ) => {
      const { forge, repo, request } = await resolve(params);
      return {
        assignees: await forge.setAssignees(repo, params.number, params.assignees, request),
      };
    },
    "forge.setMilestone": async (
      params: ParsedParams<"forge.setMilestone"> & { tool?: ToolWrite },
    ) => {
      const { forge, repo, request } = await resolve(params);
      return {
        milestone: await forge.setMilestone(repo, params.number, params.milestone, request),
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
      const { forge, repo, request } = await resolve(params);
      return {
        run: await forge.rerunRun(repo, params.run, { failedOnly: params.failedOnly }, request),
      };
    },
    "forge.cancelRun": async (params: ParsedParams<"forge.cancelRun">) => {
      const { forge, repo, request } = await resolve(params);
      return { run: await forge.cancelRun(repo, params.run, request) };
    },
  };
}
