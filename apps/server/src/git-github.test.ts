import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { standIn } from "./forge-test-support.ts";
import {
  commitAll,
  git,
  initRepository,
  pathWith,
  testGitEnvironment,
  write,
  writeGitWrapper,
} from "./git-test-support.ts";
import {
  addProject,
  connect,
  folder,
  refusal,
  root,
  start,
  stop,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 60000 });

const owners = {
  json: {
    data: {
      viewer: {
        login: "sam",
        organizations: {
          nodes: [
            { login: "team", viewerCanCreateRepositories: true },
            { login: "other", viewerCanCreateRepositories: false },
          ],
          pageInfo: { hasNextPage: false },
        },
      },
    },
  },
};

const created = {
  owner: { login: "team" },
  name: "garden",
  private: true,
  node_id: "R_1",
  description: null,
};

async function setup() {
  const env = testGitEnvironment(root);
  const gh = standIn(root);
  initRepository(env, folder);
  write(folder, "a", "hello");
  commitAll(env, folder);
  git(env, folder, "branch", "-M", "topic");
  const head = git(env, folder, "rev-parse", "HEAD").trim();
  const bin = gh.env.PATH;
  const fail = join(root, "fail");
  writeGitWrapper(
    bin,
    env,
    `
case "$*" in
  *"remote add "*) if test -f '${fail}'; then exit 1; fi;;
  *"push --porcelain"*) if test -f '${fail}-push'; then printf '!\\trefs/heads/topic:refs/heads/topic\\t[remote rejected] (refusing to create workflow without workflow scope)\\n'; exit 1; fi
    case "$*" in *"auth git-credential"*"origin ${head}:refs/heads/topic") exit 0;; esac
    exit 1;;
esac
for arg in "$@"; do if test "$arg" = push; then exit 1; fi; done`,
  );
  const boot = () =>
    start("sessions", { ...gh.env, PATH: pathWith(env, bin), GIT_CONFIG_NOSYSTEM: "1" });
  let server = await boot();
  let client = await connect();
  async function restart() {
    await stop(server);
    server = await boot();
    client = await connect();
  }
  const target = { project: await addProject(client) };
  const put = (owner = "team", hidden = true) =>
    client.client.call("git.putOnGitHub", { target, owner, name: "garden", private: hidden });
  const push = () => client.client.call("git.push", { target });
  return { gh, env, fail, put, push, restart, client: client.client, target };
}

test("only eligible owners, one creation across add and push failures, and no second remote", async () => {
  const { gh, env, fail, put, push, restart, client, target } = await setup();
  gh.answer(
    { code: 1 },
    {
      RepositoryOwners: owners,
      "orgs/team/repos": { status: 201, json: created },
      "repos/team/garden": { json: created },
    },
  );
  expect((await client.call("git.status", { target })).repository?.noRemote).toBe(true);
  expect(await client.call("git.repositoryOwners", { target })).toEqual({
    owners: [{ login: "sam" }, { login: "team" }],
  });
  expect((await refusal(put("other"))).code).toBe("forge_no_permission");
  writeFileSync(fail, "");
  expect((await refusal(put())).message).toContain("Created team/garden. Could not set up origin.");
  await restart();
  unlinkSync(fail);
  writeFileSync(fail + "-push", "");
  const denied = await refusal(put());
  expect(denied.message).toContain("added origin. Could not push.");
  expect(denied.message).toContain("GH_TOKEN with workflow");
  expect(git(env, folder, "remote", "get-url", "origin").trim()).toBe(
    "https://github.com/team/garden.git",
  );
  unlinkSync(fail + "-push");
  await restart();
  gh.answer(
    { code: 1 },
    { "repos/team/garden": [{ json: { ...created, node_id: "different" } }, { json: created }] },
  );
  expect((await refusal(push())).message).toContain("different repository");
  expect(await push()).toMatchObject({ branch: "topic", remote: "origin" });
  expect((await refusal(put())).message).toContain("already has a remote");
  expect(
    gh
      .api()
      .filter((call) => call.args[1] === "orgs/team/repos")
      .map((call) => JSON.parse(call.input)),
  ).toEqual([{ name: "garden", private: true, description: expect.any(String) }]);
});

test("a denied creation gives the missing scope and leaves Git alone", async () => {
  const { gh, env, put } = await setup();
  gh.answer({ status: 403, code: 1, json: { message: "Forbidden" } }, { RepositoryOwners: owners });
  for (const hidden of [true, false]) {
    expect((await refusal(put("sam", hidden))).message).toContain(
      "GH_TOKEN with " + (hidden ? "repo" : "public_repo"),
    );
  }
  expect(git(env, folder, "remote").trim()).toBe("");
  expect(gh.api().filter((call) => call.args[1] === "user/repos")).toHaveLength(2);
});

test.each([true, false])(
  "after a lost reply only the marked repository can resume (%s)",
  async (matching) => {
    const { gh, put, env, restart } = await setup();
    gh.answer(
      { code: 1 },
      {
        RepositoryOwners: owners,
        "orgs/team/repos": { status: 502, code: 1, json: { message: "Bad gateway" } },
      },
    );
    await refusal(put());
    const { description } = JSON.parse(
      gh.api().find((call) => call.args[1] === "orgs/team/repos")!.input,
    );
    expect(description).toEqual(expect.any(String));
    await restart();
    gh.answer(
      { code: 1 },
      {
        "repos/team/garden": { json: { ...created, description: matching ? description : null } },
        "PATCH repos/team/garden": [
          { status: 502, code: 1, json: { message: "Bad gateway" } },
          { status: 200, json: created },
        ],
      },
    );
    if (matching) {
      expect((await refusal(put())).message).toContain("Created team/garden. Could not clear");
      expect(await put()).toMatchObject({ remote: "origin" });
      expect(
        gh
          .api()
          .some((call) => call.args.includes("PATCH") && JSON.parse(call.input).description === ""),
      ).toBe(true);
    } else {
      expect((await refusal(put())).message).toContain("different repository");
      expect(git(env, folder, "remote").trim()).toBe("");
    }
    expect(gh.api().filter((call) => call.args[1] === "orgs/team/repos")).toHaveLength(1);
  },
);

test("public creation posts the chosen visibility and pushes the current branch", async () => {
  const { gh, put } = await setup();
  gh.answer(
    { code: 1 },
    {
      RepositoryOwners: owners,
      "user/repos": { status: 201, json: { ...created, owner: { login: "sam" }, private: false } },
    },
  );
  expect(await put("sam", false)).toMatchObject({ branch: "topic", remote: "origin" });
  const post = gh.api().find((call) => call.args[1] === "user/repos" && call.args.includes("POST"));
  expect(JSON.parse(post!.input)).toMatchObject({ name: "garden", private: false });
});

test("a changed checkout stops GitHub creation before contacting GitHub", async () => {
  const { gh, env, client, target } = await setup();
  gh.answer(
    { code: 1 },
    { RepositoryOwners: owners, "orgs/team/repos": { status: 201, json: created } },
  );
  const checkout = {
    root: folder,
    branch: "topic",
    head: git(env, folder, "rev-parse", "HEAD").trim(),
  };
  git(env, folder, "branch", "-m", "other");
  const failure = await refusal(
    client.call("git.putOnGitHub", {
      target,
      owner: "team",
      name: "garden",
      private: true,
      checkout,
    }),
  );
  expect(failure.message).toContain("checkout changed");
  expect(gh.api()).toEqual([]);
  expect(git(env, folder, "remote")).toBe("");
});
