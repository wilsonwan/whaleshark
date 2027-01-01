import { gitPushParamsSchema, gitTargetParamsSchema, gitPushResultSchema } from "./git.ts";
import { z } from "zod";
import { cloneAddress } from "./clones.ts";
import { entityIdSchema } from "./directory.ts";
import { boundedText } from "./messages.ts";
import { codePointsUpTo } from "./worktrees.ts";

export const gitHubRepositoriesFeature = "github-repositories";

/** The most repositories one page or one search gives. */
export const maxListedRepositories = 100;

const owner = z
  .string()
  .max(39)
  .regex(/^[a-zA-Z0-9](?:-?[a-zA-Z0-9])*$/);
const name = z
  .string()
  .regex(/^[a-zA-Z0-9._-]{1,100}$/)
  .refine((value) => value !== "." && value !== "..");

export function conversationGitLink(href: string) {
  const match =
    /^https:\/\/(?:www\.)?github\.com(?::443)?\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(
      href,
    );
  if (!match) return null;
  const [, login, repo, kind, id] = match;
  if (!login || !repo || !id || !owner.safeParse(login).success || !name.safeParse(repo).success)
    return null;
  const repository = { owner: login, name: repo };
  if (kind === "commit" && /^[0-9a-f]{7,64}$/i.test(id))
    return { kind, repository, lookup: id.toLowerCase() } as const;
  if (kind === "pull" && /^\d+$/.test(id) && Number(id) > 0 && Number(id) <= 2147483647)
    return { kind, repository, number: Number(id) } as const;
  return null;
}

export const listedRepositorySchema = z.object({
  owner,
  name,
  private: z.boolean(),
  /** Empty when it has none. */
  description: codePointsUpTo(300),
});

export type ListedRepository = z.output<typeof listedRepositorySchema>;

const projectRepositorySchema = z.object({ project: entityIdSchema, owner, name });

export type ProjectRepository = z.output<typeof projectRepositorySchema>;

export const gitHubRepositoryMethods = {
  "git.repositoryOwners": {
    params: gitTargetParamsSchema,
    result: z.object({ owners: z.array(z.object({ login: owner })).min(1) }),
  },
  "git.putOnGitHub": {
    params: gitTargetParamsSchema.extend({
      owner,
      name,
      private: z.boolean(),
      checkout: gitPushParamsSchema.shape.checkout,
    }),
    result: gitPushResultSchema,
  },
  /**
    The repositories the GitHub account of the server's computer owns or works on, last pushed to
    first. With `query`, those whose owner, name or description hold each of its words, also ones
    on later pages. Fails with `forge_signed_out` or `forge_unavailable` without an account.
  */
  "forge.repositories": {
    params: z.object({
      forge: z.literal("github"),
      query: boundedText(256).optional(),
      /** The `next` of the page before. Not with `query`. */
      cursor: boundedText(512).optional(),
      /** Reads them from GitHub again, not from the last minute's answer. */
      refresh: z.boolean().optional(),
    }),
    result: z.object({
      repositories: z.array(listedRepositorySchema).max(maxListedRepositories),
      next: boundedText(512).nullable(),
      /** False when a search left out some it found, or did not look at all of them. */
      complete: z.boolean(),
    }),
  },
  /** The projects whose folder is a clone of a repository on GitHub. It asks GitHub nothing. */
  "projects.repositories": {
    params: z.object({}),
    result: z.object({ projects: z.array(projectRepositorySchema) }),
  },
};

/** What a text a person gives names: a repository to clone. */
export interface RepositoryAddress {
  /** What Git clones. */
  url: string;
  /** How a person reads it: `owner/name` on GitHub, else the address. */
  label: string;
  /** What its folder is called, unless the person says otherwise. Empty when it gives no name. */
  folder: string;
  gitHub: { owner: string; name: string } | null;
}

/** The first parts of addresses on github.com that name a page of GitHub, not an owner. */
const gitHubPages = new Set([
  "about",
  "apps",
  "collections",
  "contact",
  "customer-stories",
  "enterprise",
  "explore",
  "features",
  "issues",
  "login",
  "marketplace",
  "new",
  "notifications",
  "orgs",
  "pricing",
  "pulls",
  "search",
  "security",
  "settings",
  "signup",
  "site",
  "sponsors",
  "stars",
  "topics",
  "trending",
  "users",
]);

function gitHubRepository(ownerPart: string | undefined, namePart: string | undefined) {
  const found = { owner: ownerPart ?? "", name: (namePart ?? "").replace(/\.git$/, "") };
  return owner.safeParse(found.owner).success && name.safeParse(found.name).success ? found : null;
}

function onGitHub(repository: { owner: string; name: string }, url?: string): RepositoryAddress {
  const label = `${repository.owner}/${repository.name}`;
  return {
    url: url ?? `https://github.com/${label}.git`,
    label,
    folder: repository.name,
    gitHub: repository,
  };
}

const webAddress = /^(?:https?:\/\/)?(?:www\.)?github\.com(?:\/|$)([^?#]*)/i;
const sshAddress =
  /^(?:ssh:\/\/)?git@(?:github\.com|ssh\.github\.com:443)[:/]([^/]+)\/([^/]+)\/?$/i;
const withoutScheme = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[^/]/i;

/**
 * Reads the repository a text names: `owner/name`, any address on github.com below one, or an
 * address Git clones. Null for a text that names none, such as words to search for, and an error
 * for people where it is an address that cannot be used.
 */
export function repositoryAddress(text: string): RepositoryAddress | { error: string } | null {
  const given = text.trim();
  const web = webAddress.exec(given);
  if (web) {
    const [first, second] = web[1]!.split("/");
    const found = gitHubPages.has(first!.toLowerCase()) ? null : gitHubRepository(first, second);
    return found ? onGitHub(found) : { error: "This GitHub address does not name a repository." };
  }
  const short = given.split("/");
  const found = short.length === 2 ? gitHubRepository(short[0], short[1]) : null;
  if (found) return onGitHub(found);
  const ssh = sshAddress.exec(given);
  const overSsh = ssh && gitHubRepository(ssh[1], ssh[2]);
  if (overSsh) return onGitHub(overSsh, given);
  const url = withoutScheme.test(given) ? `https://${given}` : given;
  const address = cloneAddress(url);
  if ("path" in address)
    return { url, label: url, folder: cloneFolderName(address.path), gitHub: null };
  return /:\/\/|@.*:|^[~./]|^[a-z]:\\/i.test(given) ? address : null;
}

/** The name of the folder Git itself would make for a repository's path. */
export function cloneFolderName(path: string) {
  return path
    .replace(/\/+$/, "")
    .split("/")
    .at(-1)!
    .replace(/\.git$/, "");
}

/** Whether two names on GitHub are the same repository. */
export function sameRepository(
  a: { owner: string; name: string },
  b: { owner: string; name: string },
) {
  return (
    a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase()
  );
}
