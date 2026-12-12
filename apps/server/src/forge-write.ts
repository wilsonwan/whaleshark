import { errorCode, type ParsedParams } from "@whaleshark/protocol";
import type { Forge, Forges, ForgeWriteRequest } from "./forge.ts";
import { resolveForge } from "./forge-read.ts";
import { MethodError } from "./method-error.ts";

export function changedDestination(): never {
  throw new MethodError(
    errorCode.forgeConflict,
    "The repository or sign-in changed. Load it again, then make your change.",
  );
}

export async function checkLogin(forge: Pick<Forge, "account">, request: ForgeWriteRequest) {
  const account = await forge.account(request, true);
  if (account.state !== "signed-in")
    throw new MethodError(
      account.state === "unavailable" ? errorCode.forgeUnavailable : errorCode.forgeSignedOut,
      account.message,
    );
  if (account.login !== request.login) changedDestination();
}

export function writeResolver(forges: Forges) {
  return async function resolve({
    target,
    repository,
    login,
  }: Pick<ParsedParams<"forge.createIssue">, "target" | "repository" | "login">) {
    const { forge, repo, request } = await resolveForge(forges, target);
    if (
      forge.id !== repository.forge ||
      repo.owner.toLowerCase() !== repository.owner.toLowerCase() ||
      repo.name.toLowerCase() !== repository.name.toLowerCase()
    )
      changedDestination();
    const write = Object.assign(request, { login });
    await checkLogin(forge, write);
    return { forge, repo, request: write };
  };
}

export function forgeWrites(forges: Forges) {
  const resolve = writeResolver(forges);
  return {
    "forge.createIssue": async (params: ParsedParams<"forge.createIssue">) => {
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
      ...fields
    }: ParsedParams<"forge.editIssue">) => {
      const { forge, repo, request } = await resolve({ target, repository, login });
      return { issue: await forge.editIssue(repo, number, fields, request) };
    },
    "forge.setIssueState": async ({
      number,
      target,
      repository,
      login,
      ...fields
    }: ParsedParams<"forge.setIssueState">) => {
      const { forge, repo, request } = await resolve({ target, repository, login });
      return { issue: await forge.setIssueState(repo, number, fields, request) };
    },
    "forge.addComment": async (params: ParsedParams<"forge.addComment">) => {
      const { forge, repo, request } = await resolve(params);
      return { comment: await forge.addComment(repo, params.number, params.body, request) };
    },
    "forge.setLabels": async (params: ParsedParams<"forge.setLabels">) => {
      const { forge, repo, request } = await resolve(params);
      return { labels: await forge.setLabels(repo, params.number, params.labels, request) };
    },
    "forge.setAssignees": async (params: ParsedParams<"forge.setAssignees">) => {
      const { forge, repo, request } = await resolve(params);
      return {
        assignees: await forge.setAssignees(repo, params.number, params.assignees, request),
      };
    },
    "forge.setMilestone": async (params: ParsedParams<"forge.setMilestone">) => {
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
    "forge.rerunRun": async (params: ParsedParams<"forge.rerunRun">) => {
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
