import { LinkedItems } from "../links/LinkedItems";
import type { Session } from "../sessions/model";
import { MainPullRequest } from "./MainPullRequest";

export function PullRequestView({ session, branch }: { session: Session; branch?: string }) {
  return session.links ? (
    <LinkedItems session={session} counts={session.links} branch={branch} />
  ) : (
    <MainPullRequest session={session} branch={branch} />
  );
}
