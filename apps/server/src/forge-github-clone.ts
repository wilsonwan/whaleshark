import { errorCode } from "@whaleshark/protocol";
import type { CloneWay, CloneWays } from "./clone-ways.ts";
import type { ForgeRequest } from "./forge.ts";
import type { GitHub } from "./forge-github.ts";
import { MethodError } from "./method-error.ts";

const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;

/**
 * Lets Git ask GitHub's tool for the sign-in, for one command only. The empty value drops the
 * person's own helpers for it, so that none of them saves what the tool gives.
 */
export function signInOptions(command: string) {
  const helper = "credential.https://github.com.helper=";
  return ["-c", helper, "-c", `${helper}!${quoted(command)} auth git-credential`];
}

/**
 * The ways to clone a repository on GitHub that an HTTPS address names: over SSH where the person
 * set GitHub's tool to it, with the tool's sign-in, and as Git is set up.
 */
export function gitHubCloneWays(gitHub: GitHub, request: () => ForgeRequest): CloneWays {
  const overHttps = (url: string) => (url.startsWith("https:") ? gitHub.repositoryOf(url) : null);
  return {
    async of(url) {
      const plain: CloneWay = { url, options: [] };
      const repository = overHttps(url);
      if (!repository) return [plain];
      const tool = await gitHub.cloneTool(request());
      if (!tool) return [plain];
      const ways = [{ url, options: signInOptions(tool.command) }, plain];
      if (tool.protocol === "ssh")
        ways.unshift({
          url: `git@github.com:${repository.owner}/${repository.name}.git`,
          options: [],
        });
      return ways;
    },
    async refusal(url) {
      if (!overHttps(url)) return undefined;
      const account = await gitHub.account(request(), true).catch((error: unknown) => {
        if (error instanceof MethodError && error.code === errorCode.forgeRateLimited) throw error;
        return undefined;
      });
      return account?.state === "signed-in"
        ? new MethodError(
            errorCode.notFound,
            `There is no such repository on GitHub, or ${account.login} may not see it.`,
          )
        : new MethodError(
            errorCode.authenticationFailed,
            "There is no such public repository on GitHub. If it is private, sign in to GitHub first.",
          );
    },
  };
}
