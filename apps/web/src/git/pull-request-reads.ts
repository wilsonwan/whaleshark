import { diagnostic, type PullRequestState } from "./publish";
import type { GitSource } from "./source";

type Reason = "directory" | "show" | "automatic" | "retry" | "force";
type Request = { local: boolean; refresh: boolean; force: boolean; account: boolean };

export function pullRequestReads(
  source: GitSource,
  session: string,
  current: () => PullRequestState,
  update: (change: Partial<PullRequestState>) => void,
) {
  let running = false;
  let next: Request | null = null;
  let revision = 0;
  const machine = source.machine();

  async function read(request: Request) {
    const started = revision;
    const connection = source.connection();
    const valid = () =>
      started === revision && source.machine() === machine && source.connection() === connection;
    let { reading } = current();
    if (request.local || !reading || (!reading.repository && !reading.pullRequest)) {
      const result = await source.getPullRequest(session);
      if (!valid()) return;
      if (!result.ok) {
        update({ readError: diagnostic(result.failure.message), account: null });
        return;
      }
      reading = result.value;
      if (!request.refresh) {
        const { account, readError } = current();
        update({
          reading,
          readError:
            reading.repository && !account
              ? (readError ?? "Check your GitHub account to publish.")
              : null,
        });
        return;
      }
      update({ reading, readError: null });
    }
    if (!reading.repository && !reading.pullRequest) {
      update({ account: null });
      return;
    }
    const refreshed = await source.refreshPullRequest(session, request.force);
    if (!valid()) return;
    const readError = refreshed.ok ? null : diagnostic(refreshed.failure.message);
    if (refreshed.ok) reading = refreshed.value;
    if (!reading.repository) {
      update({ reading, account: null, readError });
      return;
    }
    update({ reading, readError });
    const account = await source.account(request.account);
    if (!valid()) return;
    update({
      account: account.ok ? account.value : null,
      readError: account.ok ? readError : diagnostic(account.failure.message),
    });
  }

  async function drain() {
    running = true;
    while (next) {
      const request = next;
      next = null;
      await read(request);
    }
    running = false;
  }

  return {
    request(reason: Reason) {
      if (source.connection() === null || source.machine() !== machine) return;
      next ??= { local: false, refresh: false, force: false, account: false };
      next.local ||= reason === "directory" || reason === "show" || reason === "retry";
      next.refresh ||= reason !== "directory";
      next.force ||= reason === "force";
      next.account ||= reason === "retry";
      if (!running) void drain();
    },
    invalidate(keepQueued = false) {
      revision++;
      if (!keepQueued) next = null;
    },
  };
}
