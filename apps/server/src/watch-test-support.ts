import type { DatabaseSync } from "node:sqlite";
import { connection, date, pull, repo } from "./forge-read-test-support.ts";
import { LinkStore } from "./link-store.ts";
import { sha } from "./pull-request-test-support.ts";
import { getWatch } from "./watch-state.ts";

export function watchIn(db: DatabaseSync, session: string) {
  const [link] = new LinkStore(db).pulls(session);
  return link && getWatch(db, link.id);
}

export const failedRun = {
  __typename: "CheckRun",
  id: "check",
  name: "build-linux",
  status: "COMPLETED",
  conclusion: "FAILURE",
  completedAt: date,
  checkSuite: { app: { slug: "github-actions" } },
  url: "https://github.com/acme/widget/actions/runs/97/job/23",
  detailsUrl: null,
};
export const failedStatus = {
  __typename: "StatusContext",
  id: "status",
  context: "publish",
  state: "ERROR",
  createdAt: date,
  targetUrl: null,
};
export function state(checks: object[] = [], fields: object = {}, extra: object = {}) {
  const contexts = {
    ...connection(checks),
    checkRunCountsByState: [{ state: "FAILURE", count: checks.length }],
    statusContextCountsByState: [],
    ...extra,
  };
  return repo({
    nameWithOwner: "acme/widget",
    pullRequest: {
      ...pull,
      comments: connection(),
      reviews: connection(),
      commits: connection([{ commit: { oid: sha, statusCheckRollup: { contexts } } }]),
      ...fields,
    },
  });
}
