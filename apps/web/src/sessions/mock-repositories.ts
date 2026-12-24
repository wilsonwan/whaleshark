import {
  errorCode,
  maxListedRepositories,
  repositoryAddress,
  type Clone,
  type ListedRepository,
  type Params,
  type ProjectRepository,
  type Result,
} from "@whaleshark/protocol";
import { failed, ok, type Outcome } from "./project-actions";

export interface MockRepositories {
  account?: "signed-in" | "signed-out" | "unavailable" | "failed";
  repositories?: readonly ListedRepository[];
  /** Repositories of others, which only a lookup finds. */
  others?: readonly ListedRepository[];
  /** The repositories that are projects already. */
  projects?: readonly ProjectRepository[];
  pageSize?: number;
}

const sample = (
  owner: string,
  name: string,
  description: string,
  isPrivate = false,
): ListedRepository => ({ owner, name, private: isPrivate, description });

export const sampleRepositories: readonly ListedRepository[] = [
  sample("sample", "tide-tables", "Tide tables for small harbours"),
  sample("sample", "harbour-notes", "Notes and drawings of the harbour", true),
  sample("sample-reef", "coral-map", "A map of the reef, updated every week"),
  sample("sample-reef", "lantern", "", true),
  sample("sample", "paper-boats", "Folding patterns for paper boats"),
  sample("sample-friend", "weather-kite", "Weather readings from a kite"),
];

const refusals = {
  "signed-out": () =>
    failed<never>("This computer is not signed in to GitHub.", errorCode.forgeSignedOut),
  unavailable: () =>
    failed<never>("GitHub's tool is not on this computer.", errorCode.forgeUnavailable),
  failed: () => failed<never>("GitHub could not be reached.", errorCode.forgeFailed),
};

export function mockRepositories(
  {
    account = "signed-in",
    repositories = sampleRepositories,
    others = [],
    projects = [],
    pageSize = maxListedRepositories,
  }: MockRepositories = {},
  clones: () => readonly Clone[] = () => [],
) {
  const cloned = () =>
    clones().flatMap((job) => {
      const address = repositoryAddress(job.url);
      return job.state === "done" && address && "gitHub" in address && address.gitHub
        ? [{ project: job.project, ...address.gitHub }]
        : [];
    });
  return {
    listRepositories({
      query,
      cursor,
    }: Omit<Params<"forge.repositories">, "forge">): Promise<
      Outcome<Result<"forge.repositories">>
    > {
      if (account !== "signed-in") return Promise.resolve(refusals[account]());
      if (query !== undefined) {
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        const found = repositories.filter(({ owner, name, description }) =>
          words.every((word) => `${owner}/${name} ${description}`.toLowerCase().includes(word)),
        );
        return Promise.resolve(ok({ repositories: found, next: null, complete: true }));
      }
      const start = Number(cursor ?? 0);
      const end = start + pageSize;
      return Promise.resolve(
        ok({
          repositories: repositories.slice(start, end),
          next: end < repositories.length ? String(end) : null,
          complete: true,
        }),
      );
    },
    async readRepository(wanted: {
      owner: string;
      name: string;
    }): Promise<Outcome<ListedRepository>> {
      if (account !== "signed-in") return refusals[account]();
      const labelOf = ({ owner, name }: typeof wanted) => `${owner}/${name}`.toLowerCase();
      const found = [...repositories, ...others].find((one) => labelOf(one) === labelOf(wanted));
      return found
        ? ok(found)
        : failed(
            "GitHub has no such repository, or this sign-in cannot see it.",
            errorCode.notFound,
          );
    },
    projectRepositories: (): Promise<Outcome<readonly ProjectRepository[]>> =>
      Promise.resolve(ok([...projects, ...cloned()])),
  };
}
