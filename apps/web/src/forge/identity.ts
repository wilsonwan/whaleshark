import { failed, ok, type Outcome } from "../sessions";
import { repositoryKey } from "./navigation";
import type { ForgeSource, Reply, RoutedForge } from "./source";

type ItemReply = Reply<"issue" | "pullRequest" | "run">;
export type Verify = (refresh?: boolean) => Promise<Outcome<boolean>>;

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
    const { number, headCommit, base } = item.pullRequest;
    return async (refresh) => {
      const reply = await forge.pullRequest({ number, ...(refresh && { refresh }) });
      if (!reply.ok) return reply;
      return ok(
        repositoryKey(reply.value.repository) === repository &&
          reply.value.pullRequest.number === number &&
          reply.value.pullRequest.headCommit === headCommit &&
          reply.value.pullRequest.base === base,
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
  forge: RoutedForge,
  verify: Verify,
  active: () => boolean,
): ForgeSource {
  async function checked<T>(
    request: () => Promise<Outcome<T>>,
    refresh = false,
  ): Promise<Outcome<T>> {
    const changed = failed<T>("The repository or item changed. Refresh to continue.");
    const before = await verify(refresh);
    if (!before.ok) return before;
    if (!before.value || !active()) return changed;
    const result = await request();
    if (!active()) return changed;
    const after = await verify(refresh);
    if (!after.ok) return after;
    return after.value ? result : changed;
  }
  return {
    ...forge,
    choices: (p) => checked(() => forge.choices(p)),
    changedFiles: (p) =>
      forge.checksComparison && p.comparison
        ? forge.changedFiles(p)
        : checked(() => forge.changedFiles(p), true),
    fileDiff: (p) =>
      forge.checksComparison && p.comparison
        ? forge.fileDiff(p)
        : checked(() => forge.fileDiff(p), true),
    comments: (p) => checked(() => forge.comments(p)),
    comment: (p) => checked(() => forge.comment(p)),
    startText: (p) => checked(() => forge.startText(p)),
    log: (p) => checked(() => forge.log(p)),
    logSearch: (p) => checked(() => forge.logSearch(p)),
  };
}

export type Target = Reply<"issue" | "run" | "pullRequest"> | Pick<Reply<"issues">, "repository">;
export async function account(forge: ForgeSource, refresh: boolean) {
  const reply = await forge.account(refresh ? { refresh } : {});
  if (!reply.ok) return reply;
  const state = reply.value;
  if (state.state !== "signed-in") return failed<string>(state.message);
  return state.login.trim() && !/\p{Cc}/u.test(state.login) && Array.from(state.login).length <= 39
    ? ok(state.login)
    : failed<string>("Invalid sign-in. Load again.");
}

export async function inspect(
  forge: ForgeSource,
  target: Target,
  login: string,
  active: () => boolean,
  list?: () => ReturnType<ForgeSource["issues"]>,
  conflict = false,
) {
  const repo = repositoryKey(target.repository);
  const issue = "issue" in target ? target.issue : undefined;
  const run = "run" in target ? target.run : undefined;
  const pull = "pullRequest" in target ? target.pullRequest : undefined;
  const readPull = (number: number) => forge.pullRequest({ number, refresh: true });
  const [signed, refreshed] = await Promise.all([
    account(forge, true),
    conflict && pull ? readPull(pull.number) : undefined,
  ]);
  if (!signed.ok) return signed;
  if (!active() || signed.value !== login) return failed<never>("The sign-in changed. Load again.");
  const reply = pull
    ? (refreshed ?? (await readPull(pull.number)))
    : issue
      ? await forge.issue({ number: issue.number, refresh: true })
      : run
        ? await forge.run({ run: run.id, refresh: true })
        : await (list?.() ?? forge.issues({ limit: 1, refresh: true }));
  if (!reply.ok) return reply;
  const value = reply.value;
  if (
    repositoryKey(value.repository) !== repo ||
    ("pullRequest" in value && value.pullRequest.number !== pull?.number) ||
    ("issue" in value && value.issue.number !== issue?.number) ||
    ("run" in value && value.run.id !== run?.id)
  )
    return failed<never>("The repository or item changed. Load again.");
  return ok(value);
}
