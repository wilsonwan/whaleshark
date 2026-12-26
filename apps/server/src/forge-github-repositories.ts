import {
  errorCode,
  maxListedRepositories,
  type ListedRepository,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import type { ForgeRequest } from "./forge.ts";
import { record, text, unreadable, validName, validOwner } from "./forge-github-fields.ts";
import { MinuteCache, type GhRunner } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

/** The most GitHub puts on one page of this list. */
const pageSize = 100;
const pagesAtOnce = 3;
const maxPagesSearched = 20;

interface Page {
  repositories: ListedRepository[];
  last: boolean;
}

function repositoryOf(value: unknown, scrub?: ForgeRequest["scrub"]): ListedRepository | null {
  const { name, owner, description, private: hidden } = record(value);
  const { login } = record(owner);
  if (typeof name !== "string" || typeof login !== "string" || typeof hidden !== "boolean")
    throw unreadable();
  if (!validOwner(login) || !validName(name)) return null;
  return {
    owner: login,
    name,
    private: hidden,
    description: description === null ? "" : text(description, 300, false, scrub),
  };
}

function pageOf(json: unknown, scrub?: ForgeRequest["scrub"]): Page {
  if (!Array.isArray(json) || json.length > pageSize) throw unreadable();
  return {
    repositories: json.map((item) => repositoryOf(item, scrub)).filter((item) => item !== null),
    last: json.length < pageSize,
  };
}

const nameOf = ({ owner, name }: ListedRepository) => `${owner}/${name}`.toLowerCase();

/** The matches in their own order, those with every word in their name first. */
function matching(repositories: readonly ListedRepository[], query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const holds = (text: string) => words.every((word) => text.includes(word));
  const byName = repositories.filter((item) => holds(nameOf(item)));
  const byText = repositories.filter(
    (item) => !holds(nameOf(item)) && holds(`${nameOf(item)} ${item.description.toLowerCase()}`),
  );
  return [...byName, ...byText];
}

export class GitHubRepositories {
  #runner: GhRunner;
  #clock: SessionClock;
  #pages = new Map<number, MinuteCache<Page>>();

  constructor(runner: GhRunner, clock: SessionClock) {
    this.#runner = runner;
    this.#clock = clock;
  }

  clear() {
    this.#pages.clear();
  }

  async read(
    { owner, name }: ParsedParams<"forge.repository">,
    request: ForgeRequest,
  ): Promise<Result<"forge.repository">> {
    const path = `repos/${owner}/${name}`;
    const repository = await this.#runner.api(request, "readRepository", path, (json) =>
      repositoryOf(json, request.scrub),
    );
    if (!repository) throw unreadable();
    return { repository };
  }

  async list(
    { query, cursor, refresh }: ParsedParams<"forge.repositories">,
    request: ForgeRequest,
  ): Promise<Result<"forge.repositories">> {
    if (refresh) this.clear();
    if (query?.trim()) return this.#search(query, request);
    const number = cursor === undefined ? 1 : Number(cursor);
    if (cursor !== undefined && !/^[1-9]\d{0,4}$/.test(cursor))
      throw new MethodError(errorCode.invalidParams, "There is no such page. Load the list again.");
    const { repositories, last } = await this.#page(number, request);
    return { repositories, next: last ? null : String(number + 1), complete: true };
  }

  async #search(query: string, request: ForgeRequest) {
    const all: ListedRepository[] = [];
    let last = false;
    for (let from = 1; !last && from <= maxPagesSearched;) {
      const count = from === 1 ? 1 : Math.min(pagesAtOnce, maxPagesSearched - from + 1);
      const pages = await Promise.all(
        Array.from({ length: count }, (_, index) => this.#page(from + index, request)),
      );
      all.push(...pages.flatMap((page) => page.repositories));
      last = pages.some((page) => page.last);
      from += count;
    }
    // The list moves up by one when someone pushes between two reads, which repeats a repository.
    const distinct = [...new Map(all.map((item) => [nameOf(item), item])).values()];
    const found = matching(distinct, query);
    return {
      repositories: found.slice(0, maxListedRepositories),
      next: null,
      complete: last && found.length <= maxListedRepositories,
    };
  }

  #page(number: number, request: ForgeRequest): Promise<Page> {
    let cache = this.#pages.get(number);
    if (!cache) this.#pages.set(number, (cache = new MinuteCache()));
    const query = new URLSearchParams({
      sort: "pushed",
      direction: "desc",
      per_page: String(pageSize),
      page: String(number),
    });
    return cache.get(this.#clock, request.signal, (signal) =>
      this.#runner.api({ ...request, signal }, "listRepositories", `user/repos?${query}`, (json) =>
        pageOf(json, request.scrub),
      ),
    );
  }
}

const ownersQuery = `query RepositoryOwners($after: String) {
  viewer {
    login
    organizations(first: 100, after: $after) {
      nodes { login viewerCanCreateRepositories }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

function ownerLogin(value: unknown) {
  const { login } = record(value);
  if (typeof login !== "string" || !validOwner(login)) throw unreadable();
  return login;
}

export async function repositoryOwners(runner: GhRunner, request: ForgeRequest) {
  const owners: { login: string }[] = [];
  let after: string | null = null;
  do {
    const result: unknown = await runner.api(
      request,
      "repositoryOwners",
      "graphql",
      (json) => json,
      {
        query: ownersQuery,
        variables: { after },
      },
    );
    const viewer = record(record(record(result).data).viewer);
    const login = ownerLogin(viewer);
    if (!owners.length) owners.push({ login });
    if (owners[0]?.login !== login) throw unreadable();
    const { nodes, pageInfo } = record(viewer.organizations);
    if (!Array.isArray(nodes)) throw unreadable();
    for (const node of nodes) {
      if (record(node).viewerCanCreateRepositories === true)
        owners.push({ login: ownerLogin(node) });
    }
    const { hasNextPage, endCursor } = record(pageInfo);
    if (hasNextPage === false) break;
    if (typeof endCursor !== "string" || !endCursor || endCursor === after) throw unreadable();
    after = endCursor;
  } while (after);
  return { owners };
}
