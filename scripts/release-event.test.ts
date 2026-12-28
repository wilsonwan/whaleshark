import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { checkEvent } from "./release-event.ts";
import { testSignature } from "./test-release-signature.ts";
import type { Runner } from "./release-command.ts";

test("only a PR merge ref or an existing matching tag on main can build", ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "event-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const app of ["server", "desktop", "android"])
    mkdirSync(join(root, "apps", app), { recursive: true });
  for (const path of ["package.json", "apps/server/package.json", "apps/desktop/package.json"])
    writeFileSync(join(root, path), '{"version":"1.2.3"}');
  writeFileSync(join(root, "apps/android/version.txt"), "1.2.3");
  const sha = "a".repeat(40);
  const event = {
    GITHUB_EVENT_NAME: "push",
    GITHUB_REF: "refs/tags/v1.2.3",
    DELETED: "false",
    GITHUB_SHA: sha,
  };
  const calls: string[][] = [];
  const run: Runner = (cmd, args, options) => {
    expect(cmd).toBe("git");
    expect(options.timeout).toBe(30000);
    calls.push(args);
    return { status: 0, stdout: Buffer.from(sha + "\n"), stderr: Buffer.alloc(0) };
  };
  expect(
    checkEvent({ GITHUB_EVENT_NAME: "pull_request", GITHUB_REF: "refs/pull/237/merge" }, root, run),
  ).toBe("1.2.3");
  for (const change of [
    { DELETED: "true" },
    { GITHUB_EVENT_NAME: "workflow_dispatch" },
    { GITHUB_EVENT_NAME: "pull_request" },
    ...["refs/heads/main", "refs/tags/v1.2.4", "refs/tags/v01.2.3", "refs/tags/v1.2.3\n"].map(
      (GITHUB_REF) => ({ GITHUB_REF }),
    ),
  ])
    expect(() => checkEvent({ ...event, ...change }, root, run)).toThrow(/matching/);
  expect(calls).toEqual([]);
  const check = () => checkEvent(event, root, run);
  expect(check).toThrow(/release-key/);
  const key = join(root, "apps/desktop/release-key.pub");
  writeFileSync(key, "invalid");
  expect(check).toThrow(/key/);
  writeFileSync(key, testSignature(Buffer.alloc(0)).keyText);
  expect(check).toThrow(/certificate/);
  const cert = join(root, "apps/android/signing-certificate.txt");
  writeFileSync(cert, "bad");
  expect(check).toThrow(/certificate/);
  writeFileSync(cert, "0".repeat(64) + "\n");
  calls.length = 0;
  expect(check()).toBe("1.2.3");
  expect(calls).toEqual([
    ["rev-parse", "HEAD"],
    ["rev-parse", "refs/tags/v1.2.3^{commit}"],
    ["merge-base", "--is-ancestor", "HEAD", "origin/main"],
  ]);
  for (const fail of calls.slice())
    expect(() =>
      checkEvent(event, root, (cmd, args, options) => {
        const result = run(cmd, args, options);
        if (args.join() !== fail.join()) return result;
        return {
          ...result,
          status: args[0] === "merge-base" ? 1 : 0,
          stdout: Buffer.from("b".repeat(40)),
        };
      }),
    ).toThrow();
});

test("a pull request rehearses a nightly of the date, once the nightly key and certificate are good", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "event-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const app of ["server", "desktop", "android"])
    mkdirSync(join(root, "apps", app), { recursive: true });
  for (const path of ["package.json", "apps/server/package.json", "apps/desktop/package.json"])
    writeFileSync(join(root, path), '{"version":"1.2.3"}');
  writeFileSync(join(root, "apps/android/version.txt"), "1.2.3");
  const event = {
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_REF: "refs/pull/1/merge",
    NIGHTLY: "true",
  };
  const check = (env: NodeJS.ProcessEnv = event) =>
    checkEvent(env, root, undefined, () => new Date("2026-12-22T23:59:59Z"));
  const key = join(root, "apps/desktop/nightly-key.pub");
  const certificate = join(root, "apps/android/nightly-signing-certificate.txt");
  expect(check).toThrow(/nightly-key/);
  writeFileSync(key, testSignature(Buffer.alloc(0)).keyText);
  expect(check).toThrow(/key/);
  writeFileSync(key, testSignature(Buffer.alloc(0), "nightly").keyText);
  expect(check).toThrow(/nightly-signing-certificate/);
  writeFileSync(certificate, "0".repeat(63) + "\n");
  expect(check).toThrow(/nightly-signing-certificate/);
  writeFileSync(certificate, "0".repeat(64) + "\n");
  expect(check()).toBe("1.2.3-nightly.20261222.1");
  expect(check({ ...event, NIGHTLY: "false" })).toBe("1.2.3");
  expect(() =>
    check({ ...event, GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/v1.2.3" }),
  ).toThrow("only a pull request rehearses");

  const sha = "a".repeat(40);
  const main = {
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: sha,
    NIGHTLY: "true",
    NIGHTLY_VERSION: "1.2.4-nightly.20261222.7",
  };
  const calls: string[][] = [];
  const run: Runner = (_, args) => {
    calls.push(args);
    return { status: 0, stdout: Buffer.from(sha + "\n"), stderr: Buffer.alloc(0) };
  };
  for (const name of ["workflow_run", "schedule", "workflow_dispatch"])
    expect(checkEvent({ ...main, GITHUB_EVENT_NAME: name }, root, run)).toBe(main.NIGHTLY_VERSION);
  expect(calls.slice(0, 2)).toEqual([
    ["rev-parse", "HEAD"],
    ["merge-base", "--is-ancestor", "HEAD", "origin/main"],
  ]);
  for (const change of [
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_REF: "refs/heads/other" },
    { GITHUB_SHA: "main" },
    { GITHUB_SHA: "b".repeat(40) },
    { NIGHTLY: "false" },
    { NIGHTLY_VERSION: "" },
    { NIGHTLY_VERSION: "1.2.4" },
    { NIGHTLY_VERSION: "1.2.2-nightly.20261222.1" },
  ])
    expect(() => checkEvent({ ...main, ...change }, root, run)).toThrow();
  rmSync(key);
  expect(() => checkEvent(main, root, run)).toThrow(/nightly-key/);
});
