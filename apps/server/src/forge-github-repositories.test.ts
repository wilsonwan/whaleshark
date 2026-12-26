import { methods } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { standIn, token } from "./forge-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30_000 });

const page = (number: number) =>
  `user/repos?sort=pushed&direction=desc&per_page=100&page=${number}`;
const listed = (name: string, change: object = {}) => ({
  name,
  owner: { login: "acme" },
  private: false,
  description: null,
  ...change,
});
const many = (from: number) =>
  Array.from({ length: 100 }, (_, index) => listed(`plain-${from + index}`));
const names = (result: { repositories: { name: string }[] }) =>
  result.repositories.map(({ name }) => name);

test("the list keeps GitHub's order, gives the next page and drops what no client could clone", async () => {
  const gh = standIn(root);
  gh.answer(
    { json: [] },
    {
      [page(1)]: {
        json: [
          listed("tides", { private: true, description: `Uses ${token}` }),
          listed("..", {}),
          ...many(2).slice(2),
        ],
      },
      [page(2)]: { json: [listed("older", { description: "é".repeat(400) })] },
    },
  );
  const first = await gh.forge.listRepositories({ forge: "github" }, gh.request());
  expect(methods["forge.repositories"].result.parse(first)).toEqual(first);
  expect(first.repositories[0]).toEqual({
    owner: "acme",
    name: "tides",
    private: true,
    description: "Uses ***",
  });
  expect(first.repositories).toHaveLength(99);
  expect(first).toMatchObject({ next: "2", complete: true });
  const second = await gh.forge.listRepositories(
    { forge: "github", cursor: first.next! },
    gh.request(),
  );
  expect(second).toMatchObject({ next: null, complete: true });
  expect(second.repositories[0]!.description).toHaveLength(300);
  await expect(
    gh.forge.listRepositories({ forge: "github", cursor: "2&x=1" }, gh.request()),
  ).rejects.toMatchObject({ code: "invalid_params" });
});

test("a search finds repositories on later pages, by name before by description", async () => {
  const gh = standIn(root);
  gh.answer(
    { json: [] },
    {
      [page(1)]: { json: [listed("notes", { description: "Tide tables" }), ...many(2).slice(1)] },
      [page(2)]: { json: many(200) },
      [page(3)]: { json: [listed("Tide-Tables"), listed("tide")] },
    },
  );
  const search = (query: string) =>
    gh.forge.listRepositories({ forge: "github", query }, gh.request());
  const found = await search("  TIDE tables ");
  expect(names(found)).toEqual(["Tide-Tables", "notes"]);
  expect(found).toMatchObject({ next: null, complete: true });
  expect(names(await search("acme/tide"))).toEqual(["Tide-Tables", "tide"]);
  expect(await search("nothing")).toEqual({ repositories: [], next: null, complete: true });
  expect(gh.api().filter((call) => call.args[1] === page(3))).toHaveLength(1);
  expect(await search("plain")).toMatchObject({ complete: false });
});

test("an answer is kept for a minute, unless the client asks to read again", async () => {
  const gh = standIn(root);
  const list = (refresh?: boolean) =>
    gh.forge.listRepositories({ forge: "github", ...(refresh && { refresh }) }, gh.request());
  gh.answer({ json: [listed("one")] });
  expect(names(await list())).toEqual(["one"]);
  gh.answer({ json: [listed("two")] });
  expect(names(await list())).toEqual(["one"]);
  expect(names(await list(true))).toEqual(["two"]);
  gh.answer({ json: [listed("three")] });
  gh.clock.advance(60_000);
  expect(names(await list())).toEqual(["three"]);
});

test("a sign-in that ended, and another account, leave nothing of the list behind", async () => {
  const gh = standIn(root);
  const list = () => gh.forge.listRepositories({ forge: "github" }, gh.request());
  gh.answer({ json: [listed("one")] }, { user: { json: { login: "ada" } } });
  await gh.forge.account(gh.request());
  expect(names(await list())).toEqual(["one"]);
  gh.answer({ json: [listed("two")] }, { user: { json: { login: "grace" } } });
  await gh.forge.accountAfterSignIn(gh.request());
  expect(names(await list())).toEqual(["two"]);
  gh.answer({ status: 401, json: { message: "Bad credentials" }, code: 1 });
  await expect(
    gh.forge.listRepositories({ forge: "github", refresh: true }, gh.request()),
  ).rejects.toMatchObject({ code: "forge_signed_out" });
});

test("one repository is looked up by its name, also a public one of others", async () => {
  const gh = standIn(root);
  gh.answer(
    { status: 404, json: { message: "Not Found" }, code: 1 },
    { "repos/acme/tides": { json: listed("tides", { description: `Uses ${token}` }) } },
  );
  const read = (name: string) =>
    gh.forge.readRepository({ forge: "github", owner: "acme", name }, gh.request());
  const found = await read("tides");
  expect(methods["forge.repository"].result.parse(found)).toEqual({
    repository: { owner: "acme", name: "tides", private: false, description: "Uses ***" },
  });
  await expect(read("missing")).rejects.toMatchObject({
    code: "not_found",
    message: "GitHub has no such repository, or this sign-in cannot see it.",
  });
});

test("eligible owners include later pages and explain missing organisation access", async () => {
  const gh = standIn(root);
  const pageOf = (login: string, endCursor: string | null) => ({
    json: {
      data: {
        viewer: {
          login: "sam",
          organizations: {
            nodes: [{ login, viewerCanCreateRepositories: true }],
            pageInfo: { hasNextPage: endCursor !== null, endCursor },
          },
        },
      },
    },
  });
  gh.answer({ code: 1 }, { RepositoryOwners: [pageOf("team", "next"), pageOf("garden", null)] });
  expect(await gh.forge.repositoryOwners(gh.request())).toEqual({
    owners: [{ login: "sam" }, { login: "team" }, { login: "garden" }],
  });
  expect(JSON.parse(gh.api()[1]!.input)).toMatchObject({ variables: { after: "next" } });
  gh.answer({ status: 403, code: 1, json: { message: "Forbidden" } });
  await expect(gh.forge.repositoryOwners(gh.request())).rejects.toThrow("GH_TOKEN with read:org");
  gh.env.GH_TOKEN = "";
  await expect(gh.forge.repositoryOwners(gh.request())).rejects.toThrow(
    "GITHUB_TOKEN with read:org",
  );
  gh.env.GITHUB_TOKEN = "";
  await expect(gh.forge.repositoryOwners(gh.request())).rejects.toThrow(
    "gh auth refresh -h github.com -s read:org",
  );
  gh.answer({ code: 4, json: {} });
  await expect(gh.forge.repositoryOwners(gh.request())).rejects.toMatchObject({
    code: "forge_signed_out",
  });
});

test("a GraphQL scope error on an HTTP success explains how to grant organisation access", async () => {
  const gh = standIn(root);
  gh.answer({
    status: 200,
    json: { errors: [{ type: "INSUFFICIENT_SCOPES", message: "Missing scope" }] },
  });
  await expect(gh.forge.repositoryOwners(gh.request())).rejects.toThrow("GH_TOKEN with read:org");
});
