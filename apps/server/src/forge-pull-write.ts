import { errorCode, forgeStackMergeFeature, type ParsedParams } from "@whaleshark/protocol";
import { MethodError } from "./method-error.ts";
import type { Call } from "./methods.ts";
import type { DatabaseSync } from "node:sqlite";
import type { Forges, UnlinkedPull } from "./forge.ts";
import type { LinkKey } from "./link-state.ts";
import { linkedSessions } from "./forge-read.ts";
import { writeResolver, type ToolWrite } from "./forge-write.ts";
import type { PullRequests } from "./pull-requests.ts";

export function forgePullWrites(
  forges: Forges,
  db: DatabaseSync,
  pullRequests: Pick<PullRequests, "changed">,
) {
  const resolve = writeResolver(forges, "pullRequest");
  const links = linkedSessions(db);
  async function refresh(sessions: string[], key: LinkKey) {
    for (let i = 0; i < sessions.length && !forges.stopped; i += 4) {
      await Promise.allSettled(
        sessions.slice(i, i + 4).map(async (session) => pullRequests.changed(session, key)),
      );
    }
  }
  async function item({
    number,
    ...destination
  }: { tool?: ToolWrite } & Pick<
    ParsedParams<"forge.merge">,
    "target" | "repository" | "login" | "number"
  >) {
    const { forge, repo, request } = await resolve(destination);
    function sessions(force: boolean) {
      const ids = links
        .all(forge.id, repo.host, repo.owner, repo.name, number, force ? -1 : 10)
        .map((row) => String(row.session_id));
      if (force) void refresh(ids, { forge: forge.id, repository: repo, number });
      return ids.slice(0, 10);
    }
    function summary(pull: UnlinkedPull, force: boolean) {
      return { pullRequest: { ...pull, sessions: sessions(force) } };
    }
    return { forge, repo, request, summary, sessions };
  }
  function requireStack(call: Pick<Call, "features">) {
    if (!call.features?.includes(forgeStackMergeFeature))
      throw new MethodError(errorCode.unsupported, "Stack merging is unavailable.");
  }
  return {
    "forge.previewStackMerge": async (
      params: ParsedParams<"forge.previewStackMerge">,
      call: Pick<Call, "features">,
    ) => {
      requireStack(call);
      const { forge, repo, request } = await resolve(params);
      return forge.previewStackMerge(repo, params.number, request);
    },
    "forge.mergeStack": async (
      { number, method, layers, ...destination }: ParsedParams<"forge.mergeStack">,
      call: Pick<Call, "features">,
    ) => {
      requireStack(call);
      const { forge, repo, request } = await resolve(destination);
      try {
        return await forge.mergeStack(repo, number, { method, layers }, request);
      } finally {
        forge.cache.invalidate(repo);
        for (const row of layers) {
          const ids = links
            .all(forge.id, repo.host, repo.owner, repo.name, row.number, -1)
            .map((link) => String(link.session_id));
          void refresh(ids, { forge: forge.id, repository: repo, number: row.number });
        }
      }
    },
    "forge.lineComment": async ({
      target,
      repository,
      login,
      number,
      ...input
    }: ParsedParams<"forge.lineComment">) => {
      const { forge, repo, request } = await resolve({ target, repository, login });
      return { comment: await forge.addLineComment(repo, number, input, request) };
    },
    "forge.reply": async (params: ParsedParams<"forge.reply">) => {
      const { forge, repo, request } = await resolve(params);
      return {
        comment: await forge.reply(repo, params.number, params.thread, params.body, request),
      };
    },
    "forge.review": async ({
      target,
      repository,
      login,
      tool,
      number,
      ...input
    }: ParsedParams<"forge.review"> & { tool?: ToolWrite }) => {
      const { forge, repo, request } = await resolve({ target, repository, login, tool });
      return { review: await forge.review(repo, number, input, request) };
    },
    "forge.resolveThread": async (params: ParsedParams<"forge.resolveThread">) => {
      const { forge, repo, request } = await resolve(params);
      return {
        thread: await forge.setThreadResolved(
          repo,
          params.number,
          params.thread,
          params.resolved,
          request,
        ),
      };
    },
    "forge.editPullRequest": async ({
      target,
      repository,
      login,
      number,
      ...input
    }: ParsedParams<"forge.editPullRequest">) => {
      const { forge, repo, request, summary } = await item({ target, repository, login, number });
      return summary(await forge.editPullRequest(repo, number, input, request), false);
    },
    "forge.requestReviews": async ({
      number,
      reviewers,
      teams,
      remove,
      ...destination
    }: ParsedParams<"forge.requestReviews">) => {
      const { forge, repo, request, sessions } = await item({ ...destination, number });
      const result = await forge.requestReviews(
        repo,
        number,
        { reviewers, teams, remove },
        request,
      );
      sessions(true);
      return result;
    },
    "forge.revertPullRequest": async ({
      target,
      repository,
      login,
      number,
      ...input
    }: ParsedParams<"forge.revertPullRequest">) => {
      const { forge, repo, request } = await resolve({ target, repository, login });
      return forge.revertPullRequest(repo, number, input, request);
    },
    "forge.setDraft": async (params: ParsedParams<"forge.setDraft">) => {
      const { forge, repo, request, summary } = await item(params);
      return summary(await forge.setDraft(repo, params.number, params.draft, request), true);
    },
    "forge.updateBranch": async (params: ParsedParams<"forge.updateBranch">) => {
      const { forge, repo, request } = await resolve(params);
      return forge.updateBranch(repo, params.number, params.expectedHead, request);
    },
    "forge.merge": async ({
      target,
      repository,
      login,
      tool,
      number,
      ...input
    }: ParsedParams<"forge.merge"> & { tool?: ToolWrite }) => {
      const { forge, repo, request, sessions } = await item({
        target,
        repository,
        login,
        tool,
        number,
      });
      const result = await forge.merge(repo, number, input, request);
      if (!request.signal.aborted) sessions(true);
      return result;
    },
    "forge.setAutoMerge": async ({
      target,
      repository,
      login,
      number,
      ...input
    }: ParsedParams<"forge.setAutoMerge">) => {
      const { forge, repo, request, sessions } = await item({ target, repository, login, number });
      const autoMerge = await forge.setAutoMerge(repo, number, input, request);
      if (!request.signal.aborted) sessions(true);
      return { autoMerge };
    },
    "forge.setPullRequestState": async (params: ParsedParams<"forge.setPullRequestState">) => {
      const { forge, repo, request, summary } = await item(params);
      return summary(
        await forge.setPullRequestState(repo, params.number, params.state, request),
        true,
      );
    },
  };
}
