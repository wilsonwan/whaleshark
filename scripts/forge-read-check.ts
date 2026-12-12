import type { Forge } from "../apps/server/src/forge.ts";
import { MethodError } from "../apps/server/src/method-error.ts";
import { methods } from "../packages/protocol/src/index.ts";

export async function checkForgeReads(
  forge: Forge,
  args: string[],
  print: (line: string) => void,
  clock: { now(): number } = Date,
) {
  const [name, issue, pull, id] = args;
  const target = { project: "check" };
  const repository = forge.repositoryOf("https://github.com/" + name);
  const issueParams = methods["forge.issue"].params.safeParse({ target, number: Number(issue) });
  const pullParams = methods["forge.pullRequest"].params.safeParse({
    target,
    number: Number(pull),
  });
  const comment = methods["forge.comment"].params.safeParse({ target, id });
  if (
    args.length !== 4 ||
    !repository ||
    !issueParams.success ||
    !pullParams.success ||
    !comment.success
  ) {
    print("invalid_params");
    return false;
  }
  const request = () => ({ startedAt: clock.now(), signal: new AbortController().signal });
  const issueNumber = issueParams.data.number;
  const pullNumber = pullParams.data.number;
  const reads = {
    issues: async () => (await forge.listIssues(repository, {}, null, 30, request())).items.length,
    issue: async () => (await forge.readIssue(repository, issueNumber, request())).comments,
    pullRequests: async () =>
      (await forge.listPullRequests(repository, {}, null, 30, request())).items.length,
    pullRequest: async () =>
      (await forge.readPullRequestFull(repository, pullNumber, request())).commitsTotal,
    comments: async () =>
      (await forge.listComments(repository, issueNumber, null, request())).items.length,
    comment: async () =>
      Array.from((await forge.readComment(repository, comment.data.id, request())).body).length,
    choices: async () => {
      const { labels, milestones, assignable } = await forge.listChoices(repository, request());
      return labels.items.length + milestones.items.length + assignable.items.length;
    },
  };
  let ok = true;
  for (const [method, read] of Object.entries(reads)) {
    try {
      const account = await forge.account(request());
      if (account.state !== "signed-in") {
        print(
          method +
            " " +
            (account.state === "unavailable" ? "forge_unavailable" : "forge_signed_out"),
        );
        return false;
      }
      print(method + " ok " + (await read()));
    } catch (error) {
      const code = error instanceof MethodError ? error.code : "forge_failed";
      print(method + " " + code);
      if (code === "forge_rate_limited") return false;
      ok = false;
    }
  }
  return ok;
}
