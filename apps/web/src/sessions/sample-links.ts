import type { SessionLinks, SessionPullLink } from "@whaleshark/protocol";

const repository = { forge: "github", host: "github.com", owner: "sample", name: "whaleshark" };
const minute = 60_000;

function pull(
  number: number,
  title: string,
  start: number,
  fields: Partial<SessionPullLink>,
): SessionPullLink {
  return {
    repository,
    number,
    title,
    url: `https://github.com/sample/whaleshark/pull/${number}`,
    linkedBy: "created",
    linkedAt: start - number * minute,
    checkedAt: start - minute,
    state: "open",
    head: `tunnel-${number}`,
    base: "main",
    urgency: "open",
    checks: { summary: "passed", counts: { passed: 4, failed: 0, pending: 0, skipped: 0 } },
    conflict: false,
    review: null,
    reviewRequested: false,
    ready: false,
    stack: null,
    watch: null,
    main: false,
    ...fields,
  };
}

/** A stack of two, one more pull request, a merged one, and the issue the session started from. */
export function sampleLinks(start: number): SessionLinks {
  const id = "sample/100";
  return {
    pulls: [
      pull(100, "Reconnect the tunnel", start, {
        main: true,
        base: "develop",
        urgency: "running",
        checks: { summary: "pending", counts: { passed: 1, failed: 0, pending: 1, skipped: 0 } },
        stack: { id, position: 1, size: 2 },
        watch: {
          on: true,
          state: "on",
          by: "person",
          since: start - 5 * minute,
          wakes: 0,
          pending: 0,
          lastWakeAt: null,
        },
      }),
      pull(102, "Show the tunnel's state in the status bar", start, {
        base: "tunnel-100",
        urgency: "failed",
        checks: { summary: "failed", counts: { passed: 3, failed: 1, pending: 0, skipped: 0 } },
        stack: { id, position: 2, size: 2 },
      }),
      pull(97, "Keep the SSH key prompt on top", start, {
        urgency: "attention",
        review: "approved",
        ready: true,
      }),
      pull(91, "Log why a tunnel closed", start, { state: "merged", urgency: "done" }),
    ],
    issues: [
      {
        repository,
        number: 88,
        title: "The tunnel stays down after the laptop wakes",
        url: "https://github.com/sample/whaleshark/issues/88",
        linkedBy: "started",
        linkedAt: start - 90 * minute,
        checkedAt: start - minute,
        state: "open",
      },
    ],
    stacks: [{ id, repository, base: "develop", size: 2, pulls: [100, 102] }],
  };
}
