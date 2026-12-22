import type { GivenSecrets } from "./given-secrets.ts";
import type { NewIssueLink, NewPullLink } from "./link-store.ts";

const maxTitle = 300;
const maxCheckName = 200;

function cleaner(secrets: GivenSecrets) {
  return {
    text: (value: string, max: number) => {
      const cut = Array.from(value).length >= max;
      return Array.from(secrets.scrub(value, { cut })).slice(0, max).join("");
    },
    address: (url: string | null) => (url !== null && secrets.contains(url) ? null : url),
  };
}

/** Branch names stay as they are, because links are matched to checkouts by them. */
export function cleanPull(link: NewPullLink, secrets: GivenSecrets): NewPullLink {
  if (!secrets.hasValues) return link;
  const { text, address } = cleaner(secrets);
  const { pullRequest } = link;
  const { checks } = pullRequest;
  return {
    ...link,
    pullRequest: {
      ...pullRequest,
      title: text(pullRequest.title, maxTitle),
      url: address(pullRequest.url),
      checks: {
        ...checks,
        items: checks.items.map(({ run, job, ...check }) => ({
          ...check,
          name: text(check.name, maxCheckName),
          url: address(check.url),
          ...(run && job && !secrets.contains(run) && !secrets.contains(job) && { run, job }),
        })),
      },
    },
  };
}

export function cleanIssue(issue: NewIssueLink, secrets: GivenSecrets): NewIssueLink {
  if (!secrets.hasValues) return issue;
  const { text, address } = cleaner(secrets);
  return { ...issue, title: text(issue.title, maxTitle), url: address(issue.url) };
}
