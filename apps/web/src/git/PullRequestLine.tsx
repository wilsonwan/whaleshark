import { showToolsTab } from "../shell";
import { ChecksLabel } from "./ChecksLabel";
import { plainText } from "./paths";
import type { LinkedPullRequest } from "./source";

/** The pull request of the branch with its checks, which opens the tab that has the rest. */
export function PullRequestLine({ link }: { link: LinkedPullRequest }) {
  return (
    <button
      type="button"
      onClick={() => showToolsTab("pull-request")}
      className="-mx-2 flex flex-col items-start gap-0.5 rounded-row px-2 py-1.5 text-left text-small hover:bg-hover"
    >
      <span className="max-w-full truncate">
        <span className="text-muted">#{link.number}</span> {plainText(link.title)}
      </span>
      <span className="text-muted">
        <ChecksLabel checks={link.checks} />
      </span>
    </button>
  );
}
