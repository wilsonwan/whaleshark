import { describe, expect, test, vi } from "vite-plus/test";
import { fakeServer } from "../test/server";
import { chooseGitSource } from "./choose";
import { createMockGitSource } from "./mock-source";

describe("choosing the source", () => {
  test("the server's when the desktop has a server part, and the mock otherwise", () => {
    const mock = vi.fn(() => createMockGitSource({ repositories: {} }));
    expect(chooseGitSource({}, mock).sample).toBe(true);
    expect(mock).toHaveBeenCalledOnce();
    const chosen = chooseGitSource({ server: fakeServer().server }, mock);
    expect(chosen.sample).toBe(false);
    expect(mock).toHaveBeenCalledOnce();
  });
});
