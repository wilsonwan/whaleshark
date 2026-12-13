import { failed, ok, type Outcome } from "../sessions/project-actions";
import { repositoryKey } from "./navigation";
import type { ForgeSource, Reply } from "./source";

type ItemReply = Reply<"issue" | "pullRequest" | "run">;
export type Verify = () => Promise<Outcome<boolean>>;

export function verifyItem(forge: ForgeSource, item: ItemReply): Verify {
  const repository = repositoryKey(item.repository);
  if ("run" in item) {
    const { id, headCommit, attempt } = item.run;
    return async () => {
      const reply = await forge.run({ run: id });
      if (!reply.ok) return reply;
      const { run } = reply.value;
      return ok(
        repositoryKey(reply.value.repository) === repository &&
          run.id === id &&
          run.headCommit === headCommit &&
          run.attempt === attempt,
      );
    };
  }
  if ("pullRequest" in item) {
    const { number, headCommit } = item.pullRequest;
    return async () => {
      const reply = await forge.pullRequest({ number });
      if (!reply.ok) return reply;
      return ok(
        repositoryKey(reply.value.repository) === repository &&
          reply.value.pullRequest.number === number &&
          reply.value.pullRequest.headCommit === headCommit,
      );
    };
  }
  const { number } = item.issue;
  return async () => {
    const reply = await forge.issue({ number });
    if (!reply.ok) return reply;
    return ok(
      repositoryKey(reply.value.repository) === repository && reply.value.issue.number === number,
    );
  };
}

export function checkedSource(
  forge: ForgeSource,
  verify: Verify,
  active: () => boolean,
): ForgeSource {
  async function checked<T>(request: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
    const changed = failed<T>("The repository or item changed. Refresh to continue.");
    const before = await verify();
    if (!before.ok) return before;
    if (!before.value || !active()) return changed;
    const result = await request();
    if (!active()) return changed;
    const after = await verify();
    if (!after.ok) return after;
    return after.value ? result : changed;
  }
  return {
    ...forge,
    changedFiles: (p) => checked(() => forge.changedFiles(p)),
    fileDiff: (p) => checked(() => forge.fileDiff(p)),
    comments: (p) => checked(() => forge.comments(p)),
    comment: (p) => checked(() => forge.comment(p)),
    startText: (p) => checked(() => forge.startText(p)),
    log: (p) => checked(() => forge.log(p)),
    logSearch: (p) => checked(() => forge.logSearch(p)),
  };
}
