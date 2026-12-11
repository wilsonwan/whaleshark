import { afterEach, describe, expect, test } from "vite-plus/test";
import { gitStoreFor, retireGitStore } from "./holder";
import { createMockGitSource } from "./mock-source";
import { sampleGitRepositories } from "./sample-repositories";

afterEach(retireGitStore);

const make = () => createMockGitSource({ repositories: sampleGitRepositories(["s1", "s2"]) });

describe("the store of the open session", () => {
  test("is the same store for the same session and source", () => {
    const source = make();
    expect(gitStoreFor(source, "s1")).toBe(gitStoreFor(source, "s1"));
  });

  test("is retired when another session is asked for, and its answers are ignored", async () => {
    const source = make();
    source.setHold(["status"]);
    const first = gitStoreFor(source, "s1");
    first.attach();
    const second = gitStoreFor(source, "s2");
    expect(second).not.toBe(first);
    source.pending()[0]!.release();
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    expect(first.getSnapshot().status.kind).toBe("loading");
  });

  test("is a new store when the session comes back, and when the source differs", () => {
    const source = make();
    const first = gitStoreFor(source, "s1");
    gitStoreFor(source, "s2");
    expect(gitStoreFor(source, "s1")).not.toBe(first);
    expect(gitStoreFor(make(), "s1")).not.toBe(first);
  });

  test("is retired when asked to", () => {
    const source = make();
    const first = gitStoreFor(source, "s1");
    retireGitStore();
    expect(gitStoreFor(source, "s1")).not.toBe(first);
  });
});
