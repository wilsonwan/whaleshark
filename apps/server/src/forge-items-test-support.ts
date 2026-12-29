/** Source for the `gh` stand-in: answers the `Items` query from the REST answers of one script. */
export const itemsSource = `
function itemOf(repo, number, json, checks, statuses) {
  if (!json.head) return { __typename: "Issue", number, title: json.title, url: json.html_url, state: json.state.toUpperCase() };
  const runs = checks.check_runs ?? [];
  const contexts = [
    ...runs.map(run => ({
      __typename: "CheckRun", name: run.name, status: run.status.toUpperCase(), conclusion: run.conclusion?.toUpperCase() ?? null,
      startedAt: run.started_at ?? null, completedAt: run.completed_at ?? null, url: run.html_url ?? null, detailsUrl: run.details_url ?? null,
      checkSuite: { app: run.app ?? null },
    })),
    ...(statuses.statuses ?? []).map(status => ({
      __typename: "StatusContext", context: status.context, state: status.state.toUpperCase(),
      createdAt: status.updated_at ?? null, targetUrl: status.target_url ?? null,
    })),
  ];
  const count = type => Object.entries(Object.groupBy(contexts.filter(c => c.__typename === type), c => c.conclusion ?? c.status ?? c.state))
    .map(([state, items]) => ({ state, count: items.length }));
  return {
    __typename: "PullRequest", number, title: json.title, url: json.html_url,
    state: json.merged_at ? "MERGED" : json.state.toUpperCase(), isDraft: json.draft,
    headRefName: json.head.ref, headRefOid: json.head.sha, baseRefName: json.base.ref,
    isCrossRepository: json.head.repo?.full_name?.toLowerCase() !== repo.toLowerCase(),
    reviewDecision: null, mergeStateStatus: "UNKNOWN", reviewRequests: { nodes: [] }, stack: null,
    autoMergeRequest: null, isInMergeQueue: false,
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: {
      nodes: contexts.slice(0, 100), checkRunCountsByState: count("CheckRun"), statusContextCountsByState: count("StatusContext"),
    } } } }] },
    ...json.graph,
  };
}
function itemsAnswer(variables, find, fallback) {
  const data = { viewer: { login: "ada" } };
  const errors = [];
  let wait;
  for (let i = 0; "o" + i in variables; i++) {
    const repo = variables["o" + i] + "/" + variables["n" + i];
    const number = variables["i" + i];
    const answer = find("repos/" + repo + "/pulls/" + number) ?? find("repos/" + repo + "/issues/" + number)
      ?? (fallback.code || fallback.status >= 400 ? fallback : { status: 404 });
    wait ??= answer.wait;
    if (answer.status === 404) {
      errors.push({ type: "NOT_FOUND", path: ["item" + i, "issueOrPullRequest"], message: "Could not resolve" });
      data["item" + i] = { issueOrPullRequest: null };
    } else if (answer.json === undefined || answer.code || answer.status >= 400) return answer;
    else {
      const commit = "repos/" + repo + "/commits/" + answer.json.head?.sha;
      const checks = kind => {
        const pages = [];
        for (let page = 1; ; page++) {
          const json = find(commit + "/" + kind + "?per_page=100&page=" + page)?.json;
          if (!json) break;
          pages.push(json);
        }
        return { check_runs: pages.flatMap(page => page.check_runs ?? []), statuses: pages.flatMap(page => page.statuses ?? []) };
      };
      data["item" + i] = { issueOrPullRequest: itemOf(repo, number, answer.json, checks("check-runs"), checks("status")) };
    }
  }
  return { wait, json: { data, ...(errors.length && { errors }) }, status: 200, ...(errors.length && { code: 1 }) };
}
`;
