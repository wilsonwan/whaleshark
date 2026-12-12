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
    const valid = () =>
      started === revision && source.machine() === machine && source.connection() !== null;
    let { reading } = current();
    if (request.local || !reading || (!reading.repository && !reading.pullRequest)) {
      const result = await source.getPullRequest(session);
      if (!valid()) return;
      if (!result.ok) {
        update({ readError: diagnostic(result.failure.message), account: null });
        return;
      }
      reading = result.value;
      update({ reading, readError: null });
    }
    if (!request.refresh) return;
    if (!reading.repository && !reading.pullRequest) {
      update({ account: null });
      return;
    }
    let accountError: string | null = null;
    if (reading.repository) {
      const result = await source.account(request.account);
      if (!valid()) return;
      if (!result.ok) accountError = diagnostic(result.failure.message);
      update({ account: result.ok ? result.value : null, readError: accountError });
    }
    const result = await source.refreshPullRequest(session, request.force);
    if (!valid()) return;
    if (!result.ok) {
      update({ readError: accountError ?? diagnostic(result.failure.message) });
      return;
    }
    update({ reading: result.value, readError: accountError });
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
